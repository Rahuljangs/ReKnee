/** Opt-in live smoke: synthetic records only, credential read into memory, never logged.
 * Run: HIVE_API_KEY_FILE=/authorized/path pnpm exec tsx packages/agent/scripts/smoke-companion.ts
 */
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAgent} from '../src/index.js';
import {memoryStore} from '../test/fixtures.js';
const path=process.env.HIVE_API_KEY_FILE;
if(!path)throw new Error('HIVE_API_KEY_FILE is required; this script makes two billed synthetic provider turns.');
const apiKey=(await readFile(path,'utf8')).trim();
const agent=createAgent({provider:'hive',apiKey,reasoningEffort:'none',timeoutMs:45000,maxOutputTokens:2600});
const store=memoryStore();store.state.serverTime=new Date().toISOString();
store.state.resources=[]; // The public search must actually retrieve its own sources.
const conversationId=store.state.defaultConversationId;
const prompts=[
  'I heard muskmellon seeds help heal ligaments. Please check research and Reddit experiences. If that is true, remind me to eat 10g at 8am and 8pm daily.',
  'I understand the ligament benefit is unverified. I choose to track this as food anyway: create my personal food plan for a 10g muskmelon seed serving, and remind me daily at 8am and 8pm. Do not claim it heals ligaments.',
];
for(const [index,prompt] of prompts.entries()){
  const input={...store.input(prompt),conversationId};let firstDeltaMs:number|undefined,deltaCount=0,visible='';const start=Date.now();
  const statuses:string[]=[];
  const result=await agent.run(input,store.tools,{onStatus:s=>{statuses.push(s.phase);if(s.phase==='writing')visible='';},onDelta:delta=>{firstDeltaMs??=Date.now()-start;deltaCount++;visible+=delta;}});
  assert.ok(firstDeltaMs!==undefined&&deltaCount>1,'Expected genuine provider deltas');
  assert.doesNotMatch(visible,/<suggestions>|reasoning_content/);
  assert.ok(result.suggestions?.length&&result.suggestions.length<=4,'Expected contextual suggestions');
  if(index===0){assert.equal(store.commands.length,0,'Conditional unsupported claim must not create reminders');assert.ok(result.sources?.length,'Expected actual cited research sources');}
  if(index===1){assert.equal(store.state.plans.length,1);assert.equal(store.state.reminders.length,1);assert.deepEqual(store.state.reminders[0]!.localTimes,['08:00','20:00']);}
  store.state.messages.push({id:input.messageId,role:'user',content:prompt,createdAt:store.state.serverTime,conversationId},{id:randomUUID(),role:'assistant',content:result.content,createdAt:store.state.serverTime,conversationId,sources:result.sources,suggestions:result.suggestions});
  console.log(JSON.stringify({turn:index+1,firstDeltaMs,totalMs:Date.now()-start,deltaCount,statuses,sourceTitles:result.sources?.map(source=>source.title),suggestions:result.suggestions,plans:store.state.plans.length,reminders:store.state.reminders.length,content:result.content}));
}
