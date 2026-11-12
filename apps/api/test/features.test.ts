import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStore } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import type { SessionResponse } from '@reeknee/contracts';
import { createServer } from '../src/server.ts';
import { defaultDatabaseUrl } from '../src/config.ts';

const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl);
const app=await createServer({store,agent:createAgent({provider:'demo'}),provider:'demo'});
const accounts:string[]=[];
before(async()=>{await store.migrate();await app.ready();});
after(async()=>{for(const id of accounts)await store.deleteAccount(id);await app.close();await store.close();});
async function session(){
  const reply=await app.inject({method:'POST',url:'/v1/demo-session',payload:{}});
  assert.equal(reply.statusCode,200,reply.body);const data=reply.json<SessionResponse>();
  const id=await store.resolveSession(data.token);assert.ok(id);accounts.push(id);
  return {data,headers:{authorization:`Bearer ${data.token}`}};
}

test('personal routines, recurring reminders and daily progress share canonical records',async()=>{
  const s=await session();
  const create=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'plan.create',payload:{
    title:'My chosen food routine',kind:'personal',category:'nutrition',sourceLabel:'Chosen by me',tasks:[{title:'Enjoy my usual snack',detail:'A personal habit; no healing claim.'}]
  }}});
  assert.equal(create.statusCode,200,create.body);const result=create.json(),plan=result.snapshot.plans.find((p:{id:string})=>p.id===result.entityId);
  assert.equal(plan.status,'active');assert.equal(plan.provenance,'user_defined');
  const reminder=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'reminder.create',payload:{
    title:'My usual snack',detail:'A reminder I chose',localTimes:['09:00','18:00'],weekdays:[0,1,2,3,4,5,6],timezone:'Asia/Kolkata',
    startDate:result.snapshot.progress.today,enabled:true,planId:plan.id
  }}});
  assert.equal(reminder.statusCode,200,reminder.body);assert.equal(reminder.json().snapshot.reminders.length,1);
  const checked=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'checkin.log',payload:{targetType:'plan',targetId:plan.id,localDate:result.snapshot.progress.today,completed:true,note:'Personal habit completed'}}});
  assert.equal(checked.statusCode,200,checked.body);assert.ok(checked.json().snapshot.progress.totalCompleted>=1);
});

test('new conversations retain app memory and foreign conversation IDs are rejected',async()=>{
  const a=await session(),b=await session();
  const create=await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'conversation.create',payload:{title:'A fresh start'}}});
  assert.equal(create.statusCode,200,create.body);const conversationId=create.json().entityId;
  const suggestions=await app.inject({method:'GET',url:`/v1/suggestions?conversationId=${conversationId}`,headers:a.headers});
  assert.equal(suggestions.statusCode,200,suggestions.body);assert.ok(suggestions.json().suggestions.length>=1&&suggestions.json().suggestions.length<=4);
  assert.equal((await app.inject({method:'GET',url:`/v1/suggestions?conversationId=${conversationId}`,headers:b.headers})).statusCode,404);
  const foreign=await app.inject({method:'POST',url:'/v1/chat/stream',headers:b.headers,payload:{messageId:randomUUID(),content:'Hello',conversationId}});
  assert.equal(foreign.statusCode,404,foreign.body);assert.doesNotMatch(String(foreign.headers['content-type']),/event-stream/);
  const reply=await app.inject({method:'POST',url:'/v1/chat',headers:a.headers,payload:{messageId:randomUUID(),content:'Hello',conversationId}});
  assert.equal(reply.statusCode,200,reply.body);assert.equal(reply.json().message.conversationId,conversationId);
  const saved=await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'message.bookmark',entityId:reply.json().message.id,payload:{bookmarked:true}}});
  assert.equal(saved.statusCode,200,saved.body);assert.ok(saved.json().snapshot.messages.some((m:{id:string;bookmarked?:boolean})=>m.id===reply.json().message.id&&m.bookmarked));
});

test('community sharing is explicit, uses a separate alias, and enforces ownership and reporting',async()=>{
  assert.equal((await app.inject({method:'GET',url:'/v1/community'})).statusCode,401);
  const a=await session(),b=await session();
  const mutation=(headers:typeof a.headers,command:Record<string,unknown>)=>app.inject({method:'POST',url:'/v1/community/commands',headers,payload:{operationId:randomUUID(),...command}});
  const alias='Willow '+randomUUID().slice(0,8);
  assert.equal((await mutation(a.headers,{type:'member.join',payload:{alias,acceptRules:true}})).statusCode,200);
  assert.equal((await mutation(b.headers,{type:'member.join',payload:{alias:'Birch '+randomUUID().slice(0,8),acceptRules:true}})).statusCode,200);
  await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'profile.update',payload:{name:'PRIVATE_PROFILE_MARKER'}}});
  const created=await mutation(a.headers,{type:'post.create',payload:{channelId:'general',title:'Synthetic local test post',body:'A fictional community post for a local integration test.'}});
  assert.equal(created.statusCode,200,created.body);const postId=created.json().entityId;
  const feed=await app.inject({method:'GET',url:'/v1/community?channelId=general',headers:b.headers});
  assert.equal(feed.statusCode,200,feed.body);const post=feed.json().posts.find((p:{id:string})=>p.id===postId);assert.ok(post);assert.equal(post.author.alias,alias);
  assert.doesNotMatch(feed.body,/PRIVATE_PROFILE_MARKER/);
  const foreign=await mutation(b.headers,{type:'post.delete',entityId:postId,expectedVersion:post.version,payload:{}});
  assert.ok([403,404].includes(foreign.statusCode),foreign.body);
  const reacted=await mutation(b.headers,{type:'reaction.set',entityId:postId,payload:{reaction:'support'}});assert.equal(reacted.statusCode,200,reacted.body);
  const reported=await mutation(b.headers,{type:'report.create',payload:{targetType:'post',targetId:postId,reason:'Synthetic local moderation test'}});assert.equal(reported.statusCode,200,reported.body);
  const afterReport=await app.inject({method:'GET',url:'/v1/community',headers:b.headers});assert.ok(!afterReport.json().posts.some((p:{id:string})=>p.id===postId));
});
