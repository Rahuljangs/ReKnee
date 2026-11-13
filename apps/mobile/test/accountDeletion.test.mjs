import test from 'node:test';
import assert from 'node:assert/strict';
import {deletionIdentityKey,finishAccountDeletion,mayDeleteAccount} from '../src/accountDeletion.ts';
const identity=(userId,sessionId='session-one')=>({userId,sessionId});
test('a typed deletion confirmation is bound to both UID and original sign-in session',()=>{
 const alice=identity('alice'),confirmation={identityKey:deletionIdentityKey(alice),text:'DELETE'};
 assert.equal(mayDeleteAccount(confirmation,alice),true);
 assert.equal(mayDeleteAccount(confirmation,identity('bob')),false);
 assert.equal(mayDeleteAccount(confirmation,identity('alice','replacement-session')),false);
 assert.equal(mayDeleteAccount(confirmation,null),false);
});
test('successful deletion purges the captured account after auth revocation without signing out its replacement',async()=>{
 const alice=identity('alice');let current=alice;const cache=new Map([['alice','private-old-records'],['bob','replacement-records']]);const events=[];
 await finishAccountDeletion(alice,{remove:async()=>{events.push('remote-deleted');current=identity('bob');},purge:async userId=>{events.push(`purged-${userId}`);cache.delete(userId);},current:()=>current,signOut:async()=>{events.push('signed-out');}});
 assert.deepEqual(events,['remote-deleted','purged-alice']);assert.equal(cache.has('alice'),false);assert.equal(cache.get('bob'),'replacement-records');
});
test('deletion keeps cleanup ordered before logout and survives a same-UID replacement session',async()=>{
 const alice=identity('alice');const events=[];
 await finishAccountDeletion(alice,{remove:async()=>events.push('remove'),purge:async()=>events.push('purge'),current:()=>alice,signOut:async()=>events.push('logout')});assert.deepEqual(events,['remove','purge','logout']);
 let loggedOut=false;
 await finishAccountDeletion(alice,{remove:async()=>{},purge:async()=>{},current:()=>identity('alice','new-login'),signOut:async()=>{loggedOut=true;}});assert.equal(loggedOut,false);
});
test('a rejected deletion does not erase local records or end the current sign-in',async()=>{
 let cleaned=false;
 await assert.rejects(finishAccountDeletion(identity('alice'),{remove:async()=>{throw new Error('not deleted');},purge:async()=>{cleaned=true;},current:()=>identity('alice'),signOut:async()=>{cleaned=true;}}),/not deleted/);assert.equal(cleaned,false);
});
