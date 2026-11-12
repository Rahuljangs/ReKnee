import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import type { Snapshot, SessionResponse } from '@reeknee/contracts';
import { createServer } from '../src/server.ts';
import { defaultDatabaseUrl } from '../src/config.ts';

const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl);
const agent=createAgent({provider:'demo'});
const app=await createServer({store,agent,provider:'demo'});
const accounts:string[]=[];
before(async()=>{await store.migrate();await app.ready();});
after(async()=>{for(const id of accounts)await store.deleteAccount(id);await app.close();await store.close();});
async function session(){const response=await app.inject({method:'POST',url:'/v1/demo-session',payload:{}});assert.equal(response.statusCode,200);const data=response.json<SessionResponse>();const id=await store.resolveSession(data.token);assert.ok(id);accounts.push(id);return {data,headers:{authorization:`Bearer ${data.token}`},id};}

test('authentication and preview access code are enforced',async()=>{
  assert.equal((await app.inject({method:'GET',url:'/v1/snapshot'})).statusCode,401);
  const gated=await createServer({store,agent,provider:'demo',accessCode:'synthetic-preview-code-123'});
  assert.equal((await gated.inject({method:'POST',url:'/v1/demo-session',payload:{accessCode:'wrong'}})).statusCode,403);
  const accepted=await gated.inject({method:'POST',url:'/v1/demo-session',payload:{accessCode:'synthetic-preview-code-123'}});
  assert.equal(accepted.statusCode,200);const id=await store.resolveSession(accepted.json().token);if(id)accounts.push(id);
  await gated.close();
});

test('chat records a concern once, honors a UI correction, and cancels a resolved follow-up',async()=>{
  const s=await session();const messageId=randomUUID();
  const first=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload:{messageId,content:'My right knee is aching today.'}});
  assert.equal(first.statusCode,200,first.body);
  const snapshot=first.json().snapshot as Snapshot;
  assert.equal(snapshot.concerns.length,1);assert.equal(snapshot.concerns[0].side,'right');
  assert.equal(snapshot.messages.filter(m=>m.role==='assistant').length,1);
  const repeated=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload:{messageId,content:'My right knee is aching today.'}});
  assert.equal(repeated.statusCode,200);assert.equal(repeated.json().replayed,true);assert.equal(repeated.json().snapshot.concerns.length,1);
  const reused=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload:{messageId,content:'This is different content.'}});
  assert.equal(reused.statusCode,409);
  const concern=snapshot.concerns[0];
  const corrected=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'concern.update',entityId:concern.id,expectedVersion:concern.version,payload:{side:'left'}}});
  assert.equal(corrected.statusCode,200,corrected.body);
  const version=corrected.json().snapshot.concerns[0].version;
  const remembered=await app.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload:{messageId:randomUUID(),content:'What concerns do I have open?'}});
  assert.equal(remembered.statusCode,200,remembered.body);assert.match(remembered.json().message.content,/left/i);
  await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'preferences.update',payload:{followupsEnabled:true,quietStart:0,quietEnd:0}}});
  const scheduled=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'followup.schedule',payload:{concernId:concern.id,expectedVersion:version,dueAt:new Date(Date.now()+3600000).toISOString()}}});
  assert.equal(scheduled.statusCode,200,scheduled.body);
  const resolved=await app.inject({method:'POST',url:'/v1/commands',headers:s.headers,payload:{operationId:randomUUID(),type:'concern.update',entityId:concern.id,expectedVersion:version,payload:{status:'user_reports_resolved'}}});
  assert.equal(resolved.statusCode,200,resolved.body);
  assert.ok(resolved.json().snapshot.followups.every((f:{status:string})=>f.status!=='scheduled'));
});

test('another session cannot update a concern and stale edits are rejected',async()=>{
  const a=await session(), b=await session();
  const created=await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{operationId:randomUUID(),type:'concern.create',payload:{title:'Synthetic ache',details:'Fictional report',bodyRegion:'knee',side:'left'}}});
  assert.equal(created.statusCode,200,created.body);const c=created.json().snapshot.concerns[0];
  const command={operationId:randomUUID(),type:'concern.update',entityId:c.id,expectedVersion:1,payload:{status:'monitoring'}};
  assert.equal((await app.inject({method:'POST',url:'/v1/commands',headers:b.headers,payload:command})).statusCode,404);
  assert.equal((await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:command})).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/v1/commands',headers:a.headers,payload:{...command,operationId:randomUUID()}})).statusCode,409);
});

test('account deletion revokes sessions and removes its records',async()=>{
  const s=await session();
  assert.equal((await app.inject({method:'DELETE',url:'/v1/account',headers:s.headers,payload:{confirm:'DELETE'}})).statusCode,200);
  assert.equal((await app.inject({method:'GET',url:'/v1/snapshot',headers:s.headers})).statusCode,401);
  accounts.splice(accounts.indexOf(s.id),1);
});

test('provider rate limits preserve Retry-After without exposing upstream content',async()=>{
  const s=await session();
  const limited=createAgent({provider:'hive',apiKey:'synthetic-test-key',fetch:async()=>new Response('upstream-private-payload',{status:429,headers:{'Retry-After':'7'}})});
  const server=await createServer({store,agent:limited,provider:'hive'});
  const response=await server.inject({method:'POST',url:'/v1/chat',headers:s.headers,payload:{messageId:randomUUID(),content:'Explain what an ACL does.'}});
  assert.equal(response.statusCode,429);assert.equal(response.headers['retry-after'],'7');
  assert.equal(response.json().error.code,'COMPANION_RATE_LIMITED');assert.doesNotMatch(response.body,/upstream-private-payload|synthetic-test-key/);
  await server.close();
});

test('static preview serves Expo fonts under exported hidden package paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'reeknee-web-assets-'));
  const asset='assets/__node_modules/.pnpm/icons/node_modules/icons/font.ttf';
  await mkdir(join(root,'assets/__node_modules/.pnpm/icons/node_modules/icons'),{recursive:true});
  await writeFile(join(root,asset),Buffer.from([0,1,0,0,7,8,9]));
  await writeFile(join(root,'index.html'),'<html>synthetic preview</html>');
  const server=await createServer({store,agent,provider:'demo',webDist:root});
  try {
    const response=await server.inject({method:'GET',url:`/${asset}`});
    assert.equal(response.statusCode,200);assert.deepEqual(response.rawPayload,Buffer.from([0,1,0,0,7,8,9]));
    assert.match(String(response.headers['content-type']),/font/);
    assert.equal((await server.inject({method:'GET',url:'/v1/missing'})).statusCode,404);
  } finally {await server.close();await rm(root,{recursive:true,force:true});}
});
