import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createStore} from '@reeknee/domain';
import {createAgent} from '@reeknee/agent';
import type {ChatResponse,CommandDraft} from '@reeknee/contracts';
import {createServer} from '../src/server.ts';
import {defaultDatabaseUrl} from '../src/config.ts';

const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl),accounts:string[]=[];
before(()=>store.migrate());
after(async()=>{for(const id of accounts)await store.deleteAccount(id);await store.close();});
const apple:CommandDraft={type:'plan.create',payload:{title:'Morning apple',kind:'personal',category:'nutrition',sourceLabel:'My choice',tasks:[{title:'Eat an apple',detail:'Every morning at 9 am'}]}};
async function session(){const s=await store.createDemoSession(),id=await store.resolveSession(s.token);assert.ok(id);accounts.push(id);return {...s,userId:id,headers:{authorization:`Bearer ${s.token}`}};}
type Agent=ReturnType<typeof createAgent>;

test('a committed action survives an interrupted final stream, has a real receipt, and replays without mutation',async()=>{
  const s=await session();let calls=0;
  const agent:Agent={...createAgent({provider:'demo'}),run:async(_input,tools,callbacks)=>{
    calls++;await tools.execute(apple);callbacks?.onStatus?.({phase:'writing',label:'Writing…'});callbacks?.onDelta?.('Your apple task is saved.');
    throw new Error('Injected final-generation failure');
  }};
  const app=await createServer({store,agent,provider:'demo'});
  try{
    const payload={messageId:randomUUID(),content:'Create a task to eat an apple every morning at 9 am',conversationId:s.snapshot.defaultConversationId};
    const result=await app.inject({method:'POST',url:'/v1/chat/stream',headers:s.headers,payload});
    const frames=result.body.trim().split('\n\n').filter(f=>f.startsWith('event:')).map(f=>({event:f.split('\n')[0].slice(7),data:JSON.parse(f.split('\ndata: ')[1])}));
    const response=frames.find(f=>f.event==='complete')?.data as ChatResponse;
    assert.ok(response);assert.match(response.message.content,/^Your apple task is saved\./);
    assert.match(response.message.content,/reply was interrupted/);
    assert.equal(frames.filter(f=>f.event==='delta').map(f=>f.data.text).join(''),response.message.content);
    const receipt=response.message.actions?.[0];assert.equal(receipt?.type,'plan');
    assert.equal(response.snapshot.plans.find(p=>p.id===receipt?.id)?.title,'Morning apple');
    assert.ok(response.snapshot.messages.some(m=>m.id===response.message.id));
    const replay=(await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload})).json<ChatResponse>();
    assert.equal(replay.replayed,true);assert.deepEqual(replay.message.actions,response.message.actions);assert.equal(calls,1);
    assert.equal(replay.snapshot.plans.filter(p=>p.kind==='personal').length,1);
  }finally{await app.close();}
});

test('a crash after commit is recovered from the same-message journal without replanning or duplicate writes',async()=>{
  const s=await session(),other=await session(),messageId=randomUUID();
  const payload={messageId,content:'Create my apple task and a reminder',conversationId:s.snapshot.defaultConversationId};
  const turn=await store.beginChatTurn(s.userId,payload);assert.equal(turn.status,'claimed');if(turn.status!=='claimed')return;
  await store.execute(s.userId,{...apple,operationId:randomUUID(),sourceMessageId:messageId},'chat',turn.leaseId);
  await store.failChatTurn(s.userId,messageId,turn.leaseId);
  assert.deepEqual(await store.getCommittedChatActions(other.userId,messageId),{actions:[],changes:[]});
  let calls=0;const agent:Agent={...createAgent({provider:'demo'}),run:async()=>{calls++;throw new Error('Must not rerun');}};
  const app=await createServer({store,agent,provider:'demo'});
  try{
    const result=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload});assert.equal(result.statusCode,200);
    const response=result.json<ChatResponse>();assert.match(response.message.content,/earlier attempt saved/);
    assert.match(response.message.content,/not confirmed any other requested changes/);assert.equal(response.message.actions?.length,1);
    assert.equal(response.snapshot.plans.filter(p=>p.kind==='personal').length,1);assert.equal(response.snapshot.reminders.length,0);assert.equal(calls,0);
  }finally{await app.close();}
});

test('a successful save and atomic completion need no fallible post-commit snapshot refresh',async()=>{
  const s=await session();let reads=0;
  const wrapped={...store,getSnapshot:async()=>{reads++;throw new Error('Injected snapshot endpoint outage');}};
  const agent:Agent={...createAgent({provider:'demo'}),run:async(_input,tools)=>{await tools.execute(apple);return {content:'Saved your apple task.',resourceIds:[]};}};
  const app=await createServer({store:wrapped,agent,provider:'demo'});
  try{
    const payload={messageId:randomUUID(),content:'Create my apple task'};
    const result=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload});
    assert.equal(result.statusCode,200);const response=result.json<ChatResponse>();assert.equal(response.message.actions?.[0]?.title,'Morning apple');
    assert.equal(response.snapshot.messages.at(-1)?.content,'Saved your apple task.');assert.equal(reads,0);
    const replay=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload});assert.equal(replay.statusCode,200);assert.equal(replay.json<ChatResponse>().replayed,true);assert.equal(reads,0);
  }finally{await app.close();}
});
