import { test } from 'node:test';
import { authConfiguration } from '../src/authConfiguration.ts';
import assert from 'node:assert/strict';
import { accountCacheKey, accountToken, accountViewIdentity, canShowAccount, clerkCacheId, previewViewIdentity, legacyBridgePath } from '../src/accountSession.ts';

const account = subject => ({ kind: 'clerk', subject, cacheId: clerkCacheId(subject) });
const authFor = (userId, sessionId = 'session-1') => ({ configured: true, ready: true, userId, sessionId, displayName: null, getToken: async () => 'current-token', signOut: async () => {} });
test('Clerk caches cannot overwrite a preview or another signed-in account', () => {
  const preview = { token: 'legacy-token', expiresAt: 'later', cacheId: 'preview-id' };
  assert.equal(accountCacheKey(preview, 'queue'), 'queue');
  assert.equal(accountCacheKey(account('a'), 'queue'), 'clerk.a:queue');
  assert.notEqual(accountCacheKey(account('a'), 'snapshot'), accountCacheKey(account('b'), 'snapshot'));
  assert.equal('token' in account('a'), false);
});
test('each request asks Clerk for a token and supports explicit forced refresh', async () => {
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
test('sign-out hides Clerk data immediately even after a previous preview was selected', () => {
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

test('production authentication requires both explicit activation and a live publishable key',()=>{
 assert.equal(authConfiguration(undefined,'pk_live_example').mode,'preview');
 assert.equal(authConfiguration('preview','pk_live_example').mode,'preview');
 assert.equal(authConfiguration('clerk','pk_live_example').mode,'clerk');
 for(const key of [undefined,'','pk_test_example','sk_live_example'])assert.equal(authConfiguration('clerk',key).mode,'unavailable');
 assert.equal(authConfiguration('unknown','pk_live_example').mode,'unavailable');
});
