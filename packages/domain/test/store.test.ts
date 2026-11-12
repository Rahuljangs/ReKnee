import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Pool } from 'pg';
import type { ChatResponse, Command, Concern, Preferences } from '@reeknee/contracts';
import { createStore, DomainError, nextAllowedTime } from '../src/index.ts';

const baseDatabaseUrl=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const schema=`rk_test_${randomUUID().replaceAll('-','')}`;
const scopedUrl=new URL(baseDatabaseUrl);scopedUrl.searchParams.set('options',`-c search_path=${schema}`);
const databaseUrl=scopedUrl.toString();
const bootstrap=new Pool({connectionString:baseDatabaseUrl});
const store=createStore(databaseUrl);
const ownedUsers=new Set<string>();
before(async()=>{await bootstrap.query(`CREATE SCHEMA ${schema}`);await store.migrate();});
after(async()=>{try {for(const userId of ownedUsers) await store.deleteAccount(userId);} finally {await store.close();await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`);await bootstrap.end();}});
async function account() {
  const session=await store.createDemoSession();const userId=await store.resolveSession(session.token);assert.ok(userId);ownedUsers.add(userId);return {userId,...session};
}
function command<T extends Omit<Command,'operationId'>>(value:T):Command {return {operationId:randomUUID(),...value} as Command;}
const isError=(code:string,status?:number)=>(error:unknown)=>error instanceof DomainError&&error.code===code&&(status===undefined||error.status===status);
async function concern(userId:string):Promise<Concern> {
  const result=await store.execute(userId,command({type:'concern.create',payload:{title:'A reported concern',details:'User reports discomfort; cause is unknown.',side:'left',bodyRegion:'knee'}}));
  return result.snapshot.concerns.find(item=>item.id===result.entityId)!;
}
async function enable(userId:string,extra:Partial<Preferences>={}) {await store.execute(userId,command({type:'preferences.update',payload:{followupsEnabled:true,quietStart:0,quietEnd:0,...extra}}));}

test('sessions store only token hashes and isolate snapshots',async()=>{
  const a=await account(),b=await account();
  await concern(a.userId);
  assert.equal((await store.getSnapshot(b.userId)).concerns.length,0);
  assert.equal(a.snapshot.profile.name,'Alex');assert.equal(a.snapshot.preferences.followupsEnabled,false);
  assert.equal(a.snapshot.plans[0]!.kind,'learning');assert.equal(a.snapshot.plans[0]!.status,'active');
  assert.ok(a.snapshot.resources.every(resource=>resource.reviewStatus==='reference_only'));
  const stored=await store.pool.query<{token_hash:string}>('SELECT token_hash FROM rk_sessions WHERE user_id=$1',[a.userId]);
  assert.notEqual(stored.rows[0]!.token_hash,a.token);assert.match(stored.rows[0]!.token_hash,/^[a-f0-9]{64}$/);
  assert.equal(await store.resolveSession('invalid'),null);
  await store.revokeSession(a.token);assert.equal(await store.resolveSession(a.token),null);
});

test('parallel operation retries commit once; differing reuse conflicts',async()=>{
  const {userId}=await account();
  const request=command({type:'concern.create',payload:{title:'Parallel',details:'Repeated network request',side:'right',bodyRegion:'knee'}});
  const results=await Promise.all(Array.from({length:8},()=>store.execute(userId,request)));
  assert.equal(results.filter(result=>!result.duplicate).length,1);
  assert.equal(new Set(results.map(result=>result.entityId)).size,1);
  assert.equal((await store.getSnapshot(userId)).concerns.length,1);
  await assert.rejects(store.execute(userId,{...request,payload:{title:'Changed',details:'Different content',side:'left',bodyRegion:'knee'}} as Command),isError('OPERATION_CONFLICT',409));
  const audit=await store.pool.query('SELECT id FROM rk_audit WHERE user_id=$1 AND action=\'concern.create\'',[userId]);assert.equal(audit.rowCount,1);
  const changed=await store.execute(userId,command({type:'concern.update',entityId:results[0]!.entityId!,expectedVersion:1,payload:{side:'left'}}));
  const replay=await store.execute(userId,request);assert.equal(replay.duplicate,true);assert.equal(replay.entityId,results[0]!.entityId);assert.equal(replay.snapshot.revision,changed.snapshot.revision);assert.equal(replay.snapshot.concerns[0]!.side,'left');
});

test('expected version rejects competing writes without losing observations',async()=>{
  const {userId}=await account();const item=await concern(userId);
  const results=await Promise.allSettled([
    store.execute(userId,command({type:'concern.update',entityId:item.id,expectedVersion:1,payload:{side:'right'}})),
    store.execute(userId,command({type:'concern.update',entityId:item.id,expectedVersion:1,payload:{details:'A different update'}})),
  ]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const rejected=results.find(result=>result.status==='rejected') as PromiseRejectedResult;assert.ok(isError('VERSION_CONFLICT',409)(rejected.reason));
  const snapshot=await store.getSnapshot(userId);assert.equal(snapshot.concerns[0]!.version,2);assert.equal(snapshot.observations.length,2);
});

test('foreign entity IDs and non-user source references cannot mutate records',async()=>{
  const a=await account(),b=await account();const item=await concern(a.userId);
  await assert.rejects(store.execute(b.userId,command({type:'concern.update',entityId:item.id,expectedVersion:1,payload:{status:'user_reports_resolved'}})),isError('NOT_FOUND',404));
  const messageId=randomUUID();
  const turn=await store.beginChatTurn(a.userId,{messageId,content:'My left knee is sore.'});assert.equal(turn.status,'claimed');if(turn.status!=='claimed') throw new Error('Expected chat claim');
  const create=command({type:'concern.create',sourceMessageId:messageId,payload:{title:'From conversation',details:'User-reported soreness',side:'left',bodyRegion:'knee'}});
  await assert.rejects(store.execute(b.userId,create,'chat'),isError('INVALID_SOURCE',422));
  await assert.rejects(store.execute(a.userId,{...create,operationId:randomUUID(),sourceMessageId:randomUUID()},'chat'),isError('INVALID_SOURCE',422));
  const assistantId=randomUUID();await store.appendMessage(a.userId,{id:assistantId,role:'assistant',content:'An assistant inference.',createdAt:new Date().toISOString()});
  await assert.rejects(store.execute(a.userId,{...create,operationId:randomUUID(),sourceMessageId:assistantId},'chat'),isError('INVALID_SOURCE',422));
  const good=await store.execute(a.userId,create,'chat',turn.leaseId);
  assert.equal(good.snapshot.concerns.find(entry=>entry.id===good.entityId)!.sourceMessageId,messageId);
  assert.ok(good.snapshot.memories.find(memory=>memory.key===`concern:${good.entityId}`)!.sourceIds.includes(messageId));
});

test('plan revisions remain historical and clinician routines cannot be activated',async()=>{
  const {userId,snapshot}=await account();const plan=snapshot.plans[0]!;
  await store.execute(userId,command({type:'plan.status',entityId:plan.id,expectedVersion:1,payload:{status:'paused'}}));
  const versions=await store.pool.query<{version:number;data:{status:string}}>('SELECT version,data FROM rk_plan_revisions WHERE user_id=$1 AND plan_id=$2 ORDER BY version',[userId,plan.id]);
  assert.deepEqual(versions.rows.map(row=>[row.version,row.data.status]),[[1,'active'],[2,'paused']]);
  const clinical=await store.execute(userId,command({type:'plan.create',payload:{title:'Uploaded routine awaiting review',kind:'clinician_routine',sourceLabel:'Unverified user description',tasks:[{title:'Await clinician review',detail:'Do not begin this draft.'}]}}));
  const draft=clinical.snapshot.plans.find(item=>item.id===clinical.entityId)!;assert.equal(draft.status,'pending_review');
  await assert.rejects(store.execute(userId,command({type:'plan.status',entityId:draft.id,expectedVersion:1,payload:{status:'active'}})),isError('CLINICIAN_REVIEW_REQUIRED',403));
  await assert.rejects(store.execute(userId,command({type:'activity.log',payload:{planId:draft.id,expectedPlanVersion:1,taskId:draft.tasks[0]!.id,completed:true,note:''}})),isError('PLAN_INACTIVE',409));
});

test('activity logs preserve corrections and feed the canonical memory projection',async()=>{
  const {userId,snapshot}=await account();const plan=snapshot.plans[0]!,task=plan.tasks[0]!;
  await store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:task.id,completed:true,note:'Read it'}}));
  const corrected=await store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:task.id,completed:false,note:'Correction: I saved it for later'}}));
  assert.equal(corrected.snapshot.logs.length,2);
  assert.match(corrected.snapshot.memories.find(item=>item.key===`plan:${plan.id}`)!.text,/reported incomplete/);
  await assert.rejects(store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:randomUUID(),completed:true,note:''}})),isError('INVALID_TASK',422));
});

test('plan revisions retain valid task IDs, reject stale or foreign IDs and preserve prior logs',async()=>{
  const {userId,snapshot}=await account();const plan=snapshot.plans[0]!,first=plan.tasks[0]!,removed=plan.tasks[1]!;
  await store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:removed.id,completed:true,note:'Historical task report'}}));
  const payload={title:'My learning questions',sourceLabel:'User-edited educational plan',tasks:[first,{title:'A new learning task',detail:'Write questions for the care team.'}]};
  const revised=await store.execute(userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:1,payload}));
  const current=revised.snapshot.plans[0]!;assert.equal(current.version,2);assert.equal(current.tasks[0]!.id,first.id);assert.ok(current.tasks[1]!.id);assert.equal(revised.snapshot.logs[0]!.taskId,removed.id);
  assert.equal(revised.snapshot.logs[0]!.planVersion,1);
  await assert.rejects(store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:first.id,completed:true,note:'Stale task view'}})),isError('VERSION_CONFLICT',409));
  const history=await store.pool.query<{data:{tasks:{id:string}[]}}>('SELECT data FROM rk_plan_revisions WHERE user_id=$1 AND plan_id=$2 AND version=1',[userId,plan.id]);assert.ok(history.rows[0]!.data.tasks.some(task=>task.id===removed.id));
  await assert.rejects(store.execute(userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:1,payload})),isError('VERSION_CONFLICT',409));
  await assert.rejects(store.execute(userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:2,payload:{...payload,tasks:[{...first,id:randomUUID()}]}})),isError('INVALID_TASK',422));
  await assert.rejects(store.execute(userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:2,payload:{...payload,tasks:[first,first]}})),isError('DUPLICATE_TASK',422));
  const changed=await store.execute(userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:2,payload:{...payload,tasks:[{...first,title:'Materially changed learning task'}]}}));assert.notEqual(changed.snapshot.plans[0]!.tasks[0]!.id,first.id);
  const clinical=await store.execute(userId,command({type:'plan.create',payload:{title:'Unverified routine',kind:'clinician_routine',sourceLabel:'Unverified',tasks:[{title:'Review needed',detail:'Do not start.'}]}}));
  const draft=clinical.snapshot.plans.find(item=>item.id===clinical.entityId)!;
  const edited=await store.execute(userId,command({type:'plan.revise',entityId:draft.id,expectedVersion:1,payload:{title:'Updated unverified routine',sourceLabel:'User-edited',tasks:draft.tasks}}));
  assert.equal(edited.snapshot.plans.find(item=>item.id===draft.id)!.status,'pending_review');
});

test('resolution, laterality correction and consent withdrawal cancel stale follow-ups',async()=>{
  const {userId}=await account();const item=await concern(userId);const dueAt=new Date(Date.now()+86400000).toISOString();
  const schedule=()=>store.execute(userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:1,dueAt}}));
  await assert.rejects(schedule(),isError('FOLLOWUPS_DISABLED',409));
  await enable(userId);await schedule();
  const corrected=await store.execute(userId,command({type:'concern.update',entityId:item.id,expectedVersion:1,payload:{side:'right'}}));
  assert.equal(corrected.snapshot.followups[0]!.status,'cancelled');
  await store.execute(userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:2,dueAt}}));
  const resolved=await store.execute(userId,command({type:'concern.update',entityId:item.id,expectedVersion:2,payload:{status:'user_reports_resolved'}}));
  assert.ok(resolved.snapshot.followups.every(item=>item.status==='cancelled'));
  await assert.rejects(store.execute(userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:3,dueAt}})),isError('CONCERN_RESOLVED',409));
  await store.execute(userId,command({type:'concern.update',entityId:item.id,expectedVersion:3,payload:{status:'open'}}));
  await store.execute(userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:4,dueAt}}));
  const disabled=await store.execute(userId,command({type:'preferences.update',payload:{followupsEnabled:false}}));assert.ok(disabled.snapshot.followups.every(item=>item.status==='cancelled'));
  await store.processDueFollowups(new Date(dueAt));assert.equal((await store.getSnapshot(userId)).notifications.length,0);
});

test('quiet hours handle overnight, daytime, DST and half-hour timezones',()=>{
  const prefs:Preferences={language:'en',responseStyle:'brief',encouragement:'gentle',followupsEnabled:true,timezone:'Asia/Kolkata',quietStart:21,quietEnd:8};
  assert.equal(nextAllowedTime(new Date('2031-01-01T16:00:00Z'),prefs).toISOString(),'2031-01-02T02:30:00.000Z');
  assert.equal(nextAllowedTime(new Date('2031-01-01T06:00:00Z'),prefs).toISOString(),'2031-01-01T06:00:00.000Z');
  assert.equal(nextAllowedTime(new Date('2031-01-01T06:00:00Z'),{...prefs,quietStart:9,quietEnd:14}).toISOString(),'2031-01-01T08:30:00.000Z');
  assert.equal(nextAllowedTime(new Date('2027-03-14T06:30:00Z'),{...prefs,timezone:'America/New_York'}).toISOString(),'2027-03-14T12:00:00.000Z');
});

test('worker revalidates changed quiet hours and delivers at most once without resolving',async()=>{
  const {userId}=await account();const item=await concern(userId);await enable(userId);
  const year=new Date().getUTCFullYear()+2;const requested=new Date(`${year}-01-01T22:00:00Z`);
  await store.execute(userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:1,dueAt:requested.toISOString()}}));
  await store.execute(userId,command({type:'preferences.update',payload:{timezone:'UTC',quietStart:21,quietEnd:8}}));
  await store.processDueFollowups(requested);
  let snapshot=await store.getSnapshot(userId);assert.equal(snapshot.notifications.length,0);assert.equal(snapshot.followups[0]!.dueAt,`${year}-01-02T08:00:00.000Z`);
  await Promise.all([store.processDueFollowups(new Date(`${year}-01-02T09:00:00Z`)),store.processDueFollowups(new Date(`${year}-01-02T09:00:00Z`))]);
  snapshot=await store.getSnapshot(userId);assert.equal(snapshot.notifications.length,1);assert.equal(snapshot.followups[0]!.status,'delivered');assert.equal(snapshot.concerns[0]!.status,'open');
  await store.processDueFollowups(new Date(`${year}-01-03T09:00:00Z`));assert.equal((await store.getSnapshot(userId)).notifications.length,1);
});

test('chat claim deduplication, retry and lease fencing preserve one persisted response',async()=>{
  const {userId}=await account();const request={messageId:randomUUID(),content:'What information do you remember?'};
  const claims=await Promise.all([store.beginChatTurn(userId,request),store.beginChatTurn(userId,request)]);
  const claim=claims.find(item=>item.status==='claimed')!;assert.equal(claim.status,'claimed');assert.equal(claims.filter(item=>item.status==='busy').length,1);
  if(claim.status!=='claimed') throw new Error('Missing claim');
  await assert.rejects(store.beginChatTurn(userId,{...request,content:'Reused ID with changed content'}),isError('MESSAGE_CONFLICT',409));
  await store.failChatTurn(userId,request.messageId,claim.leaseId);
  const next=await store.beginChatTurn(userId,request);assert.equal(next.status,'claimed');if(next.status!=='claimed') throw new Error('Missing new lease');
  const response:ChatResponse={message:{id:randomUUID(),role:'assistant',content:'You can inspect and correct your recovery notes.',createdAt:new Date().toISOString()},snapshot:next.snapshot,provider:'demo',replayed:false};
  await assert.rejects(store.finishChatTurn(userId,request.messageId,response,claim.leaseId),isError('CHAT_LEASE_LOST',409));
  await store.finishChatTurn(userId,request.messageId,response,next.leaseId);
  const completed=await store.beginChatTurn(userId,request);assert.equal(completed.status,'completed');if(completed.status!=='completed') throw new Error('Missing completion');
  assert.equal(completed.response.replayed,true);assert.equal(completed.response.snapshot.messages.length,2);
  assert.equal((await store.getChatTurn(userId,request.messageId))!.message.id,response.message.id);
});

test('chat leases fence tools and serialize different message IDs across store instances',async()=>{
  const {userId}=await account();const first={messageId:randomUUID(),content:'Please remember a concern.'};const other=createStore(databaseUrl);
  try {
    const claim=await store.beginChatTurn(userId,first);if(claim.status!=='claimed') throw new Error('Expected claim');
    const second={messageId:randomUUID(),content:'A different request.'};assert.equal((await other.beginChatTurn(userId,second)).status,'busy');
    const update=command({type:'concern.create',sourceMessageId:first.messageId,payload:{title:'A concern',details:'User report',side:'left',bodyRegion:'knee'}});
    await assert.rejects(store.execute(userId,update,'chat'),isError('CHAT_LEASE_LOST',409));
    await store.execute(userId,update,'chat',claim.leaseId);
    await store.pool.query('UPDATE rk_chat_turns SET lease_expires_at=now()-interval \'1 second\' WHERE user_id=$1 AND message_id=$2',[userId,first.messageId]);
    await assert.rejects(store.execute(userId,{...update,operationId:randomUUID()},'chat',claim.leaseId),isError('CHAT_LEASE_LOST',409));
    const next=await other.beginChatTurn(userId,second);assert.equal(next.status,'claimed');if(next.status!=='claimed') throw new Error('Expected next claim');
    await assert.rejects(store.execute(userId,{...update,operationId:randomUUID()},'chat',next.leaseId),isError('CHAT_LEASE_LOST',409));
    assert.equal((await store.getSnapshot(userId)).concerns.length,1);
  } finally {await other.close();}
});

test('state, sessions and dedup survive a new database connection pool',async()=>{
  const original=createStore(databaseUrl);
  const session=await original.createDemoSession();const userId=await original.resolveSession(session.token);assert.ok(userId);ownedUsers.add(userId);
  const request=command({type:'concern.create',payload:{title:'Persistent concern',details:'Stored before the process reconnects',side:'left',bodyRegion:'knee'}});
  const saved=await original.execute(userId,request);await original.close();
  const other=createStore(databaseUrl);
  try {assert.equal(await other.resolveSession(session.token),userId);assert.equal((await other.getSnapshot(userId)).concerns[0]!.id,saved.entityId);assert.equal((await other.execute(userId,request)).duplicate,true);} finally {await other.close();}
});

test('account deletion removes only its scoped records and derived stores',async()=>{
  const a=await account(),b=await account();const item=await concern(a.userId);await enable(a.userId);
  await store.execute(a.userId,command({type:'followup.schedule',payload:{concernId:item.id,expectedVersion:1,dueAt:new Date(Date.now()+86400000).toISOString()}}));
  await store.beginChatTurn(a.userId,{messageId:randomUUID(),content:'A test message'});
  await store.deleteAccount(a.userId);ownedUsers.delete(a.userId);
  assert.equal(await store.resolveSession(a.token),null);assert.equal(await store.resolveSession(b.token),b.userId);
  for(const table of ['rk_messages','rk_concerns','rk_observations','rk_plans','rk_plan_revisions','rk_activity_logs','rk_followups','rk_notifications','rk_audit','rk_operations','rk_chat_turns']) {
    const result=await store.pool.query(`SELECT 1 FROM ${table} WHERE user_id=$1`,[a.userId]);assert.equal(result.rowCount,0,table);
  }
});
