import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createAgent} from '../src/index.js';
import {executeTool} from '../src/tools.js';
import {createGroundedStream} from '../src/output.js';
import {memoryStore} from './fixtures.js';
import type {ToolCall} from '../src/provider.js';
const args={title:'Morning apple',category:'nutrition',tasks:[{title:'Eat an apple',detail:'Eat an apple every morning at 9 AM.'}]};
const call=(name='create_personal_plan',value:unknown=args):ToolCall=>({id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(value)}});
const completion=(content:string,calls:ToolCall[]=[])=>new Response(JSON.stringify({choices:[{message:{content,tool_calls:calls}}]}),{headers:{'content-type':'application/json'}});
const inputText='Create a task to eat an apple every morning at 9 AM.';
test('planning prose stays hidden, a rejected argument can be repaired, and one grounded final answer streams',async()=>{
  const store=memoryStore();let request=0;const statuses:string[]=[],deltas:string[]=[];
  const agent=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,stream:false,fetch:async(_url,init)=>{
    const body=JSON.parse(String(init?.body));request++;
    if(request===1)return completion('Done, I created it already!', [call('create_personal_plan',{...args,tasks:[]})]);
    if(request===2)return completion('I will now repair the private arguments.',[call()]);
    if(request===3)return completion('READY');
    assert.equal(body.tools,undefined);assert.match(body.messages.at(-1).content,/CONFIRMED COMMAND OUTCOMES/);
    return completion('Created “Morning apple” in Recovery → Plans.\n<suggestions>["Show my task"]</suggestions>');
  }});
  const result=await agent.run(store.input(inputText),store.tools,{onStatus:s=>statuses.push(s.phase),onDelta:text=>deltas.push(text)});
  assert.equal(request,4);assert.equal(store.commands.length,1);assert.equal(statuses.filter(status=>status==='writing').length,1);
  assert.equal(result.content,deltas.join(''));assert.doesNotMatch(result.content,/already|private arguments/);assert.match(result.content,/Morning apple/);
});
test('a successful command followed by failed refresh remains confirmed and duplicate calls execute once',async()=>{
  const store=memoryStore();const original=store.tools.getSnapshot;let reads=0;
  store.tools.getSnapshot=async()=>{if(++reads===2)throw new Error('private read failure');return original();};
  const executed=await executeTool(call(),store.tools,inputText);assert.equal(executed.reply.confirmed,true);assert.equal(executed.wrote,true);assert.match(executed.reply.message!,/confirmed saved/);assert.equal(store.commands.length,1);
  const second=memoryStore();let request=0;
  const agent=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,stream:false,fetch:async()=>++request===1?completion('Hidden duplicate plan',[call(),call()]):completion(request===2?'READY':'Your task is saved in Recovery → Plans.')});
  const result=await agent.run(second.input(inputText),second.tools);assert.equal(second.commands.length,1);assert.equal(second.state.plans.length,1);assert.match(result.content,/saved/);
});
test('partial final-stream failure preserves every visible byte and appends exact saved results',async()=>{
  const store=memoryStore();let request=0;const deltas:string[]=[];
  const agent=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,fetch:async()=>{
    if(++request===1)return completion('Optimistic private preamble',[call()]);
    if(request===2)return completion('READY');
    return new Response(new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Your task is saved. "}}]}\n\n'));setTimeout(()=>controller.error(new Error('private transport details')),10);}}),{headers:{'content-type':'text/event-stream'}});
  }});
  const result=await agent.run(store.input(inputText),store.tools,{onDelta:text=>deltas.push(text)});
  assert.equal(store.state.plans.length,1);assert.equal(result.content,deltas.join(''));assert.ok(result.content.startsWith('Your task is saved.'));assert.match(result.content,/interrupted/);assert.match(result.content,/Created “Morning apple”/);assert.doesNotMatch(result.content,/private|not saved/);
});
test('final failure before first token returns confirmed receipts; unrelated UI revisions do not replace a good answer',async()=>{
  const store=memoryStore();let request=0;const deltas:string[]=[];
  const agent=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,fetch:async()=>++request===1?completion('',[call()]):request===2?completion('READY'):new Response('private error',{status:503})});
  const result=await agent.run(store.input(inputText),store.tools,{onDelta:text=>deltas.push(text)});assert.equal(result.content,deltas.join(''));assert.match(result.content,/Created “Morning apple” in Recovery → Plans/);assert.equal(store.commands.length,1);
  const other=memoryStore();let next=0;
  const greeting=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,stream:false,fetch:async()=>{if(++next===1)return completion('READY');other.state.revision++;return completion('Hello. How are you feeling?');}});
  const hello=await greeting.run(other.input('Hi'),other.tools);assert.equal(hello.content,'Hello. How are you feeling?');assert.doesNotMatch(hello.content,/records changed/);
});
test('unknown commit status never means not saved and does not cause automatic duplicate execution',async()=>{
  const store=memoryStore(),execute=store.tools.execute;let mutations=0,request=0;
  store.tools.execute=async draft=>{mutations++;await execute(draft);throw new Error('connection lost after possible commit');};
  const agent=createAgent({provider:'hive',apiKey:'synthetic',maxRequestsPerSecond:5,stream:false,fetch:async()=>{request++;if(request<=2)return completion('Trying the same action again',[call()]);return completion(request===3?'READY':'Done! I created your task.');}});
  const result=await agent.run(store.input(inputText),store.tools);assert.equal(mutations,1);assert.equal(store.state.plans.length,1);assert.match(result.content,/could not be verified/);assert.doesNotMatch(result.content,/Done|I created|nothing was saved/);
});
test('links and contradictory action claims are filtered before display across arbitrary chunk boundaries',()=>{
  const action={type:'plan' as const,id:randomUUID(),title:'Morning apple',operation:'created' as const};
  for(let width=1;width<=15;width++){
    let visible='';const guard=createGroundedStream({actions:[action],confirmedWrites:1,fallback:'Created “Morning apple” in Recovery → Plans.',allowedUrls:['https://www.nhs.uk/guide'],onDelta:text=>{visible+=text;}});
    const response='I am not sure what task means. Read https://evil.example/secret and https://www.nhs.uk/guide. ';for(let i=0;i<response.length;i+=width)guard.push(response.slice(i,i+width));guard.finish();
    assert.doesNotMatch(visible,/not sure|evil\.example/);assert.match(visible,/Created “Morning apple”/);assert.match(visible,/https:\/\/www.nhs.uk\/guide/);
  }
});
test('reminder confirmations use canonical absolute local dates, not an inferred tomorrow',()=>{
  let visible='';const guard=createGroundedStream({actions:[],confirmedWrites:0,fallback:'No change.',nextDueLabels:['Fri, November 13, 2026, 09:00'],onDelta:text=>{visible+=text;}});
  guard.push('The first alert is tomorrow, Friday 13 November at 9 AM. ');guard.finish();
  assert.doesNotMatch(visible,/tomorrow/);assert.match(visible,/Friday 13 November/);
});
test('confirmed actions do not suppress truthful failures for a different action or a second reminder',()=>{
  for(const [type,text] of [
    ['plan','Your task is saved, but I could not create your reminder.'],
    ['reminder',"Your first reminder is saved; I couldn't save the second reminder without a time."],
  ] as const)for(let width=1;width<=17;width++){
    let visible='';const guard=createGroundedStream({actions:[{type,id:randomUUID(),title:'Morning apple',operation:'created'}],confirmedWrites:1,fallback:'Created Morning apple.',onDelta:part=>{visible+=part;}});
    for(let i=0;i<text.length;i+=width)guard.push(text.slice(i,i+width));guard.finish();
    assert.equal(visible,text,`Partial failure must remain visible at chunk width ${width}`);
  }
});
test('next-due dates do not rewrite creation, editing, historical dates or another relative date in the sentence',()=>{
  const label='Friday 13 November, 09:00';
  const cases=[
    ['I created your reminder today.','I created your reminder today.'],
    ['I created your first reminder today.','I created your first reminder today.'],
    ['You can edit this reminder tomorrow.','You can edit this reminder tomorrow.'],
    ['Your first reminder was yesterday.','Your first reminder was yesterday.'],
    ['Your next reminder fires tomorrow.',`Your next reminder fires ${label}.`],
    ['Your first reminder is tomorrow and you can edit it today.',`Your first reminder is ${label} and you can edit it today.`],
  ];
  for(const [text,expected] of cases)for(let width=1;width<=17;width++){
    let visible='';const guard=createGroundedStream({actions:[{type:'reminder',id:randomUUID(),title:'Morning apple',operation:'created'}],confirmedWrites:1,fallback:'Saved Morning apple.',nextDueLabels:[label],onDelta:part=>{visible+=part;}});
    for(let i=0;i<text!.length;i+=width)guard.push(text!.slice(i,i+width));guard.finish();assert.equal(visible,expected);
  }
});
