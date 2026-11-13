import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createStore, DomainError } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import { createAccountAuth, type AccountAuth } from '../src/auth.ts';
import { createServer } from '../src/server.ts';
import { defaultDatabaseUrl } from '../src/config.ts';

const issuer='https://clerk.reeknee.example',origin='https://reeknee.example';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const now=()=>Math.floor(Date.now()/1000);
function token(overrides:Record<string,unknown>={}){
  const header=Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT',kid:'synthetic-test',cat:'cl_B7d4PD111AAA'})).toString('base64url');
  const body=Buffer.from(JSON.stringify({sub:'user_synthetic',sid:'sess_synthetic',iss:issuer,azp:origin,iat:now(),nbf:now()-5,exp:now()+60,...overrides})).toString('base64url');
  return `${header}.${body}.${sign('RSA-SHA256',Buffer.from(`${header}.${body}`),privateKey).toString('base64url')}`;
}
function verifier(status='active',userId='user_synthetic',outage=false){
  return createAccountAuth({secretKey:'sk_live_synthetic',publishableKey:`pk_live_${Buffer.from('clerk.reeknee.example$').toString('base64')}`,issuer,authorizedParties:[origin],jwtKey:publicKey.export({type:'spki',format:'pem'}).toString()}, {
    sessions:{getSession:async()=>{if(outage)throw {status:503};return {status,userId,expireAt:Date.now()+60000};},revokeSession:async()=>{}},users:{deleteUser:async()=>{}}
  } as never);
}
test('real signed session JWT verifies with pinned issuer, origin and live session',async()=>{
  assert.deepEqual(await verifier().verify(token(),origin),{subject:'user_synthetic',sessionId:'sess_synthetic'});
  assert.equal((await verifier().verify(token({azp:undefined}))).subject,'user_synthetic');
});
test('expired, future, wrong-issuer, wrong-party, pending, impersonated and machine JWTs fail closed',async()=>{
  for(const overrides of [{exp:now()-60},{nbf:now()+60},{iss:'https://other.example'},{azp:'https://attacker.example'},{sts:'pending'},{act:{sub:'user_other'}},{sid:undefined},{sub:7}]){
    await assert.rejects(verifier().verify(token(overrides)),(e:unknown)=>e instanceof DomainError&&e.status===401);
  }
  await assert.rejects(verifier().verify(token(),'https://attacker.example'),(e:unknown)=>e instanceof DomainError&&e.status===401);
  await assert.rejects(verifier().verify('unsigned.payload'),(e:unknown)=>e instanceof DomainError&&e.status===401);
});
test('revoked sessions and subject mismatch fail immediately; provider outage is retryable',async()=>{
  await assert.rejects(verifier('revoked').verify(token()),(e:unknown)=>e instanceof DomainError&&e.status===401);
  await assert.rejects(verifier('active','user_other').verify(token()),(e:unknown)=>e instanceof DomainError&&e.status===401);
  await assert.rejects(verifier('active','user_synthetic',true).verify(token()),(e:unknown)=>e instanceof DomainError&&e.status===503);
});

const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl);
const subjects:string[]=[];
const revoked=new Set<string>();
let remoteDeleteFails=false;
const auth:AccountAuth={
  issuer,
  verify:async value=>{if(!value.startsWith('user_test')||revoked.has(value))throw new DomainError(401,'UNAUTHORIZED','Sign in again.');return {subject:value,sessionId:value};},
  revokeSession:async sid=>{revoked.add(sid);},
  deleteUser:async()=>{if(remoteDeleteFails)throw new Error('Provider unavailable');}
};
const webhookKey=randomBytes(32),webhookSecret=`whsec_${webhookKey.toString('base64')}`;
const app=await createServer({store,agent:createAgent({provider:'demo'}),provider:'demo',auth,origins:[origin],clerkWebhook:{signingSecret:webhookSecret,instanceId:'ins_synthetic'}});
before(async()=>{await store.migrate();await app.ready();});
after(async()=>{for(const subject of subjects){await store.deleteClerkAccount(subject);await store.markClerkAccountDeletionComplete(subject);}await app.close();await store.close();});
function account(){const subject=`user_test${randomUUID().replaceAll('-','')}`;subjects.push(subject);return {subject,headers:{authorization:`Bearer ${subject}`,'x-forwarded-for':`198.51.100.${subjects.length}`}};}
const bootstrap=(a:ReturnType<typeof account>,payload:unknown={})=>app.inject({method:'POST',url:'/v1/account/bootstrap',headers:a.headers,payload:payload as Record<string,unknown>});
test('production mode blocks preview tokens and requires authenticated bootstrap',async()=>{
  assert.equal((await app.inject({method:'POST',url:'/v1/demo-session',payload:{}})).statusCode,404);
  assert.equal((await app.inject({method:'POST',url:'/v1/account/bootstrap',payload:{}})).statusCode,401);
  const a=account();assert.equal((await app.inject({method:'GET',url:'/v1/snapshot',headers:a.headers})).statusCode,409);
  const first=await bootstrap(a);assert.equal(first.statusCode,200,first.body);assert.equal(first.json().existing,false);
  assert.equal(first.json().snapshot.profile.demo,false);assert.equal(first.json().snapshot.profile.name,'');assert.equal(first.json().snapshot.plans.length,0);
  const repeated=await bootstrap(a);assert.equal(repeated.json().existing,true);
  assert.equal(repeated.json().snapshot.defaultConversationId,first.json().snapshot.defaultConversationId);
});
test('CORS permits account deletion and migration headers only from configured app origins',async()=>{
  const response=await app.inject({method:'OPTIONS',url:'/v1/account',headers:{origin,'access-control-request-method':'DELETE','access-control-request-headers':'authorization,content-type,x-reeknee-preview-token'}});
  assert.equal(response.statusCode,204);assert.equal(response.headers['access-control-allow-origin'],origin);
  assert.match(String(response.headers['access-control-allow-methods']),/DELETE/);assert.match(String(response.headers['access-control-allow-headers']),/x-reeknee-preview-token/);
  const blocked=await app.inject({method:'OPTIONS',url:'/v1/account',headers:{origin:'https://attacker.example','access-control-request-method':'DELETE'}});
  assert.equal(blocked.headers['access-control-allow-origin'],undefined);
});
test('authenticated accounts cannot read or mutate another account records',async()=>{
  const a=account(),b=account();await bootstrap(a);await bootstrap(b);
  const saved=await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'concern.create',payload:{title:'Synthetic knee note',details:'Test-only',bodyRegion:'knee',side:'left'}}});
  assert.equal(saved.statusCode,200,saved.body);const concern=saved.json().snapshot.concerns[0];
  const other=await app.inject({method:'GET',url:'/v1/snapshot',headers:b.headers});assert.equal(other.json().concerns.length,0);
  assert.equal((await app.inject({method:'POST',url:'/v1/commands',headers:b.headers,payload:{operationId:randomUUID(),type:'concern.update',entityId:concern.id,expectedVersion:1,payload:{status:'monitoring'}}})).statusCode,404);
});
test('preview import requires both possession and explicit consent; old token is revoked',async()=>{
  const a=account(),b=account(),preview=await store.createDemoSession();
  assert.equal((await bootstrap(a,{legacyPreviewToken:preview.token})).statusCode,400);
  assert.equal((await bootstrap(a,{legacyPreviewToken:'x'.repeat(40),confirmLegacyImport:true})).statusCode,401);
  const imported=await bootstrap(a,{legacyPreviewToken:preview.token,confirmLegacyImport:true});assert.equal(imported.statusCode,200,imported.body);assert.equal(imported.json().migratedPreview,true);
  assert.equal(await store.resolveSession(preview.token),null);
  assert.equal((await bootstrap(a,{legacyPreviewToken:preview.token,confirmLegacyImport:true})).json().migratedPreview,true);
  assert.equal((await bootstrap(b,{legacyPreviewToken:preview.token,confirmLegacyImport:true})).statusCode,401);
});
test('logout rejects the previously valid session',async()=>{
  const a=account();await bootstrap(a);
  assert.equal((await app.inject({method:'POST',url:'/v1/logout',headers:a.headers})).statusCode,200);
  assert.equal((await app.inject({method:'GET',url:'/v1/snapshot',headers:a.headers})).statusCode,401);
});
test('legacy review bridge requires both accounts and permits sync/export before an explicit import',async()=>{
  const a=account(),preview=await store.createDemoSession();
  const legacyHeaders={...a.headers,'x-reeknee-preview-token':preview.token};
  assert.equal((await app.inject({method:'GET',url:'/v1/legacy/snapshot',headers:a.headers})).statusCode,401);
  assert.equal((await app.inject({method:'GET',url:'/v1/legacy/snapshot',headers:{'x-reeknee-preview-token':preview.token}})).statusCode,401);
  assert.equal((await app.inject({method:'GET',url:'/v1/snapshot',headers:{authorization:`Bearer ${preview.token}`}})).statusCode,401);
  assert.equal((await app.inject({method:'GET',url:'/v1/legacy/snapshot',headers:legacyHeaders})).statusCode,200);
  const synced=await app.inject({method:'POST',url:'/v1/legacy/commands',headers:legacyHeaders,payload:{operationId:randomUUID(),type:'profile.update',payload:{name:'Synthetic offline edit'}}});
  assert.equal(synced.statusCode,200,synced.body);
  const exported=await app.inject({method:'GET',url:'/v1/legacy/export',headers:legacyHeaders});assert.equal(exported.json().profile.name,'Synthetic offline edit');
  assert.equal((await app.inject({method:'POST',url:'/v1/legacy/chat',headers:legacyHeaders,payload:{}})).statusCode,404);
  const imported=await bootstrap(a,{legacyPreviewToken:preview.token,confirmLegacyImport:true});assert.equal(imported.json().snapshot.profile.name,'Synthetic offline edit');
  assert.equal((await app.inject({method:'GET',url:'/v1/legacy/snapshot',headers:legacyHeaders})).statusCode,401);
});
test('deletion erases local records and queues provider retry without allowing resurrection',async()=>{
  const a=account();await bootstrap(a);remoteDeleteFails=true;
  try {
    const removed=await app.inject({method:'DELETE',url:'/v1/account',headers:a.headers,payload:{confirm:'DELETE'}});
    assert.equal(removed.statusCode,200,removed.body);assert.equal(removed.json().pendingClerkDeletion,true);
    assert.ok((await store.listPendingClerkAccountDeletions()).some(p=>p.subject===a.subject));
    assert.equal((await bootstrap(a)).json().error.code,'ACCOUNT_DELETED');
    assert.equal((await app.inject({method:'GET',url:'/v1/snapshot',headers:a.headers})).json().error.code,'ACCOUNT_DELETED');
  } finally {remoteDeleteFails=false;}
});
function webhook(payload:string,overrides:Record<string,string>={}){
  const id=`msg_${randomUUID()}`,timestamp=String(now());
  const signature=createHmac('sha256',webhookKey).update(`${id}.${timestamp}.${payload}`).digest('base64');
  return app.inject({method:'POST',url:'/v1/webhooks/clerk',payload,headers:{'content-type':'application/json','svix-id':id,'svix-timestamp':timestamp,'svix-signature':`v1,${signature}`,...overrides}});
}
test('signed raw webhook deletes idempotently; forged/wrong-instance/replayed-stale events fail',async()=>{
  const a=account();await bootstrap(a);
  const body=JSON.stringify({type:'user.deleted',object:'event',instance_id:'ins_synthetic',data:{id:a.subject,deleted:true}},null,2);
  assert.equal((await webhook(body,{'svix-signature':'v1,invalid'})).statusCode,400);
  assert.equal((await webhook(body,{'svix-timestamp':'1'})).statusCode,400);
  assert.equal((await webhook(body.replace('ins_synthetic','ins_other'))).statusCode,400);
  assert.equal((await webhook(body)).statusCode,200);
  assert.equal((await webhook(body)).statusCode,200);
  assert.equal((await bootstrap(a)).json().error.code,'ACCOUNT_DELETED');
  const late=JSON.stringify({type:'user.updated',object:'event',instance_id:'ins_synthetic',data:{id:a.subject}});
  assert.equal((await webhook(late)).statusCode,200);assert.equal((await bootstrap(a)).json().error.code,'ACCOUNT_DELETED');
});
