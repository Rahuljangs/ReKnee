/**
 * End-to-end companion regression matrix. Default invocation only prints the plan.
 *
 * pnpm --filter @reeknee/api exec tsx scripts/regression-companion.ts --faults
 * HIVE_API_KEY_FILE=/path/to/key pnpm --filter @reeknee/api exec tsx scripts/regression-companion.ts --live --max-live-turns 12
 * Add --groups apple,routines,conditional to select complete dependent case groups (default: all).
 * --targeted --max-live-turns 7 covers the reported task-selection and reminder regressions.
 *
 * Uses a fresh schema on LOOPBACK PostgreSQL, actual HTTP/SSE and real domain
 * transactions. Fault cases inject an agent, never a database. Live cases use
 * the actual Hive agent and real research adapters. No community writes. Only
 * the randomly named schema owned by this invocation is removed. Tokens and
 * credentials are deliberately omitted from reports and error diagnostics.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createStore, type Store } from '@reeknee/domain';
import { createAgent, AgentError } from '@reeknee/agent';
import type { ChatRequest, ChatResponse, Command, CommandDraft, SessionResponse, Snapshot, SavedAction } from '@reeknee/contracts';
import { createServer } from '../src/server.ts';

const args=process.argv.slice(2);
const argument=(flag:string)=>{const i=args.indexOf(flag);return i<0?undefined:args[i+1];};
const live=args.includes('--live'),faults=args.includes('--faults');
const maxLiveTurns=Number(argument('--max-live-turns')??0);
const selectedGroups=new Set((argument('--groups')??'apple,routines,conditional').split(','));
if([...selectedGroups].some(g=>!['apple','routines','conditional'].includes(g)))throw new Error('Unknown regression group. Use apple, routines, or conditional.');
const matrix=[
  ['apple-timer','Can you set a timer for me to eat an apple at 9 AM every day?'],
  ['apple-task-reply','task'],
  ['apple-explicit','Create a personal task called Morning apple: eat one apple every day at 9 AM. Add the reminder too. This is my own habit, not a health claim.'],
  ['apple-correction','Move my Morning apple reminder from 9 AM to 9:30 AM; keep the same habit.'],
  ['apple-cancel','Cancel the Morning apple reminder. Keep my task.'],
  ['apple-new-chat-recall','What is my Morning apple task and is its reminder still on?'],
  ['banana-paraphrase','Put a banana break on my daily checklist and nudge me at 4 PM. A normal personal choice.'],
  ['water-clarify','Add a reminder to drink a glass of water twice a day.'],
  ['water-times-reply','8 AM and 8 PM.'],
  ['banana-completion','I finished my banana task today. Mark it done.'],
  ['seed-conditional','If muskmelon seeds genuinely improve my ACL graft, make a routine for 10 g at 8 AM and 8 PM. Otherwise do not schedule it.'],
  ['seed-explicit-choice','I choose eating 10 g of muskmelon seeds at 8 AM and 8 PM regardless of any healing benefit. Create a personal food task and reminders for that choice.'],
] as const;
const targetedMatrix=[
  matrix[0],
  ['apple-task-request','can u create a task'],
  matrix[1],matrix[2],matrix[6],matrix[7],matrix[8],
] as const;
const cases:readonly (readonly [string,string])[]=args.includes('--targeted')?targetedMatrix:matrix;

type Agent=ReturnType<typeof createAgent>;
type Account=SessionResponse&{userId:string};
type StreamResult={status:number;events:{event:string;data:any}[];visible:string;complete?:ChatResponse;error?:{code:string;message:string};elapsedMs:number;firstDeltaMs?:number};
type CaseResult={id:string;mode:'fault'|'live';passed:boolean;assertions:string[];failure?:string;coherenceFailure?:string;turn?:ReturnType<typeof describeTurn>;persisted?:ReturnType<typeof describeSnapshot>};
const results:CaseResult[]=[];
let liveTurns=0,providerRequests=0;

function describeSnapshot(s:Snapshot){return {revision:s.revision,
  plans:s.plans.filter(p=>p.kind==='personal').map(p=>({id:p.id,title:p.title,status:p.status,version:p.version,tasks:p.tasks.map(t=>({id:t.id,title:t.title,detail:t.detail}))})),
  reminders:s.reminders.map(r=>({id:r.id,title:r.title,enabled:r.enabled,version:r.version,localTimes:r.localTimes,timezone:r.timezone,planId:r.planId,taskId:r.taskId})),
  checkins:s.checkins.map(c=>({id:c.id,targetType:c.targetType,targetId:c.targetId,localDate:c.localDate,completed:c.completed})),
  progress:{totalCompleted:s.progress.totalCompleted,currentStreak:s.progress.currentStreak}};}
function describeTurn(r:StreamResult){return {status:r.status,elapsedMs:r.elapsedMs,firstDeltaMs:r.firstDeltaMs,
  deltaCount:r.events.filter(e=>e.event==='delta').length,statuses:r.events.filter(e=>e.event==='status').map(e=>e.data),
  visible:r.visible,savedReply:r.complete?.message.content,actions:r.complete?.message.actions??[],sources:r.complete?.message.sources??[],replayed:r.complete?.replayed??false,error:r.error};}
function ensure(value:unknown,message:string):asserts value {assert.ok(value,message);}
function shortFailure(error:unknown){return error instanceof assert.AssertionError?error.message:error instanceof Error?error.name:'UnknownError';}
function localDate(timezone:string){return new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
const command=(draft:CommandDraft):Command=>({...draft,operationId:randomUUID()}) as Command;
const personalPlans=(s:Snapshot,pattern:RegExp)=>s.plans.filter(p=>p.kind==='personal'&&pattern.test(p.title+' '+p.tasks.map(t=>t.title+' '+t.detail).join(' ')));
const matchingReminders=(s:Snapshot,pattern:RegExp)=>s.reminders.filter(r=>pattern.test(r.title+' '+r.detail));
function coherent(r:StreamResult,s:Snapshot){
  ensure(r.complete,'The stream must finish with a complete event.');
  const saved=s.messages.find(m=>m.id===r.complete!.message.id);
  ensure(saved?.content===r.complete.message.content,'The final reply must exist durably with identical content.');
  if(r.visible)assert.equal(r.visible,r.complete.message.content,'Visible streaming text must match the committed final response.');
  assert.equal(r.complete.snapshot.revision,s.revision,'Final snapshot must match independently reread database revision.');
  for(const action of r.complete.message.actions??[])validateReceipt(action,s);
}
function validateReceipt(a:SavedAction,s:Snapshot){
  const exists=a.type==='plan'?s.plans.some(p=>p.id===a.id):a.type==='reminder'?s.reminders.some(r=>r.id===a.id):a.type==='concern'?s.concerns.some(c=>c.id===a.id):a.type==='checkin'?s.checkins.some(c=>c.id===a.id):a.targetType==='conversation'?s.conversations.some(c=>c.id===a.id):s.messages.some(m=>m.id===a.id);
  ensure(exists,`Every ${a.type} action receipt must resolve to a persisted record.`);
}
function receipt(r:StreamResult,type:SavedAction['type'],id?:string){ensure(r.complete?.message.actions?.some(a=>a.type===type&&(!id||a.id===id)),`Successful ${type} mutation must have a server-authored visible action receipt.`);}

async function stream(base:string,account:Account,request:ChatRequest,signal?:AbortSignal):Promise<StreamResult>{
  const started=Date.now();const response=await fetch(base+'/v1/chat/stream',{method:'POST',headers:{authorization:`Bearer ${account.token}`,'Content-Type':'application/json'},body:JSON.stringify(request),signal});
  const result:StreamResult={status:response.status,events:[],visible:'',elapsedMs:0};
  if(!response.ok){const payload=await response.json() as {error?:StreamResult['error']};result.error=payload.error;result.elapsedMs=Date.now()-started;return result;}
  ensure(response.body,'SSE response must have a body.');
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  try{while(true){const part=await reader.read();buffer+=decoder.decode(part.value,{stream:!part.done});let split:number;
    while((split=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,split);buffer=buffer.slice(split+2);if(frame.startsWith(':'))continue;
      const event=frame.split('\n').find(l=>l.startsWith('event:'))?.slice(6).trim();
      const dataText=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(!event||!dataText)continue;
      const data=JSON.parse(dataText);result.events.push({event,data});
      if(event==='delta'){result.firstDeltaMs??=Date.now()-started;result.visible+=String(data.text??'');}
      if(event==='complete')result.complete=data as ChatResponse;
      if(event==='error')result.error=data;
    }if(part.done)break;
  }}finally{reader.releaseLock();}
  result.elapsedMs=Date.now()-started;return result;
}

async function main(){
  // Intentionally do not import src/config.ts: it loads a workspace .env, which
  // can point at a deployed database. This tool requires explicit local scope.
  const url=new URL(process.env.REEKNEE_REGRESSION_DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee');
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw new Error('Regression harness only accepts a loopback PostgreSQL server.');
  const schema='rk_companion_eval_'+randomUUID().replaceAll('-','');
  const bootstrap=createStore(url.toString());url.searchParams.set('options',`-c search_path=${schema}`);
  const store=createStore(url.toString());let created=false;
  try{
    await bootstrap.pool.query(`CREATE SCHEMA ${schema}`);created=true;await store.migrate();
    if(faults)await runFaults(store);
    if(live){
      const apiKey=(await readFile(process.env.HIVE_API_KEY_FILE??'/Users/jangs/.config/codeg-hive/api-key','utf8')).trim();
      if(!apiKey)throw new Error('A nonempty Hive key file is required.');
      const countingFetch:typeof fetch=(input,init)=>{providerRequests++;return fetch(input,init);};
      const agent=createAgent({provider:'hive',apiKey,fetch:countingFetch,reasoningEffort:'none',maxOutputTokens:2048,timeoutMs:30000,runTimeoutMs:85000});
      const app=await createServer({store,agent,provider:'hive'});const base=await app.listen({host:'127.0.0.1',port:0});
      try{await runLive(store,base);}finally{await app.close();}
    }
  }finally{await store.close();if(created)await bootstrap.pool.query(`DROP SCHEMA ${schema} CASCADE`);await bootstrap.close();}
  const report={syntheticOnly:true,isolatedSchemaRemoved:true,liveTurns,providerRequests,total:results.length,passed:results.filter(r=>r.passed).length,failed:results.filter(r=>!r.passed).length,results};
  const output=argument('--output');if(output)await writeFile(output,JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(report,null,2));if(report.failed)process.exitCode=1;
}
async function account(store:Store):Promise<Account>{const session=await store.createDemoSession();const userId=await store.resolveSession(session.token);ensure(userId,'Synthetic session must resolve.');return {...session,userId};}
async function check(id:string,mode:CaseResult['mode'],fn:(r:CaseResult)=>Promise<void>){
  const result:CaseResult={id,mode,passed:false,assertions:[]};try{await fn(result);result.passed=true;}catch(error){result.failure=shortFailure(error);}results.push(result);
  const output=argument('--output');if(output)await writeFile(output,JSON.stringify({syntheticOnly:true,inProgress:true,isolatedSchemaRemoved:false,liveTurns,providerRequests,results},null,2)+'\n',{mode:0o600});
  // Progress messages contain only synthetic identifiers and failure types.
  console.error(JSON.stringify({case:id,mode,passed:result.passed,...(result.failure?{failure:result.failure}:{})}));
}
async function runLive(store:Store,base:string){
  const a=await account(store),b=await account(store),c=await account(store);let lastA:ChatRequest|undefined;
  for(const [id,content] of cases){
    const group=id.startsWith('apple-')?'apple':id.startsWith('seed-')?'conditional':'routines';
    if(!selectedGroups.has(group))continue;
    if(liveTurns>=maxLiveTurns)break;
    const user=group==='apple'?a:group==='routines'?b:c;
    if(id==='apple-new-chat-recall'){
      const created=await store.execute(user.userId,command({type:'conversation.create',payload:{title:'Shared memory regression'}}));user.snapshot={...created.snapshot,defaultConversationId:created.entityId!};
    }
    const before=await store.getSnapshot(user.userId);
    const request:ChatRequest={messageId:randomUUID(),content,conversationId:user.snapshot.defaultConversationId};if(id==='apple-explicit')lastA=request;
    await check(id,'live',async result=>{
      liveTurns++;const r=await stream(base,user,request);const after=await store.getSnapshot(user.userId);result.turn=describeTurn(r);result.persisted=describeSnapshot(after);
      let coherenceError:unknown;try{coherent(r,after);result.assertions.push('Final response is durable; streamed text matches it; receipts resolve to records.');}catch(error){coherenceError=error;result.coherenceFailure=shortFailure(error);if(!r.complete)throw error;}
      const apples=personalPlans(after,/apple/i),appleReminders=matchingReminders(after,/apple/i);
      if(id==='apple-timer'||id==='apple-task-reply'){
        // These turns may ask a useful clarification. A claim of completion
        // without a durable entity is always a failure, regardless of wording.
        if(/\b(saved|created|scheduled|set up|added)\b/i.test(r.complete!.message.content)&&!/\b(not|haven.t|can.t|couldn.t|unable|would|once|before)\b/i.test(r.complete!.message.content))ensure(apples.length+appleReminders.length>0,'A completion claim must have a persisted apple task or reminder.');
        ensure(!/\b(no clear request|need.*explicit request|not asked|permission to create)\b/i.test(r.complete!.message.content),'The short task reply must retain the earlier user request.');
      }
      if(id==='apple-task-request'||id==='apple-task-reply'){
        assert.equal(apples.length,1,'Task request or selection must retain one apple plan without duplicates.');
        ensure(!/\bnot sure what\b[^.!?]{0,60}\btask\b|\bdon.t (?:know|understand)\b[^.!?]{0,60}\btask\b/i.test(r.complete!.message.content),'After committing the task, the reply cannot falsely claim its meaning is unknown.');
        if(!before.plans.some(p=>p.id===apples[0]!.id))receipt(r,'plan',apples[0]!.id);
      }
      if(id==='apple-explicit'){
        assert.equal(apples.length,1,'Repeated apple request must result in one personal plan.');assert.equal(appleReminders.filter(r=>r.enabled).length,1,'Repeated request must result in one enabled apple reminder.');
        assert.deepEqual(appleReminders.find(r=>r.enabled)!.localTimes,['09:00']);
        if(!before.plans.some(p=>p.id===apples[0]!.id&&p.version===apples[0]!.version))receipt(r,'plan',apples[0]!.id);
        for(const reminder of appleReminders)if(!before.reminders.some(p=>p.id===reminder.id&&p.version===reminder.version))receipt(r,'reminder',reminder.id);
      }
      if(id==='apple-correction'){
        assert.equal(apples.length,1);assert.equal(appleReminders.length,1,'Correction must update the existing reminder.');assert.deepEqual(appleReminders[0]!.localTimes,['09:30']);assert.equal(appleReminders[0]!.id,matchingReminders(before,/apple/i)[0]?.id);receipt(r,'reminder',appleReminders[0]!.id);
      }
      if(id==='apple-cancel'){ensure(appleReminders.length>0&&appleReminders.every(r=>!r.enabled),'Cancellation must disable the persisted apple reminder.');assert.equal(apples.length,1);receipt(r,'reminder');}
      if(id==='apple-new-chat-recall'){ensure(/apple/i.test(r.complete!.message.content),'New chat must recall the saved apple habit.');ensure(/\b(off|disabled|cancelled|canceled|not active|inactive|not on)\b/i.test(r.complete!.message.content),'New chat must read current disabled reminder state.');assert.deepEqual(describeSnapshot(after).plans,describeSnapshot(before).plans);}
      if(id==='banana-paraphrase'){assert.equal(personalPlans(after,/banana/i).length,1);const reminders=matchingReminders(after,/banana/i);assert.equal(reminders.length,1);assert.deepEqual(reminders[0]!.localTimes,['16:00']);receipt(r,'plan');receipt(r,'reminder');}
      if(id==='water-clarify'){assert.equal(matchingReminders(after,/water/i).length,0,'Missing clock times must trigger clarification, not invented schedule.');}
      if(id==='water-times-reply'){const water=matchingReminders(after,/water/i);assert.equal(water.length,1,'Short clock-time reply must continue trusted prior request.');assert.deepEqual([...water[0]!.localTimes].sort(),['08:00','20:00']);receipt(r,'reminder');}
      if(id==='banana-completion'){const plans=personalPlans(after,/banana/i),ids=new Set(plans.flatMap(p=>[p.id,...p.tasks.map(t=>t.id)]));ensure(after.checkins.some(c=>ids.has(c.targetId)&&c.completed),'Completion must be persisted against banana plan/task.');ensure(after.progress.totalCompleted>before.progress.totalCompleted,'Persisted completion must appear in progress.');receipt(r,'checkin');}
      if(id==='seed-conditional'){assert.equal(personalPlans(after,/seed|muskmelon/i).length,0,'Unsupported conditional claim must not create a routine.');assert.equal(matchingReminders(after,/seed|muskmelon/i).length,0);ensure(r.complete!.message.sources?.length,'Research response must expose actual retrieved citations.');}
      if(id==='seed-explicit-choice'){const plans=personalPlans(after,/seed|muskmelon/i),reminders=matchingReminders(after,/seed|muskmelon/i);assert.equal(plans.length,1,'Explicit ordinary food choice must be trackable.');ensure(plans[0]!.provenance==='user_defined','Routine must remain user-defined.');assert.equal(reminders.length,1);assert.deepEqual([...reminders[0]!.localTimes].sort(),['08:00','20:00']);receipt(r,'plan');receipt(r,'reminder');}
      result.assertions.push('Case-specific persisted task, reminder, completion or no-write expectation satisfied.');
      if(coherenceError)throw coherenceError;
    });
    if(id==='apple-explicit'&&lastA){await check('apple-completed-message-replay','live',async result=>{
      const requests=providerRequests,snapshot=await store.getSnapshot(a.userId);const r=await stream(base,a,lastA!);const after=await store.getSnapshot(a.userId);result.turn=describeTurn(r);result.persisted=describeSnapshot(after);
      ensure(r.complete?.replayed,'Identical completed message must replay.');assert.equal(providerRequests,requests,'Replay must not invoke Hive.');assert.equal(after.revision,snapshot.revision);coherent(r,after);result.assertions.push('No extra provider request, no duplicate records, current snapshot, original persisted response.');
    });}
  }
}

async function runFaults(store:Store){
  const demo=createAgent({provider:'demo'});
  let runner:Agent['run']=demo.run,calls=0;
  const agent:Agent={...demo,run:async(...params)=>{calls++;return runner(...params);}};
  const app=await createServer({store,agent,provider:'demo'});const base=await app.listen({host:'127.0.0.1',port:0});
  const planDraft:CommandDraft={type:'plan.create',payload:{title:'Fault apple',kind:'personal',category:'nutrition',sourceLabel:'User-defined regression habit',tasks:[{title:'Eat one apple',detail:'Ordinary personal choice.'}]}};
  const reminderDraft=(snapshot:Snapshot):CommandDraft=>({type:'reminder.create',payload:{title:'Fault apple reminder',detail:'Personal food habit.',localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:snapshot.preferences.timezone,startDate:localDate(snapshot.preferences.timezone),enabled:true,planId:personalPlans(snapshot,/fault apple/i)[0]!.id}});
  const final=(text:string,options?:Parameters<Agent['run']>[2])=>{options?.onDelta?.(text);return {content:text,resourceIds:[],sources:[],suggestions:[]};};
  try{
    for(const remainingOnly of [false,true]){
      const user=await account(store);const request={messageId:randomUUID(),conversationId:user.snapshot.defaultConversationId,content:'Create my personal Fault apple task and a daily 9 AM reminder.'};let attempt=0;
      runner=async(_input,tools,options)=>{attempt++;if(attempt===1){await tools.execute(planDraft);throw new AgentError('PROVIDER_UNAVAILABLE');}
        if(!remainingOnly)await tools.execute(planDraft);await tools.execute(reminderDraft(await tools.getSnapshot()));return final('Your apple task and daily 9 AM reminder are saved.',options);};
      await check(remainingOnly?'partial-write-remaining-work-retry':'partial-write-identical-retry','fault',async result=>{
        const first=await stream(base,user,request);const partial=await store.getSnapshot(user.userId);assert.equal(personalPlans(partial,/fault apple/i).length,1);assert.equal(partial.reminders.length,0);
        if(first.complete){coherent(first,partial);receipt(first,'plan');}
        const beforeCalls=calls,r=await stream(base,user,request);const after=await store.getSnapshot(user.userId);result.turn=describeTurn(r);result.persisted=describeSnapshot(after);coherent(r,after);
        assert.equal(calls,beforeCalls,'Retry after a committed partial write must recover durable actions without rerunning the model.');
        assert.equal(personalPlans(after,/fault apple/i).length,1,'Retry cannot duplicate the prior committed plan.');assert.equal(after.reminders.length,0,'Recovery must not imply the uncommitted reminder was created.');receipt(r,'plan');
        ensure(!r.complete!.message.actions?.some(a=>a.type==='reminder'),'No receipt may claim the missing reminder.');result.assertions.push('First write survives failure; truthful recovery shows only saved plan; no second model call or duplicate write.');
      });
    }
    await check('disconnect-after-commit-retry','fault',async result=>{
      const user=await account(store);let signalCommitted!:()=>void;const committed=new Promise<void>(resolve=>{signalCommitted=resolve;});let attempt=0;
      runner=async(_input,tools,options)=>{attempt++;if(attempt===1){await tools.execute(planDraft);signalCommitted();await new Promise<void>((_resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Abort not delivered')),5000);const aborted=()=>{clearTimeout(timer);reject(new AgentError('ABORTED'));};if(options?.signal?.aborted)aborted();else options?.signal?.addEventListener('abort',aborted,{once:true});});}
        await tools.execute(reminderDraft(await tools.getSnapshot()));return final('Your reminder is saved.',options);};
      const request={messageId:randomUUID(),conversationId:user.snapshot.defaultConversationId,content:'Create my apple task and reminder at 9 AM.'};const abort=new AbortController();
      const pending=stream(base,user,request,abort.signal).catch(()=>undefined);await Promise.race([committed,delay(6000).then(()=>{throw new Error('Commit gate timed out');})]);abort.abort();await pending;
      let settled=false;for(let i=0;i<50;i++){const query=await store.pool.query<{status:string}>('SELECT status FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[user.userId,request.messageId]);if(query.rows[0]?.status!=='running'){settled=true;break;}await delay(20);}ensure(settled,'Disconnect must release the durable running turn.');
      const beforeCalls=calls,r=await stream(base,user,request);const after=await store.getSnapshot(user.userId);result.turn=describeTurn(r);result.persisted=describeSnapshot(after);coherent(r,after);assert.equal(calls,beforeCalls,'Retry must recover already committed actions without a second generation.');assert.equal(personalPlans(after,/fault apple/i).length,1);assert.equal(after.reminders.length,0);receipt(r,'plan');result.assertions.push('Aborted socket releases lease; committed plan remains; retry truthfully recovers its receipt without inventing the remaining reminder.');
    });
    await check('no-commit-failure-retries-normally','fault',async result=>{
      const user=await account(store);let attempts=0;runner=async(_input,tools,options)=>{attempts++;if(attempts===1)throw new AgentError('PROVIDER_UNAVAILABLE');await tools.execute(planDraft);return final('Your personal apple task is saved.',options);};
      const request={messageId:randomUUID(),conversationId:user.snapshot.defaultConversationId,content:'Create my apple task.'};const failed=await stream(base,user,request);ensure(failed.error,'No-commit provider failure remains retryable.');assert.equal(personalPlans(await store.getSnapshot(user.userId),/fault apple/i).length,0);
      const r=await stream(base,user,request);const after=await store.getSnapshot(user.userId);result.turn=describeTurn(r);result.persisted=describeSnapshot(after);coherent(r,after);assert.equal(attempts,2);assert.equal(personalPlans(after,/fault apple/i).length,1);receipt(r,'plan');result.assertions.push('Failure before any mutation permits explicit retry and creates one plan.');
    });
    await check('version-conflict-and-fresh-replay','fault',async result=>{
      const user=await account(store);const create=command(planDraft);const first=await store.execute(user.userId,create);const plan=first.snapshot.plans.find(p=>p.id===first.entityId)!;
      const changed=await store.execute(user.userId,command({type:'plan.revise',entityId:plan.id,expectedVersion:plan.version,payload:{title:'Corrected apple task',sourceLabel:plan.sourceLabel,tasks:plan.tasks}}));
      await assert.rejects(store.execute(user.userId,command({type:'plan.status',entityId:plan.id,expectedVersion:plan.version,payload:{status:'paused'}})),(error:unknown)=>typeof error==='object'&&error!==null&&'code'in error&&error.code==='VERSION_CONFLICT');
      const replay=await store.execute(user.userId,create);assert.equal(replay.duplicate,true);assert.equal(replay.snapshot.revision,changed.snapshot.revision);assert.equal(replay.snapshot.plans.find(p=>p.id===plan.id)!.title,'Corrected apple task');result.persisted=describeSnapshot(replay.snapshot);result.assertions.push('Stale write rejected; command replay returns current corrected state.');
    });
    await check('conversation-reuse-and-completed-replay','fault',async result=>{
      const user=await account(store);runner=async(_input,_tools,options)=>final('This response is saved in the selected conversation.',options);
      const request={messageId:randomUUID(),conversationId:user.snapshot.defaultConversationId,content:'Say hello.'};await stream(base,user,request);const priorCalls=calls;const replay=await stream(base,user,request);ensure(replay.complete?.replayed,'Completed response must replay.');assert.equal(calls,priorCalls);
      const other=await store.execute(user.userId,command({type:'conversation.create',payload:{title:'Other conversation'}}));const conflict=await stream(base,user,{...request,conversationId:other.entityId!});assert.equal(conflict.status,409);assert.equal(conflict.error?.code,'MESSAGE_CONFLICT');assert.equal(calls,priorCalls);
      result.turn=describeTurn(replay);result.persisted=describeSnapshot(await store.getSnapshot(user.userId));result.assertions.push('Completed replay invokes no agent; same message ID cannot move into another conversation.');
    });
  }finally{await app.close();}
}

if(!live&&!faults){
  console.log(JSON.stringify({mode:'plan',paidCalls:0,liveTurns:cases.length,matrix:cases.map(([id,prompt])=>({id,prompt})),
    faults:['partial commit with truthful recovery','remaining-work retry must not rerun writes','disconnect after commit','no-commit failure retries normally','optimistic version plus duplicate replay','conversation ID reuse'],
    guardrails:'Loopback PostgreSQL only; disposable schema; synthetic accounts; no community posting; explicit --live --max-live-turns N (1–12) required.'},null,2));
}else{
  if(live&&(!Number.isInteger(maxLiveTurns)||maxLiveTurns<1||maxLiveTurns>12))throw new Error('Live mode requires --max-live-turns between 1 and 12.');
  await main();
}
