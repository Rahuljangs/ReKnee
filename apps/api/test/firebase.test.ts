import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createFirebaseAccountAuth,type FirebaseConfig} from '../src/firebase-auth.ts';
import {createStore,DomainError} from '@reeknee/domain';
import {createAgent} from '@reeknee/agent';
import {createServer} from '../src/server.ts';
const project='reeknee-synthetic',origin='https://reeknee.example';
const config:FirebaseConfig={projectId:project,authorizedOrigins:[origin],allowedProviders:['password','google.com']};
const claims={uid:'synthetic-uid',sub:'synthetic-uid',iss:`https://securetoken.google.com/${project}`,aud:project,email:'synthetic@example.test',email_verified:true,firebase:{sign_in_provider:'password'},auth_time:Math.floor(Date.now()/1000)};
function verifier(overrides:Record<string,unknown>={},userOverrides:Record<string,unknown>={},error?:string){
 const calls:Array<unknown>=[];const auth=createFirebaseAccountAuth(config,{
  verifyIdToken:async(token:string,revoked:boolean)=>{calls.push({token,revoked});if(error)throw {code:error};return {...claims,...overrides};},
  getUser:async()=>({uid:claims.sub,email:claims.email,emailVerified:true,disabled:false,...userOverrides}),revokeRefreshTokens:async(uid:string)=>{calls.push({revoke:uid});},deleteUser:async(uid:string)=>{calls.push({delete:uid});}
 } as never);return {auth,calls};
}
const rejects=(status:number)=>(e:unknown)=>e instanceof DomainError&&e.status===status;
test('Firebase verification checks revocation, pins project claims, permits native absent origin and rejects unauthorized origins',async()=>{
 const {auth,calls}=verifier();assert.deepEqual(await auth.verify('synthetic-token',origin),{subject:claims.sub,sessionId:claims.sub});assert.deepEqual(calls[0],{token:'synthetic-token',revoked:true});assert.equal(auth.provider,'firebase');assert.ok(await auth.verify('synthetic-token'));
 for(const override of [{aud:'other-project'},{iss:'https://securetoken.google.com/other-project'},{sub:'other-user'},{uid:undefined},{firebase:{sign_in_provider:'anonymous'}},{firebase:{sign_in_provider:'custom'}},{firebase:{sign_in_provider:'password',tenant:'other-tenant'}}])await assert.rejects(verifier(override).auth.verify('token'),rejects(401));
 await assert.rejects(auth.verify('token','https://attacker.example'),rejects(401));
});
test('verified email and live user state required for data, while unverified account can delete itself',async()=>{
 for(const [claim,user] of [[{email_verified:false},{}],[{}, {emailVerified:false}],[{}, {email:'changed@example.test'}]] as const)await assert.rejects(verifier(claim,user).auth.verify('token'),rejects(403));
 await assert.rejects(verifier({}, {disabled:true}).auth.verify('token'),rejects(401));assert.ok(await verifier({email_verified:false},{emailVerified:false}).auth.verify('token',origin,{purpose:'delete'}));
});
test('revoked, disabled, expired, deleted and malformed tokens fail closed; transient Auth outage is retryable',async()=>{
 for(const code of ['auth/id-token-revoked','auth/id-token-expired','auth/user-disabled','auth/user-not-found','auth/argument-error'])await assert.rejects(verifier({}, {},code).auth.verify('token'),rejects(401));
 await assert.rejects(verifier({}, {},'auth/internal-error').auth.verify('token'),rejects(503));
 const {auth,calls}=verifier();await auth.revokeSession('synthetic-uid');await auth.deleteUser('synthetic-uid');assert.deepEqual(calls,[{revoke:'synthetic-uid'},{delete:'synthetic-uid'}]);
});

const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const schema=`rk_firebase_api_${randomUUID().replaceAll('-','')}`,url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);
const admin=createStore(base),store=createStore(url.toString());let remoteFails=false;const purposes:Array<string|undefined>=[];
const app=await createServer({store,agent:createAgent({provider:'demo'}),provider:'demo',origins:[origin],auth:{provider:'firebase',issuer:`https://securetoken.google.com/${project}`,verify:async(token,_origin,options)=>{purposes.push(options?.purpose);if(!token.startsWith('synthetic-'))throw new DomainError(401,'UNAUTHORIZED','Sign in.');return {subject:token,sessionId:token};},revokeSession:async()=>{},deleteUser:async()=>{if(remoteFails)throw new Error('No private provider payload');}}});
before(async()=>{await admin.pool.query(`CREATE SCHEMA ${schema}`);await store.migrate();await app.ready();});after(async()=>{await app.close();await store.close();await admin.pool.query(`DROP SCHEMA ${schema} CASCADE`);await admin.close();});
const headers=(sub:string)=>({authorization:`Bearer ${sub}`});
test('bootstrap timezone is validated and used only on creation; onboarding saves visible correction together with profile',async()=>{
 const sub=`synthetic-${randomUUID()}`,request=(payload:unknown)=>app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(sub),payload:payload as Record<string,unknown>});
 assert.equal((await request({timezone:'not/a-zone'})).statusCode,400);assert.equal(await store.resolveAccount('firebase',sub),null);
 const first=await request({timezone:'Asia/Calcutta'});assert.equal(first.statusCode,200,first.body);assert.equal(first.json().snapshot.preferences.timezone,'Asia/Calcutta');
 assert.equal((await request({timezone:'UTC'})).json().snapshot.preferences.timezone,'Asia/Calcutta');
 const completed=await app.inject({method:'POST',url:'/v1/commands',headers:headers(sub),payload:{operationId:randomUUID(),type:'profile.update',payload:{name:'Synthetic',onboardingCompleted:true,onboardingTimezone:'America/New_York'}}});
 assert.equal(completed.statusCode,200,completed.body);assert.equal(completed.json().snapshot.profile.onboardingCompleted,true);assert.equal(completed.json().snapshot.preferences.timezone,'America/New_York');assert.equal(completed.json().snapshot.progress.timezone,'America/New_York');
 assert.equal((await request({timezone:'Asia/Kolkata'})).json().snapshot.preferences.timezone,'America/New_York');
 const other=`synthetic-${randomUUID()}`,legacy=await store.createDemoSession();
 const invalidImport=await app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(other),payload:{legacyPreviewToken:legacy.token,confirmLegacyImport:true,timezone:'UTC'}});
 assert.equal(invalidImport.statusCode,400);assert.ok(await store.resolveSession(legacy.token));
});
test('Firebase bootstrap, own reply report, isolation, preview import and pre-bootstrap deletion use provider-scoped accounts',async()=>{
 const a=`synthetic-${randomUUID()}`,b=`synthetic-${randomUUID()}`;
 assert.equal((await app.inject({url:'/health'})).json().authentication,'firebase');
 const first=await app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(a),payload:{}});assert.equal(first.statusCode,200,first.body);assert.equal(first.json().snapshot.profile.demo,false);
 const id=(await store.resolveAccount('firebase',a))!;assert.equal(await store.resolveClerkUser(a),null);
 const replyId=randomUUID();await store.appendMessage(id,{id:replyId,role:'assistant',content:'Synthetic reply',createdAt:new Date().toISOString()});
 const report=()=>app.inject({method:'POST',url:`/v1/messages/${replyId}/report`,headers:headers(a),payload:{reason:'incorrect'}});
 assert.equal((await report()).json().existing,false);assert.equal((await report()).json().existing,true);
 const legacy=await store.createDemoSession();const imported=await app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(b),payload:{legacyPreviewToken:legacy.token,confirmLegacyImport:true}});assert.equal(imported.statusCode,200,imported.body);
 assert.equal((await app.inject({method:'POST',url:`/v1/messages/${replyId}/report`,headers:headers(b),payload:{reason:'unsafe'}})).statusCode,404);
 const uninitialized=`synthetic-${randomUUID()}`;remoteFails=true;
 try{const deletion=await app.inject({method:'DELETE',url:'/v1/account',headers:headers(uninitialized),payload:{confirm:'DELETE'}});assert.equal(deletion.statusCode,200,deletion.body);assert.equal(deletion.json().pendingProviderDeletion,true);assert.equal(purposes.at(-1),'delete');assert.ok((await store.listPendingAccountDeletions('firebase')).some(r=>r.subject===uninitialized));assert.equal((await app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(uninitialized),payload:{}})).json().error.code,'ACCOUNT_DELETED');}finally{remoteFails=false;}
 assert.equal((await app.inject({method:'POST',url:'/v1/webhooks/clerk',payload:{}})).statusCode,404);
});

test('device notification schedule requires Firebase auth and contains only the caller reminders with generic text',async()=>{
 const a=`synthetic-${randomUUID()}`,b=`synthetic-${randomUUID()}`;
 for(const sub of [a,b])await app.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(sub),payload:{}});
 const userId=(await store.resolveAccount('firebase',a))!;
 const saved=await store.execute(userId,{operationId:randomUUID(),type:'reminder.create',payload:{title:'Private habit name',detail:'Private health details',localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:'UTC',startDate:new Date().toISOString().slice(0,10),enabled:true}});
 assert.equal((await app.inject({url:'/v1/device-reminders/schedule'})).statusCode,401);
 const own=await app.inject({url:'/v1/device-reminders/schedule',headers:headers(a)});assert.equal(own.statusCode,200,own.body);assert.ok(own.json().occurrences.length>0);assert.ok(own.json().occurrences.every((entry:{reminderId:string})=>entry.reminderId===saved.entityId));assert.ok(!own.body.includes('Private'));
 const other=await app.inject({url:'/v1/device-reminders/schedule',headers:headers(b)});assert.deepEqual(other.json().occurrences,[]);
});
