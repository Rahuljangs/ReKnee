import {test} from 'node:test';import assert from 'node:assert/strict';
import {createAuthPersistence} from '../src/authPersistence.ts';
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
test('Firebase logout removal waits for an earlier credential write and leaves no token behind',async()=>{
 const gate=deferred(),started=deferred(),disk=new Map();
 const adapter=createAuthPersistence(async key=>disk.get(key)??null,async(key,value)=>{if(value==='old-token'){started.resolve();await gate.promise;}if(value===null)disk.delete(key);else disk.set(key,value);});
 const old=adapter.setItem('firebase-user','old-token');await started.promise;
 const remove=adapter.removeItem('firebase-user');const read=adapter.getItem('firebase-user');gate.resolve();await old;await remove;assert.equal(await read,null);assert.equal(disk.size,0);
});
test('credential persistence errors propagate and do not poison later cleanup',async()=>{
 let fail=true;const seen=[];const adapter=createAuthPersistence(async()=>null,async(key,value)=>{if(fail){fail=false;throw new Error('encrypted storage unavailable');}seen.push([key,value]);});
 await assert.rejects(adapter.setItem('key','token'),/encrypted storage unavailable/);await adapter.removeItem('key');assert.deepEqual(seen,[['firebase.auth.sdk.key',null]]);
});
