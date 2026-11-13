import { test } from 'node:test';
import { authConfiguration } from '../src/authConfiguration.ts';
import assert from 'node:assert/strict';
import { accountCacheKey, accountToken, authenticatedAccountRequest, accountViewIdentity, canShowAccount, firebaseCacheId, previewViewIdentity, legacyBridgePath,accountEntryScreen } from '../src/accountSession.ts';

const account = subject => ({ kind: 'firebase', subject, cacheId: firebaseCacheId(subject) });
const authFor = (userId, sessionId = 'session-1') => ({ configured: true, ready: true, userId, sessionId, displayName: null, getToken: async () => 'current-token', signOut: async () => {} });
test('onboarding mounts only after fresh bootstrap hydration; later refresh does not remount a user draft',()=>{
  const cached={profile:{onboardingCompleted:false},preferences:{timezone:'UTC'}};
  const fresh={...cached,preferences:{timezone:'Asia/Kolkata'}};
  const phases=[accountEntryScreen('firebase',null,true),accountEntryScreen('firebase',cached,true),accountEntryScreen('firebase',fresh,true),accountEntryScreen('firebase',fresh,false)];
  assert.deepEqual(phases,['loading','loading','loading','onboarding']);
  // The first mount can now initialize from fresh server settings. Ordinary refreshes
  // keep the same branch/component identity, preserving the user's in-progress edits.
  assert.equal(accountEntryScreen('firebase',{...fresh,preferences:{timezone:'America/New_York'}},false),'onboarding');
  assert.equal(accountEntryScreen('firebase',{...fresh,profile:{onboardingCompleted:true}},false),'app');
  assert.equal(accountEntryScreen('firebase',null,false),'welcome');
  assert.equal(accountEntryScreen('preview',cached,true),'app');
});
test('Firebase caches cannot overwrite a preview or another signed-in account', () => {
  const preview = { token: 'legacy-token', expiresAt: 'later', cacheId: 'preview-id' };
  assert.equal(accountCacheKey(preview, 'queue'), 'queue');
  assert.equal(accountCacheKey(account('a'), 'queue'), 'firebase.a:queue');
  assert.notEqual(accountCacheKey(account('a'), 'snapshot'), accountCacheKey(account('b'), 'snapshot'));
  assert.equal('token' in account('a'), false);
});
test('each request asks Firebase for a token and supports explicit forced refresh', async () => {
  const forced = []; let count = 0;
  const identity = { ...authFor('a'), getToken: async force => { forced.push(force); return `token-${++count}`; } };
  assert.equal(await accountToken(account('a'), () => identity), 'token-1');
  assert.equal(await accountToken(account('a'), () => identity), 'token-2');
  assert.equal(await accountToken(account('a'), () => identity, true), 'token-3');
  assert.deepEqual(forced, [false, false, true]);
});
test('an account switch during token acquisition prevents using the returned bearer', async () => {
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  let current = { ...authFor('a'), getToken: () => pending };
  const result = accountToken(account('a'), () => current);
  current = authFor('b'); finish('token-for-a');
  await assert.rejects(result, /session changed/);
});
test('a same-account session replacement invalidates an in-flight token and old view', async () => {
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  let current = { ...authFor('a'), getToken: () => pending };
  const oldView = accountViewIdentity(current);
  const result = accountToken(account('a'), () => current);
  current = authFor('a', 'session-2'); finish('old-session-token');
  await assert.rejects(result, /session changed/);
  assert.equal(canShowAccount(oldView, current, true), false);
});
test('sign-out hides Firebase data immediately even after a previous preview was selected', () => {
  const identity = authFor('a');
  assert.equal(canShowAccount(accountViewIdentity(identity), identity, false), true);
  assert.equal(canShowAccount(accountViewIdentity(identity), authFor(null, null), true), false);
  assert.equal(canShowAccount('preview-id', identity, true), false);
  assert.equal(canShowAccount('preview-id', authFor(null, null), true), false);
  const previewView=previewViewIdentity({cacheId:'preview-id'},identity);
  assert.equal(canShowAccount(previewView,identity,true),true);
  assert.equal(canShowAccount(previewView,authFor('b'),true),false);
  assert.equal(canShowAccount('preview-id', authFor(null, null), false), false);
});
test('missing, unloaded and mismatched identities cannot authorize account requests', async () => {
  await assert.rejects(accountToken(account('a'), () => authFor('b')), /account changed/);
  await assert.rejects(accountToken(account('a'), () => ({ ...authFor('a'), ready: false })), /account changed/);
  await assert.rejects(accountToken(account('a'), () => ({ ...authFor('a'), getToken: async () => null })), /session has expired/);
  assert.equal(await accountToken({ token: 'legacy-token', expiresAt: 'later', cacheId: 'preview' }, () => authFor(null)), 'legacy-token');
});

test('legacy review uses a dedicated bounded bridge, never normal AI or community routes',()=>{
 assert.equal(legacyBridgePath('/v1/snapshot'),'/v1/legacy/snapshot');
 assert.equal(legacyBridgePath('/v1/commands'),'/v1/legacy/commands');
 assert.equal(legacyBridgePath('/v1/export'),'/v1/legacy/export');
 for(const path of ['/v1/chat','/v1/chat/stream','/v1/account','/v1/community','/v1/demo-session'])assert.throws(()=>legacyBridgePath(path),/reviewing, syncing and exporting/);
});

test('Firebase authentication requires explicit activation and complete public config',()=>{
 const config={apiKey:'public-key',authDomain:'test-project.firebaseapp.com',projectId:'test-project',appId:'test-app'};
 assert.equal(authConfiguration(undefined,config).mode,'preview');
 assert.equal(authConfiguration('preview',config).mode,'preview');
 assert.equal(authConfiguration('firebase',config).mode,'firebase');
 for(const field of Object.keys(config))assert.equal(authConfiguration('firebase',{...config,[field]:undefined}).mode,'unavailable');
 assert.equal(authConfiguration('clerk',config).mode,'unavailable');
});

test('a delayed401 never retries an old mutation under a fresh login to the same UID',async()=>{
 let rejectFirst;const failed=new Promise((_,reject)=>rejectFirst=reject);let current=authFor('a','old-session');const sent=[];
 const pending=authenticatedAccountRequest(account('a'),()=>current,async token=>{sent.push(token);return failed;},error=>error.status===401);
 await new Promise(resolve=>setImmediate(resolve));current={...authFor('a','new-session'),getToken:async()=>{throw new Error('New login must not be used');}};rejectFirst({status:401});
 await assert.rejects(pending,/session changed/);assert.equal(sent.length,1);
});
test('a401 refresh within the original session retries exactly once with its new token',async()=>{
 const forced=[];const identity={...authFor('a'),getToken:async force=>{forced.push(force);return force?'refreshed-token':'first-token';}};const sent=[];
 const result=await authenticatedAccountRequest(account('a'),()=>identity,async token=>{sent.push(token);if(sent.length===1)throw {status:401};return 'saved';},error=>error.status===401);
 assert.equal(result,'saved');assert.deepEqual(sent,['first-token','refreshed-token']);assert.deepEqual(forced,[false,true]);
});
test('identity replacement during a forced refresh cannot send its late bearer',async()=>{
 let resolveRefresh;let started;const refreshing=new Promise(resolve=>started=resolve);const delayed=new Promise(resolve=>resolveRefresh=resolve);let current={...authFor('a'),getToken:async force=>{if(force){started();return delayed;}return 'first-token';}};let sends=0;
 const pending=authenticatedAccountRequest(account('a'),()=>current,async()=>{sends++;throw {status:401};},error=>error.status===401);
 await refreshing;current=authFor('a','replacement-session');resolveRefresh('late-token');await assert.rejects(pending,/session changed/);assert.equal(sends,1);
});
