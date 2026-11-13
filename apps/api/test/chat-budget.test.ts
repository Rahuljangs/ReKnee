import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createStore} from '@reeknee/domain';
import {createAgent} from '@reeknee/agent';
import {createServer} from '../src/server.ts';
const base=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
test('budget failures return reset time and Retry-After before SSE/provider, while replay remains free',async()=>{
 const schema=`rk_api_budget_${randomUUID().replaceAll('-','')}`,url=new URL(base);url.searchParams.set('options',`-c search_path=${schema}`);const admin=createStore(base),store=createStore(url.toString());let calls=0;
 const agent={...createAgent({provider:'demo'}),run:async()=>{calls++;return {content:'Synthetic answer',resourceIds:[]};}};
 const app=await createServer({store,agent,provider:'hive',chatBudget:{dailyUserTurns:1,dailyGlobalTurns:1,maxAttemptsPerMessage:3}});
 try{
  await admin.pool.query(`CREATE SCHEMA ${schema}`);await store.migrate();await app.ready();
  const a=await store.createDemoSession(),b=await store.createDemoSession(),headers={authorization:`Bearer ${a.token}`},payload={messageId:randomUUID(),content:'Synthetic request'};
  assert.equal((await app.inject({method:'POST',url:'/v1/chat',headers,payload})).statusCode,200);assert.equal(calls,1);
  const denied=await app.inject({method:'POST',url:'/v1/chat',headers,payload:{...payload,messageId:randomUUID()}});assert.equal(denied.statusCode,429);assert.equal(denied.json().error.code,'AI_DAILY_LIMIT');assert.match(denied.json().error.resetAt,/T00:00:00.000Z$/);assert.ok(Number(denied.headers['retry-after'])>0);assert.equal(calls,1);
  const stream=await app.inject({method:'POST',url:'/v1/chat/stream',headers:{authorization:`Bearer ${b.token}`},payload:{...payload,messageId:randomUUID()}});assert.equal(stream.statusCode,429);assert.doesNotMatch(String(stream.headers['content-type']),/event-stream/);assert.equal(calls,1);
  const replay=await app.inject({method:'POST',url:'/v1/chat',headers,payload});assert.equal(replay.statusCode,200);assert.equal(replay.json().replayed,true);assert.equal(calls,1);
 }finally{await app.close();await store.close();await admin.pool.query(`DROP SCHEMA ${schema} CASCADE`);await admin.close();}
});
