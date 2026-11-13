import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createStore,DomainError,type Store,type ChatBudgetLimits} from '../src/index.ts';
const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const error=(code:string)=>(e:unknown)=>e instanceof DomainError&&e.code===code&&e.status===429&&!!e.retryAt;
async function isolated(fn:(store:Store)=>Promise<void>){const schema=`rk_budget_${randomUUID().replaceAll('-','')}`,url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);const admin=createStore(base),store=createStore(url.toString());try{await admin.pool.query(`CREATE SCHEMA ${schema}`);await store.migrate();await fn(store);}finally{await store.close();await admin.pool.query(`DROP SCHEMA ${schema} CASCADE`);await admin.close();}}
async function preview(store:Store){const p=await store.createDemoSession();return (await store.resolveSession(p.token))!;}
const request=()=>({messageId:randomUUID(),content:'Synthetic budget test'});
const total=async(store:Store)=>Number((await store.pool.query<{total:string}>('SELECT COALESCE(sum(turns),0) AS total FROM rk_ai_global_daily_usage')).rows[0]!.total);

test('concurrent daily global budget claims across accounts cannot exceed the cap',()=>isolated(async store=>{
 const users=await Promise.all(Array.from({length:6},()=>preview(store))),limits={dailyUserTurns:2,dailyGlobalTurns:3,maxAttemptsPerMessage:3};
 const outcomes=await Promise.allSettled(users.map(id=>store.beginChatTurn(id,request(),false,limits)));
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,3);assert.equal(await total(store),3);
 for(const outcome of outcomes)if(outcome.status==='rejected')assert.ok(error('AI_DAILY_LIMIT')(outcome.reason));
 assert.equal((await store.pool.query('SELECT 1 FROM rk_chat_turns')).rowCount,3);
}));
test('same-message retries consume one daily turn, attempts are bounded, and completed replay is exempt',()=>isolated(async store=>{
 const userId=await preview(store),body=request(),limits={dailyUserTurns:1,dailyGlobalTurns:10,maxAttemptsPerMessage:3};let last;
 for(let i=0;i<3;i++){last=await store.beginChatTurn(userId,body,false,limits);assert.equal(last.status,'claimed');if(last.status!=='claimed')throw new Error('Expected claim');await store.failChatTurn(userId,body.messageId,last.leaseId);}
 assert.equal(await total(store),1);await assert.rejects(store.beginChatTurn(userId,body,false,limits),error('AI_RETRY_LIMIT'));await assert.rejects(store.beginChatTurn(userId,request(),false,limits),error('AI_DAILY_LIMIT'));
 // A completed response is a read even when both caps are exhausted.
 await store.pool.query("UPDATE rk_chat_turns SET status='running',lease_expires_at=now()+interval '1 minute' WHERE user_id=$1 AND message_id=$2",[userId,body.messageId]);
 if(!last||last.status!=='claimed')throw new Error('Expected claim');await store.finishChatTurn(userId,body.messageId,{message:{id:randomUUID(),role:'assistant',content:'Synthetic completed answer',createdAt:new Date().toISOString()},snapshot:last.snapshot,provider:'demo',replayed:false},last.leaseId);
 assert.equal((await store.beginChatTurn(userId,body,false,limits)).status,'completed');assert.equal(await total(store),1);
}));
test('journal recovery does not reserve paid capacity or consume a retry attempt',()=>isolated(async store=>{
 const userId=await preview(store),body=request(),limits={dailyUserTurns:1,dailyGlobalTurns:1,maxAttemptsPerMessage:1};const turn=await store.beginChatTurn(userId,body,false,limits);if(turn.status!=='claimed')throw new Error('Expected claim');
 await store.execute(userId,{operationId:randomUUID(),sourceMessageId:body.messageId,type:'plan.create',payload:{title:'Synthetic saved task',kind:'personal',category:'general',sourceLabel:'User choice',tasks:[{title:'Write note',detail:'Synthetic'}]}},'chat',turn.leaseId);await store.failChatTurn(userId,body.messageId,turn.leaseId);
 const recovery=await store.beginChatTurn(userId,body,false,limits);assert.equal(recovery.status,'claimed');assert.equal((await store.getCommittedChatActions(userId,body.messageId)).actions.length,1);assert.equal(await total(store),1);assert.equal((await store.pool.query<{generation_attempts:number}>('SELECT generation_attempts FROM rk_chat_turns WHERE user_id=$1',[userId])).rows[0]!.generation_attempts,1);
}));
test('a later UTC day charges the retried message once and resets its bounded attempts',()=>isolated(async store=>{
 const userId=await preview(store),body=request(),limits={dailyUserTurns:1,dailyGlobalTurns:1,maxAttemptsPerMessage:1};const first=await store.beginChatTurn(userId,body,false,limits);if(first.status!=='claimed')throw new Error('Expected claim');await store.failChatTurn(userId,body.messageId,first.leaseId);
 await store.pool.query('UPDATE rk_chat_turns SET ai_budget_day=ai_budget_day-1 WHERE user_id=$1',[userId]);await store.pool.query('UPDATE rk_ai_global_daily_usage SET day=day-1');await store.pool.query('UPDATE rk_ai_user_daily_usage SET day=day-1');
 assert.equal((await store.beginChatTurn(userId,body,false,limits)).status,'claimed');assert.equal(await total(store),2);assert.equal((await store.pool.query<{generation_attempts:number}>('SELECT generation_attempts FROM rk_chat_turns WHERE user_id=$1',[userId])).rows[0]!.generation_attempts,1);
}));
test('consent denial and failed message claims cannot consume a daily allowance',()=>isolated(async store=>{
 const account=await store.getOrCreateAccount('firebase',randomUUID()),limits={dailyUserTurns:1,dailyGlobalTurns:1,maxAttemptsPerMessage:1};
 await assert.rejects(store.beginChatTurn(account.userId,request(),true,limits),(e:unknown)=>e instanceof DomainError&&e.code==='AI_CONSENT_REQUIRED');assert.equal(await total(store),0);
 const userId=await preview(store),body=request();await store.appendMessage(userId,{id:body.messageId,role:'assistant',content:'A conflicting existing response',createdAt:new Date().toISOString()});
 await assert.rejects(store.beginChatTurn(userId,body,false,limits),(e:unknown)=>e instanceof DomainError&&e.code==='MESSAGE_CONFLICT');assert.equal(await total(store),0);
}));
test('preview and authenticated erasures leave only a minimal durable deletion ledger',()=>isolated(async store=>{
 const previewId=await preview(store),account=await store.getOrCreateAccount('firebase',randomUUID());await store.deleteAccount(previewId);await store.deleteAccount(account.userId);
 const ledger=await store.pool.query<{user_id:string;deleted_at:Date}>('SELECT * FROM rk_deletion_ledger');assert.equal(ledger.rowCount,2);assert.deepEqual(new Set(ledger.rows.map(r=>r.user_id)),new Set([previewId,account.userId]));assert.deepEqual(Object.keys(ledger.rows[0]!).sort(),['deleted_at','user_id']);assert.equal((await store.pool.query('SELECT 1 FROM rk_users')).rowCount,0);
}));
