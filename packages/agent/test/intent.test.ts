import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {resolveIntent} from '../src/intent.js';
import {executeTool} from '../src/tools.js';
import {memoryStore} from './fixtures.js';
import type {ToolCall} from '../src/provider.js';
const tool=(name:string,args:unknown):ToolCall=>({id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}});
function history(store:ReturnType<typeof memoryStore>,role:'user'|'assistant',content:string,conversationId=store.state.defaultConversationId){store.state.messages.push({id:randomUUID(),role,content,createdAt:store.state.serverTime,conversationId});}
const resolve=(store:ReturnType<typeof memoryStore>,text:string,conversationId=store.state.defaultConversationId)=>resolveIntent({...store.input(text),conversationId},store.state);
test('natural timer, task, both and short confirmations resolve only the bounded same-chat user request',()=>{
  const store=memoryStore();
  const original='can u add a timer to eat apple evry morning at 9 am';
  assert.equal(resolve(store,original).allowCreateReminder,true);assert.equal(resolve(store,original).allowCreatePlan,false);
  history(store,'user',original);history(store,'assistant','Do you want a task, a reminder, or both?');
  assert.equal(resolve(store,'task').allowCreatePlan,true);assert.equal(resolve(store,'task').allowCreateReminder,false);
  assert.equal(resolve(store,'both').allowCreatePlan,true);assert.equal(resolve(store,'both').allowCreateReminder,true);
  assert.equal(resolve(store,'yes').ambiguous,true);
  history(store,'user','can u create a task');history(store,'assistant','Create the apple task?');
  for(const text of ['task','yes','can u create a task']){const intent=resolve(store,text);assert.equal(intent.allowCreatePlan,true,text);assert.match(intent.trustedUserText,/eat apple/);assert.deepEqual(intent.clockTimes,['09:00']);}
  assert.equal(resolve(store,'task',randomUUID()).allowCreatePlan,false);
  assert.equal(resolve(store,'no leave it').noChanges,true);
});
test('multiple short times and nudge paraphrases preserve the requested activity',()=>{
  const store=memoryStore();
  assert.equal(resolve(store,'Put a banana break on my daily checklist and nudge me at 4 PM. A normal personal choice.').allowCreateReminder,true);
  history(store,'user','Add a reminder to drink a glass of water twice a day.');history(store,'assistant','Which two clock times?');
  const intent=resolve(store,'8 AM and 8 PM.');assert.equal(intent.allowCreateReminder,true);assert.deepEqual(intent.clockTimes,['08:00','20:00']);assert.match(intent.trustedUserText,/water/);
});
test('negation, quotes, assistant inventions and unresolved conditional benefits do not authorize writes',()=>{
  for(const text of ['Do not create a reminder',"please don't create a task","I don't want a reminder",'can you not add a reminder','"Create a task to eat an apple at 9am"','The article says create a reminder at 9am. Explain that.','> Create a reminder at 9am']){assert.equal(resolve(memoryStore(),text).allowCreateReminder,false);assert.equal(resolve(memoryStore(),text).allowCreatePlan,false);}
  const choice=memoryStore();history(choice,'user','Create a task to eat an apple at 9am and add a reminder.');history(choice,'assistant','Task, reminder, or both?');
  assert.equal(resolve(choice,"don't create a task, just reminder").allowCreatePlan,false);assert.equal(resolve(choice,"don't create a task, just reminder").allowCreateReminder,true);
  const store=memoryStore();history(store,'user','If seeds help heal my ligament, remind me to take 10g at 8am.');history(store,'assistant','This is proven. Shall I create the reminder?');
  assert.equal(resolve(store,'yes').conditional,true);assert.equal(resolve(store,'yes').allowCreateReminder,false);
  const noAnchor=memoryStore();history(noAnchor,'assistant','Should I create a task to take 20g at 9am?');assert.equal(resolve(noAnchor,'yes').allowCreatePlan,false);
});
test('same-chat committed targets permit contextual time correction and cancellation without guessing another target',async()=>{
  const store=memoryStore();const reminder={title:'Apple',detail:'Eat an apple',localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:'Asia/Kolkata',startDate:'2026-11-12',enabled:true};
  await executeTool(tool('create_reminder',reminder),store.tools,'Remind me to eat an apple every morning at 9am');
  history(store,'user','Remind me to eat an apple every morning at 9am');history(store,'assistant','Saved.');
  const saved=store.state.reminders[0]!;store.state.messages.at(-1)!.actions=[{type:'reminder',id:saved.id,title:saved.title,operation:'created',version:1}];
  const intent=resolve(store,'make it 10 instead');assert.equal(intent.allowUpdateReminder,true);assert.deepEqual(intent.clockTimes,['10:00']);
  const result=await executeTool(tool('update_reminder',{...reminder,reminderId:saved.id,expectedVersion:1,localTimes:['10:00']}),store.tools,'make it 10 instead',undefined,{intent});assert.equal(result.reply.ok,true);
  assert.equal(resolve(store,'cancel it').allowCancelReminder,true);assert.equal(resolve(store,'no leave it').allowCancelReminder,false);
});
test('a repeated habit creation reuses an authoritative existing item rather than making a second copy',async()=>{
  const store=memoryStore();
  const first=await executeTool(tool('create_personal_plan',{title:'Daily apple',category:'nutrition',tasks:[{title:'Eat an apple',detail:'Eat an apple every morning at 9 AM.'}]}),store.tools,'Create a task to eat an apple every morning at 9 AM.');assert.equal(first.reply.ok,true);
  const second=await executeTool(tool('create_personal_plan',{title:'Morning apple',category:'nutrition',tasks:[{title:'Eat one apple',detail:'Eat one apple every day at 9 AM.'}]}),store.tools,'Create a personal task called Morning apple: eat one apple every day at 9 AM.');
  assert.equal(second.reply.code,'EXISTING_ITEM');assert.equal(second.wrote,false);assert.equal(store.state.plans.length,1);
});
test('similar activities with materially different quantities require clarification, never fulfilled reuse',async()=>{
  const store=memoryStore();
  const plan=(amount:string)=>({title:'Protein routine',category:'nutrition',tasks:[{title:'Protein',detail:`Take ${amount} protein as my chosen habit.`}]});
  await executeTool(tool('create_personal_plan',plan('10 g')),store.tools,'Create a personal plan to take 10 g protein.');
  const changed=await executeTool(tool('create_personal_plan',plan('20g')),store.tools,'Create a personal plan to take 20g protein.');
  assert.equal(changed.reply.ok,false);assert.equal(changed.reply.code,'EXISTING_ITEM_DIFFERENT_DETAILS');assert.equal(store.state.plans.length,1);assert.match(store.state.plans[0]!.tasks[0]!.detail,/10 g/);
  const reminder=(amount:string)=>({title:'Protein',detail:`Take ${amount} protein`,localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:'Asia/Kolkata',startDate:'2026-11-12',enabled:true});
  await executeTool(tool('create_reminder',reminder('10g')),store.tools,'Remind me to take 10g protein daily at 9am.');
  const changedReminder=await executeTool(tool('create_reminder',reminder('20 g')),store.tools,'Remind me to take 20 g protein daily at 9am.');assert.equal(changedReminder.reply.ok,false);assert.equal(changedReminder.reply.code,'EXISTING_ITEM_DIFFERENT_DETAILS');assert.equal(store.state.reminders.length,1);
  const separate=await executeTool(tool('create_personal_plan',plan('20g')),store.tools,'Create a separate personal plan to take 20g protein.');assert.equal(separate.reply.ok,true);assert.equal(store.state.plans.length,2);
});
test('a negated mutation followed by a positive read cannot mark progress or change status',async()=>{
  const store=memoryStore();
  await executeTool(tool('create_personal_plan',{title:'Morning apple',category:'nutrition',tasks:[{title:'Apple',detail:'Eat an apple'}]}),store.tools,'Create a task to eat an apple.');
  const plan=store.state.plans[0]!,count=store.commands.length;
  const result=await executeTool(tool('log_checkin',{targetType:'task',targetId:plan.tasks[0]!.id,localDate:'2026-11-12',completed:true,note:''}),store.tools,'Do not mark my task completed; just show me the plan.');
  assert.equal(result.reply.ok,false);assert.equal(store.state.checkins.length,0);assert.equal(store.commands.length,count);
  const status=await executeTool(tool('set_plan_status',{planId:plan.id,expectedVersion:plan.version,status:'completed'}),store.tools,"Please don't mark my plan completed; just show me the plan.");assert.equal(status.reply.ok,false);assert.equal(store.commands.length,count);
});
