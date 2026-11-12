import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStore } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import type { ChatResponse, SessionResponse } from '@reeknee/contracts';
import { createServer } from '../src/server.ts';
import { defaultDatabaseUrl } from '../src/config.ts';

const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl);
const accounts:string[]=[];
before(()=>store.migrate());
after(async()=>{for(const id of accounts)await store.deleteAccount(id);await store.close();});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return {promise,resolve};}

test('SSE delivers an actual text delta before completion and replays without another agent call',{timeout:12000},async()=>{
  const gate=deferred();let calls=0;
  const agent={...createAgent({provider:'demo'}),run:async(_input:Parameters<ReturnType<typeof createAgent>['run']>[0],_tools:Parameters<ReturnType<typeof createAgent>['run']>[1],options:Parameters<ReturnType<typeof createAgent>['run']>[2])=>{
    calls++;options?.onStatus?.({phase:'writing',label:'Writing your answer…'});options?.onDelta?.('Hello');
    await gate.promise;options?.onDelta?.(' from your companion.');
    return {content:'Hello from your companion.',resourceIds:[],sources:[],suggestions:['What would you like to track today?']};
  }};
  const app=await createServer({store,agent,provider:'demo'});
  await app.listen({host:'127.0.0.1',port:0});
  const address=app.server.address();assert.ok(address&&typeof address!=='string');
  const base=`http://127.0.0.1:${address.port}`;
  try {
    const session=(await (await fetch(base+'/v1/demo-session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json()) as SessionResponse;
    const id=await store.resolveSession(session.token);assert.ok(id);accounts.push(id);
    const headers={'Content-Type':'application/json',Authorization:`Bearer ${session.token}`};
    const body=JSON.stringify({messageId:randomUUID(),content:'Hello',conversationId:session.snapshot.defaultConversationId});
    const response=await fetch(base+'/v1/chat/stream',{method:'POST',headers,body});
    assert.equal(response.status,200);assert.match(response.headers.get('content-type')??'',/text\/event-stream/);
    const reader=response.body!.getReader(),decoder=new TextDecoder();let text='';
    while(!text.includes('event: delta')){const chunk=await reader.read();assert.equal(chunk.done,false);text+=decoder.decode(chunk.value,{stream:true});}
    assert.match(text,/Hello/);assert.doesNotMatch(text,/event: complete/);
    gate.resolve();
    for(;;){const chunk=await reader.read();if(chunk.done)break;text+=decoder.decode(chunk.value,{stream:true});}
    assert.match(text,/event: complete/);assert.match(text,/What would you like to track today/);
    const complete=text.split('\n\n').find(frame=>frame.startsWith('event: complete'))!;
    const result=JSON.parse(complete.split('\ndata: ')[1]) as ChatResponse;
    assert.equal(result.message.content,'Hello from your companion.');
    assert.equal(result.message.conversationId,session.snapshot.defaultConversationId);
    const replay=await (await fetch(base+'/v1/chat/stream',{method:'POST',headers,body})).text();
    assert.match(replay,/"replayed":true/);assert.doesNotMatch(replay,/event: delta/);assert.equal(calls,1);
  }finally{gate.resolve();await app.close();}
});

test('stream authentication and validation fail before opening an event stream',async()=>{
  const app=await createServer({store,agent:createAgent({provider:'demo'}),provider:'demo'});
  try{
    const response=await app.inject({method:'POST',url:'/v1/chat/stream',payload:{messageId:randomUUID(),content:'Hi'}});
    assert.equal(response.statusCode,401);assert.doesNotMatch(String(response.headers['content-type']),/event-stream/);
  }finally{await app.close();}
});

test('disconnect while claiming a turn releases the lease without starting paid work',{timeout:12000},async()=>{
  const claiming=deferred(),gate=deferred();let delayClaim=true,calls=0;
  const delayedStore={...store,beginChatTurn:async(...args:Parameters<typeof store.beginChatTurn>)=>{
    if(delayClaim){claiming.resolve();await gate.promise;}
    return store.beginChatTurn(...args);
  }};
  const agent={...createAgent({provider:'demo'}),run:async()=>{calls++;return {content:'A new request works.',resourceIds:[],sources:[],suggestions:[]};}};
  const app=await createServer({store:delayedStore,agent,provider:'demo'});
  await app.listen({host:'127.0.0.1',port:0});
  const address=app.server.address();assert.ok(address&&typeof address!=='string');
  const base=`http://127.0.0.1:${address.port}`;
  try {
    const session=(await(await fetch(base+'/v1/demo-session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json()) as SessionResponse;
    const userId=await store.resolveSession(session.token);assert.ok(userId);accounts.push(userId);
    const headers={'Content-Type':'application/json',Authorization:`Bearer ${session.token}`},messageId=randomUUID();
    const abort=new AbortController();
    const pending=fetch(base+'/v1/chat/stream',{method:'POST',headers,signal:abort.signal,body:JSON.stringify({messageId,content:'First request'})}).catch(()=>null);
    await claiming.promise;abort.abort();await pending;
    // Let the response close event arrive while the claim is still waiting.
    await new Promise(resolve=>setTimeout(resolve,20));gate.resolve();
    let status:string|undefined;
    for(let i=0;i<50;i++){
      status=(await store.pool.query<{status:string}>('SELECT status FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,messageId])).rows[0]?.status;
      if(status==='failed')break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(status,'failed');assert.equal(calls,0);
    delayClaim=false;
    const response=await fetch(base+'/v1/chat/stream',{method:'POST',headers,body:JSON.stringify({messageId:randomUUID(),content:'Next request'})});
    assert.equal(response.status,200);assert.match(await response.text(),/event: complete/);assert.equal(calls,1);
  }finally{gate.resolve();await app.close();}
});
