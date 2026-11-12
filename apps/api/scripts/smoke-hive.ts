import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createStore } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import { createServer } from '../src/server.ts';
import { defaultDatabaseUrl } from '../src/config.ts';

if(!process.env.HIVE_API_KEY_FILE)throw new Error('Set HIVE_API_KEY_FILE; never put the key in command arguments.');
const apiKey=(await readFile(process.env.HIVE_API_KEY_FILE,'utf8')).trim();
const store=createStore(process.env.DATABASE_URL??defaultDatabaseUrl);
await store.migrate();
const agent=createAgent({provider:'hive',apiKey,reasoningEffort:'none',maxOutputTokens:1024,timeoutMs:30000,runTimeoutMs:85000});
const app=await createServer({store,agent,provider:'hive'});
let userId:string|null=null;
const started=Date.now();
try {
  const session=await store.createDemoSession();userId=await store.resolveSession(session.token);
  const headers={authorization:`Bearer ${session.token}`};
  const first=await app.inject({method:'POST',url:'/v1/chat',headers,payload:{messageId:randomUUID(),content:'This is a fictional software test. Please record an open concern: mild aching in my right knee today. Do not schedule a follow-up.'}});
  assert.equal(first.statusCode,200,`Hive turn HTTP ${first.statusCode}`);
  const initial=first.json();assert.equal(initial.snapshot.concerns.length,1,'Expected one persisted concern from a real model tool call.');
  const concern=initial.snapshot.concerns[0];assert.equal(concern.side,'right');
  const edited=await app.inject({method:'POST',url:'/v1/commands',headers,payload:{operationId:randomUUID(),type:'concern.update',entityId:concern.id,expectedVersion:concern.version,payload:{side:'left'}}});
  assert.equal(edited.statusCode,200);
  const second=await app.inject({method:'POST',url:'/v1/chat',headers,payload:{messageId:randomUUID(),content:'What side is my currently recorded knee concern on? Answer in one short sentence.'}});
  assert.equal(second.statusCode,200,`Hive recall HTTP ${second.statusCode}`);
  assert.match(second.json().message.content,/left/i,'Model must use the corrected current record.');
  console.log(JSON.stringify({provider:'hive',model:agent.getMetadata().model,realModelToolWrite:true,uiCorrectionRecall:true,elapsedMs:Date.now()-started,syntheticOnly:true}));
} finally {
  if(userId)await store.deleteAccount(userId);
  await app.close();await store.close();
}
