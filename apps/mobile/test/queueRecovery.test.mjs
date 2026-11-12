import {test} from 'node:test';import assert from 'node:assert/strict';import {beginChatAttempt,recoverInterruptedChats} from '../src/queueRecovery.ts';
const queued={id:'stable-message-id',kind:'chat',status:'pending',conversationId:'original-conversation',content:'My question'};
test('reload requires explicit retry for an attempted turn, even if the server user message already exists',()=>{
 const [restored]=recoverInterruptedChats([{...queued,attemptedAt:'2026-11-12T10:00:00Z'}]);assert.equal(restored.status,'failed');assert.equal(restored.retryable,true);assert.equal(restored.id,queued.id);assert.equal(restored.conversationId,'original-conversation');
 assert.equal(recoverInterruptedChats([queued])[0].status,'pending');
});
test('the attempt marker is durable before any transport opens and survives a transport failure',async()=>{
 let saved,sendStarted=false,release;const gate=new Promise(resolve=>{release=resolve;});
 const action=beginChatAttempt([queued],queued.id,async next=>{await gate;saved=structuredClone(next);},async()=>{sendStarted=true;assert.ok(saved[0].attemptedAt);throw new Error('network interrupted');});
 await Promise.resolve();assert.equal(sendStarted,false);release();await assert.rejects(action,/network interrupted/);assert.equal(recoverInterruptedChats(saved)[0].status,'failed');
});
test('failed attempt persistence prevents paid transport and retry retains original conversation identity',async()=>{
 let sent=false;await assert.rejects(beginChatAttempt([queued],queued.id,async()=>{throw new Error('disk full');},async()=>{sent=true;}),/disk full/);assert.equal(sent,false);
 let persisted;await beginChatAttempt([{...queued,attemptedAt:'earlier'}],queued.id,async next=>{persisted=next;},async()=>{});assert.equal(persisted[0].conversationId,'original-conversation');assert.equal(persisted[0].id,'stable-message-id');
});
test('legacy unbound messages are never silently redirected; commands and failed turns stay unchanged',()=>{
 const legacy={...queued,conversationId:undefined};assert.equal(recoverInterruptedChats([legacy])[0].retryable,false);assert.equal(recoverInterruptedChats([legacy])[0].status,'failed');const command={id:'command',kind:'command',status:'pending'};assert.deepEqual(recoverInterruptedChats([command]),[command]);const failed={...queued,status:'failed',retryable:true};assert.deepEqual(recoverInterruptedChats([failed]),[failed]);
});
