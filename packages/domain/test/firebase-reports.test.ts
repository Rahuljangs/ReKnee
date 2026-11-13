import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {createStore,DomainError} from '../src/index.ts';
import {AI_CONSENT_VERSION,type Message} from '@reeknee/contracts';
const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const schema=`rk_firebase_${randomUUID().replaceAll('-','')}`,url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);
const admin=new Pool({connectionString:base}),store=createStore(url.toString());
before(async()=>{await admin.query(`CREATE SCHEMA ${schema}`);await store.migrate();});
after(async()=>{await store.close();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
const error=(code:string)=>(e:unknown)=>e instanceof DomainError&&e.code===code;
const account=()=>store.getOrCreateAccount('firebase',randomUUID());
async function message(userId:string,role:'user'|'assistant'='assistant'){const item:Message={id:randomUUID(),role,content:'Synthetic private reply',createdAt:new Date().toISOString()};await store.appendMessage(userId,item);return item;}

test('providers isolate identical subjects; Firebase provisioning remains concurrent-idempotent',async()=>{
 const subject=randomUUID(),clerk=await store.getOrCreateClerkUser(subject),results=await Promise.all(Array.from({length:6},()=>store.getOrCreateAccount('firebase',subject)));
 assert.equal(new Set(results.map(r=>r.userId)).size,1);assert.notEqual(clerk.userId,results[0]!.userId);assert.equal(results.filter(r=>!r.existing).length,1);assert.equal(results[0]!.snapshot.profile.demo,false);assert.equal(results[0]!.snapshot.plans.length,0);
 await store.deleteProviderAccount('firebase',subject);assert.equal(await store.resolveClerkUser(subject),clerk.userId);await assert.rejects(store.resolveAccount('firebase',subject),error('ACCOUNT_DELETED'));
 assert.ok((await store.listPendingAccountDeletions('firebase')).some(r=>r.subject===subject));assert.ok(!(await store.listPendingClerkAccountDeletions()).some(r=>r.subject===subject));await store.markAccountDeletionComplete('firebase',subject);assert.ok(!(await store.listPendingAccountDeletions('firebase')).some(r=>r.subject===subject));
});
test('Firebase preview import keeps one capability claim across providers and same-proof retries',async()=>{
 const preview=await store.createDemoSession(),subject=randomUUID();const results=await Promise.allSettled([store.claimPreviewAccount('firebase',subject,preview.token),store.claimPreviewForClerk(subject,preview.token)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const provider=results[0]!.status==='fulfilled'?'firebase':'clerk';const claimed=await store.claimPreviewAccount(provider,subject,preview.token);assert.equal(claimed.existing,true);assert.equal(claimed.migratedPreview,true);assert.equal(await store.resolveSession(preview.token),null);
});
test('reply reports are scoped to owned assistant messages, concurrent-idempotent, private and reviewed explicitly',async()=>{
 const a=await account(),b=await account(),reply=await message(a.userId),userMessage=await message(a.userId,'user');
 await assert.rejects(store.reportAssistantMessage(b.userId,reply.id,{reason:'unsafe'}),error('NOT_FOUND'));await assert.rejects(store.reportAssistantMessage(a.userId,userMessage.id,{reason:'unsafe'}),error('NOT_FOUND'));
 const reports=await Promise.all(Array.from({length:6},()=>store.reportAssistantMessage(a.userId,reply.id,{reason:'incorrect',details:'Private explanation'})));assert.equal(new Set(reports.map(r=>r.id)).size,1);assert.equal(reports.filter(r=>!r.existing).length,1);
 const list=await store.listAssistantReports();const entry=list.find(r=>r.id===reports[0]!.id)!;assert.equal(entry.reason,'incorrect');assert.ok(!JSON.stringify(entry).includes('Private'));assert.ok(!('userId'in entry));assert.ok(!JSON.stringify(await store.getSnapshot(a.userId)).includes('Private explanation'));
 const inspect=await store.getAssistantReportForReview(entry.id);assert.equal(inspect.details,'Private explanation');assert.equal(inspect.message.id,reply.id);await store.reviewAssistantReport(entry.id,'acknowledged','Reviewed synthetic example');assert.equal((await store.getAssistantReportForReview(entry.id)).status,'reviewed');assert.ok(!(await store.listAssistantReports()).some(r=>r.id===entry.id));
 await store.deleteAccount(a.userId);await assert.rejects(store.getAssistantReportForReview(entry.id),error('NOT_FOUND'));assert.ok(await store.getSnapshot(b.userId));
});
test('report limit is account-scoped and duplicates do not consume the daily allowance',async()=>{
 const a=await account(),replies=await Promise.all(Array.from({length:11},()=>message(a.userId)));
 for(const reply of replies.slice(0,10))await store.reportAssistantMessage(a.userId,reply.id,{reason:'other'});
 assert.equal((await store.reportAssistantMessage(a.userId,replies[0]!.id,{reason:'privacy'})).existing,true);await assert.rejects(store.reportAssistantMessage(a.userId,replies[10]!.id,{reason:'other'}),error('REPORT_LIMIT'));
});

test('database binds each provider to one verified issuer and rejects cross-project reuse',async()=>{
 const issuer='https://securetoken.google.com/reeknee-original';await Promise.all([store.bindIdentityIssuer('firebase',issuer),store.bindIdentityIssuer('firebase',issuer)]);
 await assert.rejects(store.bindIdentityIssuer('firebase','https://securetoken.google.com/reeknee-other'),error('IDENTITY_PROJECT_MISMATCH'));
 await store.bindIdentityIssuer('clerk','https://clerk.example.test');await store.bindIdentityIssuer('firebase',issuer);
 await assert.rejects(store.bindIdentityIssuer('firebase','http://unsafe.example'),error('INVALID_ISSUER'));
});

test('AI consent is explicit, auditable, idempotent, and withdrawal fences generation while preserving journaling',async()=>{
 const a=await account(),messageId=randomUUID();assert.equal(a.snapshot.aiConsent,null);
 await assert.rejects(store.requireAiConsent(a.userId),error('AI_CONSENT_REQUIRED'));
 await assert.rejects(store.beginChatTurn(a.userId,{messageId,content:'Synthetic request'},true),error('AI_CONSENT_REQUIRED'));assert.equal((await store.getSnapshot(a.userId)).messages.length,0);
 const accepted=await store.setAiConsent(a.userId,{version:AI_CONSENT_VERSION,accepted:true});assert.equal(accepted.aiConsent?.accepted,true);await store.requireAiConsent(a.userId);
 assert.equal((await store.setAiConsent(a.userId,{version:AI_CONSENT_VERSION,accepted:true})).revision,accepted.revision);
 const turn=await store.beginChatTurn(a.userId,{messageId,content:'Synthetic request'},true);assert.equal(turn.status,'claimed');if(turn.status!=='claimed')throw new Error('Expected claimed turn');
 await store.setAiConsent(a.userId,{version:AI_CONSENT_VERSION,accepted:false});await assert.rejects(store.requireAiConsent(a.userId),error('AI_CONSENT_REQUIRED'));
 await assert.rejects(store.execute(a.userId,{operationId:randomUUID(),sourceMessageId:messageId,type:'concern.create',payload:{title:'Synthetic stale action',details:'Software test',side:'left',bodyRegion:'knee'}},'chat',turn.leaseId),error('CHAT_LEASE_LOST'));
 const journal=await store.execute(a.userId,{operationId:randomUUID(),type:'concern.create',payload:{title:'Manual journal entry',details:'Synthetic note',side:'left',bodyRegion:'knee'}});assert.equal(journal.snapshot.concerns.length,1);
 assert.equal((await store.pool.query("SELECT 1 FROM rk_audit WHERE user_id=$1 AND action='consent.ai'",[a.userId])).rowCount,2);
 await store.pool.query("UPDATE rk_users SET ai_consent=ai_consent||'{\"accepted\":true,\"version\":\"outdated\"}'::jsonb WHERE id=$1",[a.userId]);await assert.rejects(store.requireAiConsent(a.userId),error('AI_CONSENT_REQUIRED'));
});
test('a preview consent choice is never silently imported into a real account',async()=>{
 const preview=await store.createDemoSession(),userId=(await store.resolveSession(preview.token))!;await store.setAiConsent(userId,{version:AI_CONSENT_VERSION,accepted:true});
 const claimed=await store.claimPreviewAccount('firebase',randomUUID(),preview.token);assert.equal(claimed.snapshot.aiConsent,null);await assert.rejects(store.requireAiConsent(claimed.userId),error('AI_CONSENT_REQUIRED'));
});
