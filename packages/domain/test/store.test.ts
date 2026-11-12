import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Pool } from 'pg';
import type { ChatResponse, Command, Concern, Preferences,CommunityCommand,Checkin } from '@reeknee/contracts';
import { createStore, DomainError, nextAllowedTime,nextReminderOccurrence,localTimeInstant,buildProgress } from '../src/index.ts';
import {localDate,addDays} from '../src/recurrence.ts';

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

test('starting another service on a current schema does not acquire DDL locks against live reads',async()=>{
  const client=await store.pool.connect();let timeout:ReturnType<typeof setTimeout>|undefined;
  let pending:Promise<void>|undefined;
  try{
    await client.query('BEGIN');await client.query('LOCK TABLE rk_activity_logs IN ACCESS SHARE MODE');
    pending=store.migrate();
    await Promise.race([pending,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Current-schema startup unexpectedly waited for a DDL lock')),1000);})]);
  }finally{
    if(timeout)clearTimeout(timeout);await client.query('ROLLBACK');client.release();await pending;
  }
});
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

test('personal plans track user choices without claiming clinical approval',async()=>{
  const {userId}=await account();
  const result=await store.execute(userId,command({type:'plan.create',payload:{title:'My chosen food habit',kind:'personal',category:'nutrition',sourceLabel:'My own preference; no healing claim',tasks:[{title:'Record my chosen snack',detail:'A personal tracking entry.'}]}}));
  const plan=result.snapshot.plans.find(item=>item.id===result.entityId)!;assert.equal(plan.status,'active');assert.equal(plan.provenance,'user_defined');assert.equal(plan.category,'nutrition');
  const logged=await store.execute(userId,command({type:'activity.log',payload:{planId:plan.id,expectedPlanVersion:1,taskId:plan.tasks[0]!.id,completed:true,note:'Recorded my choice'}}));
  assert.equal(logged.snapshot.checkins.length,1);assert.equal(logged.snapshot.progress.totalCompleted,1);
});

test('new conversations preserve shared memory, enforce ownership and persist bookmarks',async()=>{
  const a=await account(),b=await account();await concern(a.userId);
  const created=await store.execute(a.userId,command({type:'conversation.create',payload:{title:'Nutrition questions'}}));const conversationId=created.entityId!;
  const request={messageId:randomUUID(),content:'What do you remember?',conversationId};const turn=await store.beginChatTurn(a.userId,request);assert.equal(turn.status,'claimed');if(turn.status!=='claimed')throw new Error('Expected claim');
  assert.equal(turn.snapshot.concerns.length,1);assert.equal(turn.snapshot.messages[0]!.conversationId,conversationId);
  const response:ChatResponse={message:{id:randomUUID(),role:'assistant',content:'Your saved concern is available.',createdAt:new Date().toISOString(),sources:[{id:'ref',title:'Reference',url:'https://medlineplus.gov/',publisher:'NLM',snippet:'External reference metadata',evidenceType:'general'}],suggestions:['Show my reminders']},snapshot:turn.snapshot,provider:'demo',replayed:false};
  await store.finishChatTurn(a.userId,request.messageId,response,turn.leaseId);
  const bookmarked=await store.execute(a.userId,command({type:'message.bookmark',entityId:response.message.id,payload:{bookmarked:true}}));assert.equal(bookmarked.snapshot.messages.find(item=>item.id===response.message.id)!.bookmarked,true);
  const replay=await store.getChatTurn(a.userId,request.messageId);assert.equal(replay!.message.conversationId,conversationId);assert.equal(replay!.message.sources![0]!.id,'ref');assert.equal(replay!.message.bookmarked,true);
  await assert.rejects(store.beginChatTurn(b.userId,{messageId:randomUUID(),content:'Private history',conversationId}),isError('NOT_FOUND',404));
  await store.execute(a.userId,command({type:'conversation.archive',entityId:conversationId,expectedVersion:1,payload:{archived:true}}));
  await assert.rejects(store.beginChatTurn(a.userId,{messageId:randomUUID(),content:'Another turn',conversationId}),isError('CONVERSATION_ARCHIVED',409));
  assert.equal((await store.beginChatTurn(a.userId,request)).status,'completed');
});

test('recurrence handles two daily slots, rest days, spring gaps and autumn folds',()=>{
  assert.equal(localTimeInstant('2027-03-14','02:30','America/New_York')!.toISOString(),'2027-03-14T07:00:00.000Z');
  assert.equal(localTimeInstant('2027-11-07','01:30','America/New_York')!.toISOString(),'2027-11-07T05:30:00.000Z');
  const routine={enabled:true,localTimes:['08:00','20:00'],weekdays:[1,2,3,4,5],timezone:'Asia/Kolkata',startDate:'2027-01-01'};
  assert.equal(nextReminderOccurrence(routine,new Date('2027-01-01T02:30:00Z'))!.dueAt,'2027-01-01T14:30:00.000Z');
  assert.equal(nextReminderOccurrence(routine,new Date('2027-01-01T14:30:00Z'))!.dueAt,'2027-01-04T02:30:00.000Z');
  assert.equal(nextReminderOccurrence({...routine,timezone:'America/New_York',weekdays:[0,1,2,3,4,5,6],localTimes:['01:30']},new Date('2027-11-07T05:31:00Z'))!.dueAt,'2027-11-08T06:30:00.000Z');
});

test('explicit personal reminders deliver once per occurrence despite concern opt-out',async()=>{
  const {userId}=await account();await store.execute(userId,command({type:'preferences.update',payload:{timezone:'UTC',quietStart:0,quietEnd:0}}));
  const year=new Date().getUTCFullYear()+2,startDate=`${year}-02-01`;
  const created=await store.execute(userId,command({type:'reminder.create',payload:{title:'My chosen snack',detail:'Personal food habit, no recovery claim',localTimes:['08:00','20:00'],weekdays:[0,1,2,3,4,5,6],timezone:'UTC',startDate,enabled:true}}));
  assert.equal(created.snapshot.preferences.followupsEnabled,false);assert.equal(created.snapshot.reminders[0]!.nextDueAt,`${startDate}T08:00:00.000Z`);
  await Promise.all([store.processDueReminders(new Date(`${startDate}T08:01:00Z`)),store.processDueReminders(new Date(`${startDate}T08:01:00Z`))]);
  let snapshot=await store.getSnapshot(userId);assert.equal(snapshot.notifications.length,1);assert.equal(snapshot.notifications[0]!.reminderId,created.entityId);assert.equal(snapshot.reminders[0]!.nextDueAt,`${startDate}T20:00:00.000Z`);
  await store.processDueReminders(new Date(`${startDate}T20:01:00Z`));snapshot=await store.getSnapshot(userId);assert.equal(snapshot.notifications.length,2);
  await store.execute(userId,command({type:'reminder.toggle',entityId:created.entityId!,expectedVersion:1,payload:{enabled:false}}));
  await store.processDueReminders(new Date(`${year}-02-02T21:00:00Z`));assert.equal((await store.getSnapshot(userId)).notifications.length,2);
});

test('personal reminder changes are scoped/versioned and current quiet hours delay delivery',async()=>{
  const a=await account(),b=await account();const year=new Date().getUTCFullYear()+3,startDate=`${year}-01-01`;
  await store.execute(a.userId,command({type:'preferences.update',payload:{timezone:'UTC',quietStart:21,quietEnd:8}}));
  const created=await store.execute(a.userId,command({type:'reminder.create',payload:{title:'My daily reflection',detail:'Write a note',localTimes:['22:00'],weekdays:[0,1,2,3,4,5,6],timezone:'UTC',startDate,enabled:true}}));
  await assert.rejects(store.execute(b.userId,command({type:'reminder.toggle',entityId:created.entityId!,expectedVersion:1,payload:{enabled:false}})),isError('NOT_FOUND',404));
  await store.processDueReminders(new Date(`${startDate}T22:01:00Z`));let snapshot=await store.getSnapshot(a.userId);assert.equal(snapshot.notifications.length,0);assert.equal(snapshot.reminders[0]!.nextDueAt,`${year}-01-02T08:00:00.000Z`);
  await store.processDueReminders(new Date(`${year}-01-02T08:00:00Z`));assert.equal((await store.getSnapshot(a.userId)).notifications.length,1);
  await store.execute(a.userId,command({type:'reminder.toggle',entityId:created.entityId!,expectedVersion:1,payload:{enabled:false}}));
  await assert.rejects(store.execute(a.userId,command({type:'reminder.toggle',entityId:created.entityId!,expectedVersion:1,payload:{enabled:true}})),isError('VERSION_CONFLICT',409));
});

test('daily check-ins are durable per target/date/slot and future dates are rejected',async()=>{
  const {userId,snapshot}=await account();const plan=snapshot.plans[0]!,today=snapshot.progress.today;
  const payload={targetType:'task' as const,targetId:plan.tasks[0]!.id,localDate:today,completed:true,note:'Finished reading'};
  await Promise.all(Array.from({length:4},()=>store.execute(userId,command({type:'checkin.log',payload}))));
  let current=await store.getSnapshot(userId);assert.equal(current.checkins.length,1);assert.equal(current.progress.totalCompleted,1);assert.equal(current.progress.currentStreak,1);
  await store.execute(userId,command({type:'checkin.log',payload:{...payload,completed:false,note:'Correction'}}));current=await store.getSnapshot(userId);assert.equal(current.checkins.length,1);assert.equal(current.progress.totalCompleted,0);
  await assert.rejects(store.execute(userId,command({type:'checkin.log',payload:{...payload,localDate:'2099-01-01'}})),isError('FUTURE_CHECKIN',422));
  const future=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const reminder=await store.execute(userId,command({type:'reminder.create',payload:{title:'Two daily entries',detail:'My tracking',localTimes:['08:00','20:00'],weekdays:[0,1,2,3,4,5,6],timezone:'UTC',startDate:future,enabled:false}}));
  for(const slot of ['08:00','20:00'])await store.execute(userId,command({type:'checkin.log',payload:{targetType:'reminder',targetId:reminder.entityId!,localDate:localDate(new Date(),'UTC'),slot,completed:true,note:''}}));
  assert.equal((await store.getSnapshot(userId)).progress.totalCompleted,2);
});

test('progress counts local calendar days, preserves yesterday streak and resets after gaps',()=>{
  const dates=['2027-01-01','2027-01-02','2027-01-04','2027-01-05'];
  const checkins:Checkin[]=dates.map(date=>({id:randomUUID(),targetType:'plan',targetId:randomUUID(),localDate:date,timezone:'Asia/Kolkata',completed:true,note:'',createdAt:`${date}T05:00:00Z`,updatedAt:`${date}T05:00:00Z`}));
  const progress=buildProgress(checkins,'Asia/Kolkata',new Date('2027-01-05T20:00:00Z'));assert.equal(progress.today,'2027-01-06');assert.equal(progress.currentStreak,2);assert.equal(progress.longestStreak,2);assert.equal(progress.totalCompleted,4);assert.equal(progress.days.length,366);
  assert.equal(buildProgress(checkins,'Asia/Kolkata',new Date('2027-01-07T05:00:00Z')).currentStreak,0);
});

async function join(userId:string,alias:string){return store.executeCommunity(userId,{operationId:randomUUID(),type:'member.join',payload:{alias,acceptRules:true}});}
test('community requires explicit alias consent and never exposes private profile or records',async()=>{
  const a=await account(),b=await account();await concern(a.userId);await store.execute(a.userId,command({type:'profile.update',payload:{name:'PRIVATE NAME'}}));
  const before=await store.getCommunityFeed(a.userId);assert.equal(before.member.joined,false);assert.notEqual(before.member.alias,'PRIVATE NAME');
  const create:CommunityCommand={operationId:randomUUID(),type:'post.create',payload:{channelId:'milestones',title:'A small win',body:'I wrote my appointment questions.'}};
  await assert.rejects(store.executeCommunity(a.userId,create),isError('COMMUNITY_JOIN_REQUIRED',403));
  await join(a.userId,'WalkingOak');await join(b.userId,'SteadyRiver');
  const posted=await Promise.all([store.executeCommunity(a.userId,create),store.executeCommunity(a.userId,create)]);assert.equal(posted.filter(item=>!item.duplicate).length,1);
  const feed=await store.getCommunityFeed(b.userId,'milestones');assert.equal(feed.posts.length,1);assert.equal(feed.posts[0]!.author.alias,'WalkingOak');assert.ok(!JSON.stringify(feed).includes('PRIVATE NAME'));assert.ok(!JSON.stringify(feed).includes('User reports discomfort'));
  await assert.rejects(store.executeCommunity(b.userId,{operationId:randomUUID(),type:'post.delete',entityId:posted[0]!.entityId!,expectedVersion:1,payload:{}}),isError('NOT_OWNER',403));
});

test('community comments, reactions, blocks and reports enforce visibility without leaking other members',async()=>{
  const a=await account(),b=await account();const ma=await join(a.userId,'NorthStar'),mb=await join(b.userId,'QuietPath');
  const posted=await store.executeCommunity(a.userId,{operationId:randomUUID(),type:'post.create',payload:{channelId:'questions',title:'How do you organize questions?',body:'Interested in your organization methods.'}});const postId=posted.entityId!;
  const commented=await store.executeCommunity(b.userId,{operationId:randomUUID(),type:'comment.create',payload:{postId,body:'I keep a short notebook.'}});
  await Promise.all(Array.from({length:3},()=>store.executeCommunity(b.userId,{operationId:randomUUID(),type:'reaction.set',entityId:postId,payload:{reaction:'support'}})));
  let thread=await store.getCommunityThread(a.userId,postId);assert.equal(thread.comments.length,1);assert.equal(thread.post.reactions.support,1);
  const own=await store.exportCommunity(a.userId);assert.equal(own.posts.length,1);assert.equal(own.comments.length,0);assert.ok(!JSON.stringify(own).includes('I keep a short notebook'));
  await store.executeCommunity(a.userId,{operationId:randomUUID(),type:'member.block',payload:{memberId:mb.feed.member.id,blocked:true}});
  assert.equal((await store.getCommunityThread(a.userId,postId)).comments.length,0);await assert.rejects(store.getCommunityThread(b.userId,postId),isError('NOT_FOUND',404));
  await store.executeCommunity(a.userId,{operationId:randomUUID(),type:'member.block',payload:{memberId:mb.feed.member.id,blocked:false}});
  await store.executeCommunity(a.userId,{operationId:randomUUID(),type:'report.create',payload:{targetType:'comment',targetId:commented.entityId!,reason:'Please review this comment'}});assert.equal((await store.getCommunityThread(a.userId,postId)).comments.length,0);
  await store.executeCommunity(b.userId,{operationId:randomUUID(),type:'report.create',payload:{targetType:'post',targetId:postId,reason:'Please review this post'}});assert.ok(!(await store.getCommunityFeed(a.userId)).posts.some(item=>item.id===postId));await assert.rejects(store.getCommunityThread(a.userId,postId),isError('NOT_FOUND',404));
  await store.deleteAccount(a.userId);ownedUsers.delete(a.userId);assert.equal((await store.pool.query('SELECT id FROM rk_community_members WHERE id=$1',[ma.feed.member.id])).rowCount,0);assert.equal((await store.pool.query('SELECT id FROM rk_community_posts WHERE id=$1',[postId])).rowCount,0);assert.equal((await store.pool.query('SELECT id FROM rk_community_comments WHERE post_id=$1',[postId])).rowCount,0);
});

test('additive migration backfills legacy conversation/history once without changing existing content',async()=>{
  const {userId}=await account();const messageId=randomUUID();await store.appendMessage(userId,{id:messageId,role:'user',content:'Legacy history remains intact.',createdAt:new Date().toISOString()});
  await store.pool.query("UPDATE rk_messages SET conversation_id=NULL,data=data-'conversationId' WHERE user_id=$1 AND id=$2",[userId,messageId]);
  // Simulate an installation before conversation migration, only in this suite's owned schema.
  await store.pool.query('DELETE FROM rk_schema_migrations WHERE version=3');
  await store.migrate();const snapshot=await store.getSnapshot(userId);assert.equal(snapshot.messages[0]!.content,'Legacy history remains intact.');assert.equal(snapshot.messages[0]!.conversationId,snapshot.defaultConversationId);
  await store.migrate();assert.equal((await store.getSnapshot(userId)).conversations.length,1);
});

test('conversation auto-titles skip greetings and preserve explicitly named chats',async()=>{
  const {userId}=await account();const created=await store.execute(userId,command({type:'conversation.create',payload:{title:'New chat'}}));const conversationId=created.entityId!;
  await store.appendMessage(userId,{id:randomUUID(),conversationId,role:'user',content:'Hello!',createdAt:new Date().toISOString()});assert.equal((await store.getSnapshot(userId)).conversations.find(item=>item.id===conversationId)!.title,'New chat');
  await store.appendMessage(userId,{id:randomUUID(),conversationId,role:'user',content:'Help me organize my next appointment questions\nI have several.',createdAt:new Date().toISOString()});let current=(await store.getSnapshot(userId)).conversations.find(item=>item.id===conversationId)!;assert.equal(current.title,'Help me organize my next appointment questions');assert.equal(current.version,2);
  await store.execute(userId,command({type:'conversation.rename',entityId:conversationId,expectedVersion:2,payload:{title:'My appointment notebook'}}));
  await store.appendMessage(userId,{id:randomUUID(),conversationId,role:'user',content:'A completely different topic',createdAt:new Date().toISOString()});current=(await store.getSnapshot(userId)).conversations.find(item=>item.id===conversationId)!;assert.equal(current.title,'My appointment notebook');
  const emojiChat=await store.execute(userId,command({type:'conversation.create',payload:{title:'New chat'}}));
  await store.appendMessage(userId,{id:randomUUID(),conversationId:emojiChat.entityId!,role:'user',content:`${'a'.repeat(79)}😀 trailing`,createdAt:new Date().toISOString()});
  const emojiTitle=(await store.getSnapshot(userId)).conversations.find(item=>item.id===emojiChat.entityId)!.title;assert.equal(Array.from(emojiTitle).length,80);assert.equal(Array.from(emojiTitle).at(-1),'😀');
});

test('operator moderation can approve or remove reported items with a private audit',async()=>{
  const a=await account(),b=await account();await join(a.userId,'CalmPine');await join(b.userId,'BrightHill');
  const posted=await store.executeCommunity(a.userId,{operationId:randomUUID(),type:'post.create',payload:{channelId:'general',title:'My journal method',body:'I use a notebook.'}});const postId=posted.entityId!;
  await store.executeCommunity(b.userId,{operationId:randomUUID(),type:'report.create',payload:{targetType:'post',targetId:postId,reason:'Review wording'}});
  const pending=await store.listPendingCommunity();assert.ok(pending.some(item=>item.id===postId&&item.reports.some(report=>report.reason==='Review wording')));
  await store.moderateCommunity('post',postId,'approve','Reviewed as a personal organization experience.');assert.equal((await store.getCommunityThread(b.userId,postId)).post.id,postId);
  await store.executeCommunity(b.userId,{operationId:randomUUID(),type:'report.create',payload:{targetType:'post',targetId:postId,reason:'New issue'}});
  await store.moderateCommunity('post',postId,'remove','Removed by the preview operator.');await assert.rejects(store.getCommunityThread(a.userId,postId),isError('NOT_FOUND',404));
  const audit=await store.pool.query('SELECT id FROM rk_community_moderation_audit WHERE target_id=$1',[postId]);assert.equal(audit.rowCount,2);assert.ok(!JSON.stringify(await store.getCommunityFeed(b.userId)).includes('Reviewed as a personal'));
});

test('legacy activity backfill preserves local dates, latest corrections and existing check-ins',async()=>{
  const {userId,snapshot}=await account();const plan=snapshot.plans[0]!,first=plan.tasks[0]!,second=plan.tasks[1]!;
  async function legacy(taskId:string,completed:boolean,createdAt:string,note:string){const id=randomUUID();await store.pool.query('INSERT INTO rk_activity_logs(user_id,id,plan_id,task_id,data) VALUES($1,$2,$3,$4,$5)',[userId,id,plan.id,taskId,JSON.stringify({id,planId:plan.id,planVersion:1,taskId,completed,note,createdAt})]);}
  await legacy(first.id,true,'2025-01-01T19:00:00.000Z','First report');await legacy(first.id,false,'2025-01-01T20:00:00.000Z','Corrected same local day');await legacy(first.id,true,'2025-01-02T19:00:00.000Z','Next local day');await legacy(second.id,false,'2025-01-01T20:00:00.000Z','Old log must not overwrite newer check-in');
  const existingId=randomUUID();const existing:Checkin={id:existingId,targetType:'task',targetId:second.id,localDate:'2025-01-02',timezone:'Asia/Kolkata',completed:true,note:'Existing new-system correction',createdAt:'2025-01-03T00:00:00.000Z',updatedAt:'2025-01-03T00:00:00.000Z'};
  await store.pool.query('INSERT INTO rk_checkins(user_id,id,target_type,target_id,local_date,slot,data) VALUES($1,$2,\'task\',$3,$4,\'\',$5)',[userId,existingId,second.id,existing.localDate,JSON.stringify(existing)]);
  // This migration marker is removed only inside this suite's disposable schema.
  await store.pool.query('DELETE FROM rk_schema_migrations WHERE version=4');await store.migrate();
  const migrated=await store.getSnapshot(userId);const day2=migrated.checkins.find(item=>item.targetId===first.id&&item.localDate==='2025-01-02')!;assert.equal(day2.completed,false);assert.equal(day2.note,'Corrected same local day');assert.equal(day2.timezone,'Asia/Kolkata');assert.equal(migrated.checkins.find(item=>item.targetId===first.id&&item.localDate==='2025-01-03')!.completed,true);assert.deepEqual(migrated.checkins.find(item=>item.id===existingId),existing);
  const count=migrated.checkins.length;await store.migrate();assert.equal((await store.getSnapshot(userId)).checkins.length,count);
});

test('reminder check-ins use their configured timezone across the date boundary',async()=>{
  const {userId}=await account();await store.execute(userId,command({type:'preferences.update',payload:{timezone:'UTC'}}));
  for(const timezone of ['Pacific/Kiritimati','America/Adak']){
    const today=localDate(new Date(),timezone);const reminder=await store.execute(userId,command({type:'reminder.create',payload:{title:'Timezone-specific habit',detail:'User-defined tracker',localTimes:['08:00'],weekdays:[0,1,2,3,4,5,6],timezone,startDate:today,enabled:false}}));
    const recorded=await store.execute(userId,command({type:'checkin.log',payload:{targetType:'reminder',targetId:reminder.entityId!,localDate:today,slot:'08:00',completed:true,note:'My local day'}}));
    const checkin=recorded.snapshot.checkins.find(item=>item.targetId===reminder.entityId)!;assert.equal(checkin.localDate,today);assert.equal(checkin.timezone,timezone);
    await assert.rejects(store.execute(userId,command({type:'checkin.log',payload:{targetType:'reminder',targetId:reminder.entityId!,localDate:addDays(today,1),slot:'08:00',completed:true,note:''}})),isError('FUTURE_CHECKIN',422));
  }
});

test('progress projects cross-zone check-ins into account calendar without moving corrections',()=>{
  const firstLogged='2027-01-01T13:00:00.000Z';
  const current:Checkin={id:randomUUID(),targetType:'reminder',targetId:randomUUID(),localDate:'2027-01-02',slot:'08:00',timezone:'Pacific/Kiritimati',completed:true,note:'Current source-local day',createdAt:firstLogged,updatedAt:firstLogged};
  let progress=buildProgress([current],'UTC',new Date(firstLogged));assert.equal(progress.today,'2027-01-01');assert.equal(progress.totalCompleted,1);assert.equal(progress.days.find(day=>day.date==='2027-01-01')!.completed,1);assert.equal(progress.currentStreak,1);
  const corrected={...current,updatedAt:'2027-01-03T14:00:00.000Z'};progress=buildProgress([corrected],'UTC',new Date('2027-01-03T15:00:00Z'));assert.equal(progress.days.find(day=>day.date==='2027-01-01')!.completed,1);assert.equal(progress.days.find(day=>day.date==='2027-01-03')!.completed,0);
  const backdated={...current,id:randomUUID(),localDate:'2026-12-31',createdAt:firstLogged};progress=buildProgress([backdated],'UTC',new Date(firstLogged));assert.equal(progress.days.find(day=>day.date==='2026-12-30')!.completed,1);
  const sameZone={...current,id:randomUUID(),timezone:'UTC',localDate:'2026-12-31'};assert.equal(buildProgress([sameZone],'UTC',new Date(firstLogged)).days.find(day=>day.date==='2026-12-31')!.completed,1);
  assert.equal(current.localDate,'2027-01-02');assert.equal(current.timezone,'Pacific/Kiritimati');
});
