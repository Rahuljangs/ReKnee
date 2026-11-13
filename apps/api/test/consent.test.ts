import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createStore,DomainError} from '@reeknee/domain';
import {createAgent} from '@reeknee/agent';
import {AI_CONSENT_VERSION} from '@reeknee/contracts';
import {createServer} from '../src/server.ts';
const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee',schema=`rk_consent_${randomUUID().replaceAll('-','')}`,url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);
const admin=createStore(base),store=createStore(url.toString());let modelCalls=0,waitForAbort=false;let started:()=>void=()=>{};
const fake={...createAgent({provider:'demo'}),run:async(_input:unknown,_tools:unknown,options?:{signal?:AbortSignal})=>{modelCalls++;if(waitForAbort){started();await new Promise((_resolve,reject)=>{if(options?.signal?.aborted)reject(options.signal.reason);else options?.signal?.addEventListener('abort',()=>reject(options.signal!.reason),{once:true});});}return {content:'Synthetic reply',resourceIds:[],suggestions:[],sources:[]};}};
const auth={provider:'firebase' as const,issuer:'https://securetoken.google.com/reeknee-consent-test',verify:async(token:string)=>({subject:token,sessionId:token}),revokeSession:async()=>{},deleteUser:async()=>{}};
const app=await createServer({store,agent:fake,provider:'hive',auth});
before(async()=>{await admin.pool.query(`CREATE SCHEMA ${schema}`);await store.migrate();await app.ready();});after(async()=>{await app.close();await store.close();await admin.pool.query(`DROP SCHEMA ${schema} CASCADE`);await admin.close();});
async function account(){const subject=randomUUID(),headers={authorization:`Bearer ${subject}`};await app.inject({method:'POST',url:'/v1/account/bootstrap',headers,payload:{}});return {subject,headers};}
test('account chat and SSE never invoke the provider or persist a message before explicit current consent',async()=>{
 const a=await account(),initial=modelCalls;
 for(const path of ['/v1/chat','/v1/chat/stream']){const denied=await app.inject({method:'POST',url:path,headers:a.headers,payload:{messageId:randomUUID(),content:'Synthetic personal request'}});assert.equal(denied.statusCode,403);assert.equal(denied.json().error.code,'AI_CONSENT_REQUIRED');assert.doesNotMatch(String(denied.headers['content-type']),/event-stream/);}
 assert.equal(modelCalls,initial);assert.equal((await app.inject({url:'/v1/snapshot',headers:a.headers})).json().messages.length,0);
 assert.equal((await app.inject({method:'POST',url:'/v1/consents/ai',headers:a.headers,payload:{version:'old-version',accepted:true}})).statusCode,400);
 const accepted=await app.inject({method:'POST',url:'/v1/consents/ai',headers:a.headers,payload:{version:AI_CONSENT_VERSION,accepted:true}});assert.equal(accepted.json().snapshot.aiConsent.accepted,true);
 const reply=await app.inject({method:'POST',url:'/v1/chat',headers:a.headers,payload:{messageId:randomUUID(),content:'Synthetic personal request'}});assert.equal(reply.statusCode,200,reply.body);assert.equal(modelCalls,initial+1);
 await app.inject({method:'POST',url:'/v1/consents/ai',headers:a.headers,payload:{version:AI_CONSENT_VERSION,accepted:false}});
 assert.equal((await app.inject({method:'POST',url:'/v1/chat',headers:a.headers,payload:{messageId:randomUUID(),content:'Another request'}})).statusCode,403);assert.equal(modelCalls,initial+1);
 assert.equal((await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'profile.update',payload:{name:'Synthetic profile edit'}}})).statusCode,200);
});
test('withdrawal aborts an active provider request and fences its lease without blocking manual records',async()=>{
 const a=await account();await app.inject({method:'POST',url:'/v1/consents/ai',headers:a.headers,payload:{version:AI_CONSENT_VERSION,accepted:true}});
 let begin!:()=>void;const began=new Promise<void>(resolve=>{begin=resolve;});started=begin;waitForAbort=true;
 try{
  const pending=app.inject({method:'POST',url:'/v1/chat',headers:a.headers,payload:{messageId:randomUUID(),content:'Waiting synthetic request'}});await began;
  const withdrawn=await app.inject({method:'POST',url:'/v1/consents/ai',headers:a.headers,payload:{version:AI_CONSENT_VERSION,accepted:false}});assert.equal(withdrawn.statusCode,200);
  const interrupted=await pending;assert.equal(interrupted.statusCode,403);assert.equal(interrupted.json().error.code,'AI_CONSENT_REQUIRED');
  const userId=(await store.resolveAccount('firebase',a.subject))!;assert.equal((await store.pool.query("SELECT 1 FROM rk_chat_turns WHERE user_id=$1 AND status='running'",[userId])).rowCount,0);
 }finally{waitForAbort=false;}
});
