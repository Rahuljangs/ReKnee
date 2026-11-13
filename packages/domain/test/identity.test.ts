import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {accountBootstrapSchema} from '@reeknee/contracts';
import type {Command} from '@reeknee/contracts';
import {createStore,DomainError,buildProgress,nextReminderOccurrence} from '../src/index.ts';
import {localDate} from '../src/recurrence.ts';
import {initialMigration,identityMigration} from '../src/migration.ts';
import {demoProfile,defaultPreferences} from '../src/seed.ts';

const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const schema=`rk_identity_test_${randomUUID().replaceAll('-','')}`;
const url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);
const bootstrap=new Pool({connectionString:base}),store=createStore(url.toString());
before(async()=>{await bootstrap.query(`CREATE SCHEMA ${schema}`);await store.migrate();});
after(async()=>{await store.close();await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`);await bootstrap.end();});
const subject=()=>`user_${randomUUID().replaceAll('-','')}`;
const command=(input:Omit<Command,'operationId'>)=>({operationId:randomUUID(),...input}) as Command;
const errorCode=(code:string)=>(error:unknown)=>error instanceof DomainError&&error.code===code;
async function preview(){const session=await store.createDemoSession();return {...session,userId:(await store.resolveSession(session.token))!};}
async function note(userId:string){return store.execute(userId,command({type:'concern.create',payload:{title:'User-entered concern',details:'A user report',side:'left',bodyRegion:'knee'}}));}

test('concurrent Clerk provisioning is idempotent and creates a blank real profile without synthetic recovery records',async()=>{
  const sub=subject();const results=await Promise.all(Array.from({length:8},()=>store.getOrCreateClerkUser(sub)));
  assert.equal(new Set(results.map(result=>result.userId)).size,1);assert.equal(results.filter(result=>!result.existing).length,1);
  const first=results[0]!.snapshot;assert.equal(first.profile.demo,false);assert.equal(first.profile.onboardingCompleted,false);assert.equal(first.profile.name,'');assert.equal(first.profile.procedure,'');assert.equal(first.profile.side,'unspecified');assert.equal(first.profile.surgeryDate,null);assert.deepEqual(first.profile.restrictions,[]);
  assert.equal(first.preferences.timezone,'UTC');assert.equal(first.preferences.followupsEnabled,false);
  for(const collection of [first.concerns,first.observations,first.plans,first.logs,first.followups,first.reminders,first.checkins,first.messages])assert.deepEqual(collection,[]);
  assert.equal(first.conversations.length,1);assert.ok(first.defaultConversationId);assert.ok(first.memories[0]?.sourceIds.length);
  assert.equal(await store.resolveClerkUser(sub),results[0]!.userId);
  const identities=await store.pool.query('SELECT user_id FROM rk_clerk_identities WHERE subject=$1',[sub]);assert.equal(identities.rowCount,1);
  const sessions=await store.pool.query('SELECT token_hash FROM rk_sessions WHERE user_id=$1',[results[0]!.userId]);assert.equal(sessions.rowCount,0);
});
test('detected timezone initializes only a new account and never replaces an existing chosen timezone',async()=>{
  const sub=subject(),first=await store.getOrCreateAccount('firebase',sub,'Asia/Calcutta');
  assert.equal(first.snapshot.preferences.timezone,'Asia/Calcutta');assert.equal(first.snapshot.progress.today,localDate(new Date(first.snapshot.serverTime),'Asia/Calcutta'));
  const again=await store.getOrCreateAccount('firebase',sub,'America/New_York');assert.equal(again.snapshot.preferences.timezone,'Asia/Calcutta');
  await store.execute(first.userId,command({type:'preferences.update',payload:{timezone:'Pacific/Auckland'}}));
  assert.equal((await store.getOrCreateAccount('firebase',sub,'UTC')).snapshot.preferences.timezone,'Pacific/Auckland');
  const invalid=subject();await assert.rejects(store.getOrCreateAccount('firebase',invalid,'not/a-zone'),errorCode('INVALID_TIMEZONE'));assert.equal(await store.resolveAccount('firebase',invalid),null);
  const utcSubject=subject(),utc=await store.getOrCreateAccount('firebase',utcSubject,'UTC');
  assert.equal((await store.getOrCreateAccount('firebase',utcSubject,'Asia/Kolkata')).snapshot.preferences.timezone,'UTC');
  const legacy=await preview();await store.execute(legacy.userId,command({type:'preferences.update',payload:{timezone:'America/Los_Angeles'}}));
  const importedSubject=subject(),imported=await store.claimPreviewAccount('firebase',importedSubject,legacy.token);
  assert.equal(imported.snapshot.preferences.timezone,'America/Los_Angeles');assert.equal(imported.snapshot.profile.onboardingCompleted,false);
  assert.equal((await store.getOrCreateAccount('firebase',importedSubject,'Asia/Kolkata')).snapshot.preferences.timezone,'America/Los_Angeles');
  assert.equal((await store.getSnapshot(utc.userId)).preferences.timezone,'UTC');
  const racing=subject(),results=await Promise.all(['Asia/Kolkata','America/New_York'].map(zone=>store.getOrCreateAccount('firebase',racing,zone)));
  assert.equal(results[0]!.userId,results[1]!.userId);assert.equal(results[0]!.snapshot.preferences.timezone,results[1]!.snapshot.preferences.timezone);
});
test('onboarding confirms profile and timezone atomically, retries once, and cannot replace a completed account zone',async()=>{
  const account=await store.getOrCreateAccount('firebase',subject(),'UTC');
  const draft=command({type:'profile.update',payload:{name:'Synthetic',onboardingCompleted:true,onboardingTimezone:'Asia/Kolkata'}});
  const first=await store.execute(account.userId,draft);assert.equal(first.snapshot.profile.onboardingCompleted,true);assert.equal(first.snapshot.preferences.timezone,'Asia/Kolkata');assert.equal(first.snapshot.progress.timezone,'Asia/Kolkata');
  assert.equal('onboardingTimezone' in first.snapshot.profile,false);
  assert.equal((await store.execute(account.userId,draft)).duplicate,true);
  await assert.rejects(store.execute(account.userId,command({type:'profile.update',payload:{onboardingCompleted:true,onboardingTimezone:'UTC'}})),errorCode('ONBOARDING_COMPLETE'));
  assert.equal((await store.getSnapshot(account.userId)).preferences.timezone,'Asia/Kolkata');
  const invalid=await store.getOrCreateAccount('firebase',subject(),'UTC');
  await assert.rejects(store.execute(invalid.userId,command({type:'profile.update',payload:{name:'Must not save',onboardingCompleted:true,onboardingTimezone:'not/a-zone'}})),errorCode('INVALID_COMMAND'));
  const unchanged=await store.getSnapshot(invalid.userId);assert.equal(unchanged.profile.name,'');assert.equal(unchanged.profile.onboardingCompleted,false);assert.equal(unchanged.preferences.timezone,'UTC');
});
test('concurrent onboarding confirmations have one atomic winner and replay cannot revert a later explicit preference',async()=>{
  const account=await store.getOrCreateAccount('firebase',subject(),'UTC');
  const drafts=['Asia/Kolkata','America/New_York'].map(zone=>command({type:'profile.update',payload:{name:zone,onboardingCompleted:true,onboardingTimezone:zone}}));
  const results=await Promise.allSettled(drafts.map(draft=>store.execute(account.userId,draft)));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const rejected=results.find(result=>result.status==='rejected');assert.ok(rejected?.status==='rejected'&&errorCode('ONBOARDING_COMPLETE')(rejected.reason));
  const current=await store.getSnapshot(account.userId);assert.equal(current.profile.name,current.preferences.timezone);assert.equal(current.profile.onboardingCompleted,true);
  await store.execute(account.userId,command({type:'preferences.update',payload:{timezone:'Pacific/Auckland'}}));
  const winner=results.findIndex(result=>result.status==='fulfilled');const replay=await store.execute(account.userId,drafts[winner]!);
  assert.equal(replay.duplicate,true);assert.equal(replay.snapshot.preferences.timezone,'Pacific/Auckland');
});
test('local progress date and a 9am reminder agree across UTC midnight boundaries',()=>{
  const instant=new Date('2026-11-13T18:31:00Z'),zone='Asia/Calcutta';
  assert.equal(buildProgress([],zone,instant).today,'2026-11-14');
  assert.equal(buildProgress([],'America/Los_Angeles',new Date('2026-11-14T00:01:00Z')).today,'2026-11-13');
  const due=nextReminderOccurrence({timezone:zone,startDate:'2026-11-14',localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],enabled:true},instant);
  assert.equal(due?.localDate,'2026-11-14');assert.equal(due?.dueAt,'2026-11-14T03:30:00.000Z');
});
test('Clerk subjects isolate records and onboarding stores only user-supplied recovery details',async()=>{
  const a=await store.getOrCreateClerkUser(subject()),b=await store.getOrCreateClerkUser(subject());await note(a.userId);
  assert.equal((await store.getSnapshot(b.userId)).concerns.length,0);
  const updated=await store.execute(a.userId,command({type:'profile.update',payload:{name:'Sam',procedure:'',side:'right',onboardingCompleted:true}}));
  assert.equal(updated.snapshot.profile.demo,false);assert.equal(updated.snapshot.profile.onboardingCompleted,true);assert.equal(updated.snapshot.profile.name,'Sam');assert.equal(updated.snapshot.profile.procedure,'');
  assert.equal((await store.getSnapshot(b.userId)).profile.name,'');
  const before=(await store.pool.query('SELECT id FROM rk_users')).rowCount;assert.equal(await store.resolveClerkUser(subject()),null);assert.equal((await store.pool.query('SELECT id FROM rk_users')).rowCount,before);
});
test('bootstrap import contract requires both token and explicit confirmation, never client-selected identity',()=>{
  assert.ok(accountBootstrapSchema.safeParse({}).success);assert.ok(accountBootstrapSchema.safeParse({legacyPreviewToken:'x'.repeat(43),confirmLegacyImport:true}).success);
  for(const body of [{legacyPreviewToken:'x'.repeat(43)},{legacyPreviewToken:'x'.repeat(43),confirmLegacyImport:false},{confirmLegacyImport:true},{subject:'user_other'},{userId:randomUUID()}])assert.equal(accountBootstrapSchema.safeParse(body).success,false);
});
test('explicit preview claim preserves records and actual profile edits, clears synthetic defaults, revokes tokens and fences old chat leases',async()=>{
  const legacy=await preview(),sub=subject();const saved=await note(legacy.userId);
  await store.execute(legacy.userId,command({type:'profile.update',payload:{name:'Taylor',side:'left',surgeryDate:'2026-10-01',onboardingCompleted:true}}));
  const plan=await store.execute(legacy.userId,command({type:'plan.create',payload:{title:'My actual routine',kind:'personal',category:'general',sourceLabel:'User selected',tasks:[{title:'Write a note',detail:'My chosen task'}]}}));
  const extraToken=randomBytes(32).toString('base64url');await store.pool.query('INSERT INTO rk_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'1 day\')',[createHash('sha256').update(extraToken).digest('hex'),legacy.userId]);
  const request={messageId:randomUUID(),content:'A private preview message'};const turn=await store.beginChatTurn(legacy.userId,request);assert.equal(turn.status,'claimed');if(turn.status!=='claimed')throw new Error('Expected lease');
  const member=await store.executeCommunity(legacy.userId,{operationId:randomUUID(),type:'member.join',payload:{alias:'Chosen alias',acceptRules:true}});
  const claimed=await store.claimPreviewForClerk(sub,legacy.token);
  assert.equal(claimed.userId,legacy.userId);assert.equal(claimed.migratedPreview,true);assert.equal(claimed.existing,false);
  assert.equal(claimed.snapshot.profile.demo,false);assert.equal(claimed.snapshot.profile.onboardingCompleted,false);assert.equal(claimed.snapshot.profile.name,'Taylor');assert.equal(claimed.snapshot.profile.procedure,'');assert.equal(claimed.snapshot.profile.side,'left');assert.equal(claimed.snapshot.profile.surgeryDate,'2026-10-01');
  assert.ok(claimed.snapshot.concerns.some(item=>item.id===saved.entityId));assert.ok(claimed.snapshot.plans.some(item=>item.id===plan.entityId));assert.equal(claimed.snapshot.plans.length,2);assert.equal(claimed.snapshot.defaultConversationId,legacy.snapshot.defaultConversationId);assert.ok(claimed.snapshot.messages.some(message=>message.id===request.messageId));
  assert.equal((await store.getCommunityFeed(claimed.userId)).member.id,member.feed.member.id);
  assert.equal(await store.resolveSession(legacy.token),null);assert.equal(await store.resolveSession(extraToken),null);
  await assert.rejects(store.execute(legacy.userId,{operationId:randomUUID(),sourceMessageId:request.messageId,type:'concern.create',payload:{title:'Stale generation',details:'Must not save',side:'left',bodyRegion:'knee'}},'chat',turn.leaseId),errorCode('CHAT_LEASE_LOST'));
  const audit=await store.pool.query<{id:string;data:unknown}>("SELECT id,data FROM rk_audit WHERE user_id=$1 AND action='auth.preview_claim'",[legacy.userId]);assert.equal(audit.rowCount,1);assert.ok(claimed.snapshot.memories.find(item=>item.key==='profile')!.sourceIds.includes(audit.rows[0]!.id));assert.ok(!JSON.stringify(audit.rows).includes(legacy.token));
  assert.equal((await store.getOrCreateClerkUser(sub)).existing,true);
  const replay=await store.claimPreviewForClerk(sub,legacy.token);assert.equal(replay.userId,legacy.userId);assert.equal(replay.existing,true);assert.equal(replay.migratedPreview,true);assert.equal(replay.snapshot.revision,claimed.snapshot.revision);
  const retries=await Promise.all(Array.from({length:4},()=>store.claimPreviewForClerk(sub,legacy.token)));assert.ok(retries.every(result=>result.existing&&result.migratedPreview&&result.userId===legacy.userId&&result.snapshot.revision===claimed.snapshot.revision));
  assert.equal((await store.pool.query("SELECT id FROM rk_audit WHERE user_id=$1 AND action='auth.preview_claim'",[legacy.userId])).rowCount,1);
  const identity=(await store.pool.query<{claimed_preview_token_hash:string}>('SELECT claimed_preview_token_hash FROM rk_clerk_identities WHERE subject=$1',[sub])).rows[0]!;assert.notEqual(identity.claimed_preview_token_hash,legacy.token);assert.equal(identity.claimed_preview_token_hash,createHash('sha256').update(legacy.token).digest('hex'));
  await assert.rejects(store.claimPreviewForClerk(sub,extraToken),errorCode('IMPORT_ALREADY_LINKED'));
  const another=await preview();await assert.rejects(store.claimPreviewForClerk(sub,another.token),errorCode('IMPORT_ALREADY_LINKED'));assert.equal(await store.resolveSession(another.token),another.userId);
});
test('a fresh claim never promotes untouched Alex or synthetic procedure to a real patient profile',async()=>{
  const legacy=await preview();const claimed=await store.claimPreviewForClerk(subject(),legacy.token);
  assert.equal(claimed.snapshot.profile.name,'');assert.equal(claimed.snapshot.profile.procedure,'');assert.equal(claimed.snapshot.profile.demo,false);
  assert.equal(claimed.snapshot.plans[0]!.id,legacy.snapshot.plans[0]!.id);
});
test('an already mapped subject cannot import another account and the rejected preview remains intact',async()=>{
  const sub=subject(),current=await store.getOrCreateClerkUser(sub),legacy=await preview();await note(legacy.userId);
  const revision=(await store.getSnapshot(legacy.userId)).revision;
  await assert.rejects(store.claimPreviewForClerk(sub,legacy.token),errorCode('IMPORT_ALREADY_LINKED'));
  assert.equal(await store.resolveClerkUser(sub),current.userId);assert.equal(await store.resolveSession(legacy.token),legacy.userId);assert.equal((await store.getSnapshot(legacy.userId)).revision,revision);assert.equal((await store.getSnapshot(current.userId)).concerns.length,0);
});
test('invalid, expired and revoked preview proofs neither provision nor claim an identity',async()=>{
  const expired=await preview();await store.pool.query('UPDATE rk_sessions SET expires_at=now()-interval \'1 second\' WHERE user_id=$1',[expired.userId]);
  const revoked=await preview();await store.revokeSession(revoked.token);
  for(const token of ['invalid',randomBytes(32).toString('base64url'),expired.token,revoked.token]){const sub=subject();await assert.rejects(store.claimPreviewForClerk(sub,token),errorCode('INVALID_PREVIEW_SESSION'));assert.equal(await store.resolveClerkUser(sub),null);}
  assert.equal((await store.getSnapshot(expired.userId)).profile.demo,true);
});
test('two signed-in identities racing to claim one preview have exactly one winner',async()=>{
  const legacy=await preview(),subjects=[subject(),subject()];
  const results=await Promise.allSettled(subjects.map(sub=>store.claimPreviewForClerk(sub,legacy.token)));assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const mapped=await Promise.all(subjects.map(sub=>store.resolveClerkUser(sub)));assert.equal(mapped.filter(id=>id===legacy.userId).length,1);
  assert.equal((await store.pool.query("SELECT id FROM rk_audit WHERE user_id=$1 AND action='auth.preview_claim'",[legacy.userId])).rowCount,1);assert.equal(await store.resolveSession(legacy.token),null);
});
test('racing normal bootstrap and explicit import cannot merge two accounts or overwrite the winning mapping',async()=>{
  const legacy=await preview(),sub=subject();const results=await Promise.allSettled([store.getOrCreateClerkUser(sub),store.claimPreviewForClerk(sub,legacy.token)]);
  const id=await store.resolveClerkUser(sub);assert.ok(id);assert.equal((await store.pool.query('SELECT subject FROM rk_clerk_identities WHERE subject=$1',[sub])).rowCount,1);
  if(id===legacy.userId){assert.equal(await store.resolveSession(legacy.token),null);assert.ok(results.every(result=>result.status==='fulfilled'));}
  else {assert.equal(await store.resolveSession(legacy.token),legacy.userId);assert.equal((await store.getSnapshot(id)).plans.length,0);assert.equal(results[1]!.status,'rejected');}
});
test('local deletion erases scoped data immediately and leaves a durable provider-deletion queue plus non-revivable tombstone',async()=>{
  const aSub=subject(),bSub=subject(),a=await store.getOrCreateClerkUser(aSub),b=await store.getOrCreateClerkUser(bSub);await note(a.userId);await note(b.userId);
  await store.beginChatTurn(a.userId,{messageId:randomUUID(),content:'Private chat data'});
  await Promise.all([store.deleteClerkAccount(aSub),store.deleteClerkAccount(aSub)]);
  for(const table of ['rk_users','rk_concerns','rk_messages','rk_chat_turns','rk_audit','rk_operations','rk_conversations'])assert.equal((await store.pool.query(`SELECT 1 FROM ${table} WHERE ${table==='rk_users'?'id':'user_id'}=$1`,[a.userId])).rowCount,0,table);
  const queue=await store.listPendingClerkAccountDeletions();assert.ok(queue.some(item=>item.subject===aSub&&Number.isFinite(Date.parse(item.requestedAt))));
  await assert.rejects(store.resolveClerkUser(aSub),errorCode('ACCOUNT_DELETED'));await assert.rejects(store.getOrCreateClerkUser(aSub),errorCode('ACCOUNT_DELETED'));
  const legacy=await preview();await assert.rejects(store.claimPreviewForClerk(aSub,legacy.token),errorCode('ACCOUNT_DELETED'));assert.equal(await store.resolveSession(legacy.token),legacy.userId);
  assert.equal(await store.resolveClerkUser(bSub),b.userId);assert.equal((await store.getSnapshot(b.userId)).concerns.length,1);
  await store.markClerkAccountDeletionComplete(aSub);await store.markClerkAccountDeletionComplete(aSub);await store.deleteClerkAccount(aSub);
  assert.ok(!(await store.listPendingClerkAccountDeletions()).some(item=>item.subject===aSub));await assert.rejects(store.getOrCreateClerkUser(aSub),errorCode('ACCOUNT_DELETED'));
});
test('deleting before provisioning still blocks old JWT reprovisioning, while active accounts cannot be marked remotely deleted',async()=>{
  const sub=subject();await store.deleteClerkAccount(sub);assert.ok((await store.listPendingClerkAccountDeletions()).some(item=>item.subject===sub));await assert.rejects(store.getOrCreateClerkUser(sub),errorCode('ACCOUNT_DELETED'));
  const active=subject();await store.getOrCreateClerkUser(active);await assert.rejects(store.markClerkAccountDeletionComplete(active),errorCode('ACCOUNT_ACTIVE'));
});
test('generic scoped deletion of a mapped account also preserves the tombstone and remote cleanup job',async()=>{
  const sub=subject(),account=await store.getOrCreateClerkUser(sub);await store.deleteAccount(account.userId);await assert.rejects(store.resolveClerkUser(sub),errorCode('ACCOUNT_DELETED'));assert.ok((await store.listPendingClerkAccountDeletions()).some(item=>item.subject===sub));
});
test('deletion erases the legacy claim proof while retaining only the blocking identity and remote cleanup state',async()=>{
  const legacy=await preview(),sub=subject();await store.claimPreviewForClerk(sub,legacy.token);await store.deleteClerkAccount(sub);
  const identity=(await store.pool.query<{user_id:string|null;claimed_preview_token_hash:string|null;status:string;provider_delete_pending:boolean}>('SELECT user_id,claimed_preview_token_hash,status,provider_delete_pending FROM rk_clerk_identities WHERE subject=$1',[sub])).rows[0]!;
  assert.equal(identity.user_id,null);assert.equal(identity.claimed_preview_token_hash,null);assert.equal(identity.status,'deleted');assert.equal(identity.provider_delete_pending,true);
});
test('the claim-recovery migration upgrades an already initialized version-six identity table without losing its user',async()=>{
  const upgradeSchema=`rk_identity_upgrade_${randomUUID().replaceAll('-','')}`,upgradeUrl=new URL(base);upgradeUrl.searchParams.set('options',`-c search_path=${upgradeSchema}`);const oldStore=createStore(upgradeUrl.toString());
  await bootstrap.query(`CREATE SCHEMA ${upgradeSchema}`);
  try{
    await oldStore.pool.query(initialMigration);await oldStore.pool.query(identityMigration);const sub=subject(),userId=randomUUID(),conversationId=randomUUID(),stamp=new Date().toISOString();
    await oldStore.pool.query('INSERT INTO rk_users(id,profile,preferences) VALUES($1,$2,$3)',[userId,JSON.stringify(demoProfile),JSON.stringify(defaultPreferences)]);
    await oldStore.pool.query('INSERT INTO rk_conversations(user_id,id,is_default,version,data) VALUES($1,$2,true,1,$3)',[userId,conversationId,JSON.stringify({id:conversationId,title:'Recovery chat',version:1,archived:false,bookmarked:false,isDefault:true,createdAt:stamp,updatedAt:stamp})]);
    await oldStore.pool.query('INSERT INTO rk_clerk_identities(subject,user_id) VALUES($1,$2)',[sub,userId]);
    await oldStore.pool.query('ALTER TABLE rk_clerk_identities DROP COLUMN claimed_preview_token_hash');
    await oldStore.migrate();assert.equal((await oldStore.getOrCreateClerkUser(sub)).userId,userId);assert.equal((await oldStore.pool.query('SELECT version FROM rk_schema_migrations WHERE version=7')).rowCount,1);
  }finally{await oldStore.close();await bootstrap.query(`DROP SCHEMA ${upgradeSchema} CASCADE`);}
});
test('current migration version does not reacquire identity-table DDL locks',async()=>{
  const client=await store.pool.connect();let timeout:ReturnType<typeof setTimeout>|undefined;let pending:Promise<void>|undefined;
  try{await client.query('BEGIN');await client.query('LOCK TABLE rk_clerk_identities IN ACCESS SHARE MODE');pending=store.migrate();await Promise.race([pending,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Current migration tried to lock identity DDL')),1000);})]);}
  finally{if(timeout)clearTimeout(timeout);await client.query('ROLLBACK');client.release();await pending;}
});
