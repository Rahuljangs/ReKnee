import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionFence, readSessionCache } from '../src/sessionScope.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('a refresh resolving after logout cannot repopulate the old snapshot', async () => {
  const fence = createSessionFence();
  const oldScope = fence.capture(), response = deferred();
  let visible = { account: 'old', revision: 20 };
  let disk = visible;
  const refresh = (async () => {
    const result = await response.promise;
    if (!fence.current(oldScope)) return;
    visible = result;
    await fence.enqueue(oldScope, async () => { disk = result; });
  })();
  const logoutScope = fence.advance();
  visible = null;
  await fence.enqueue(logoutScope, async () => { disk = null; });
  response.resolve({ account: 'old', revision: 21 });
  await refresh;
  assert.equal(visible, null);
  assert.equal(disk, null);
});

test('an older account response cannot pin a newer account behind its larger revision', async () => {
  const fence = createSessionFence();
  const oldScope = fence.capture(), response = deferred();
  let visible = { account: 'old', revision: 200 };
  const refresh = response.promise.then(result => { if (fence.current(oldScope)) visible = result; });
  fence.advance();
  visible = { account: 'new', revision: 1 };
  response.resolve({ account: 'old', revision: 201 });
  await refresh;
  assert.deepEqual(visible, { account: 'new', revision: 1 });
});

test('an already-started old disk write finishes before the new session clear/save', async () => {
  const fence = createSessionFence(), blocked = deferred(), started = deferred();
  const oldScope = fence.capture();
  let disk;
  const old = fence.enqueue(oldScope, async () => { started.resolve(); await blocked.promise; disk = { sessionId: 'old', value: ['old record'] }; });
  await started.promise;
  const scope = fence.advance();
  const clear = fence.enqueue(scope, async () => { disk = null; });
  const save = fence.enqueue(scope, async () => { disk = { sessionId: 'new', value: ['new record'] }; });
  blocked.resolve();
  assert.equal(await old, false);
  await clear; await save;
  assert.deepEqual(readSessionCache(disk, 'new'), ['new record']);
  assert.equal(readSessionCache(disk, 'old'), null);
});

test('queued old writes and errors cannot cross into a replacement session', async () => {
  const fence = createSessionFence(), blocked = deferred(), started = deferred();
  const oldScope = fence.capture();
  const first = fence.enqueue(oldScope, async () => { started.resolve(); await blocked.promise; throw new Error('old storage failure'); });
  const failure = assert.rejects(first, /old storage failure/);
  await started.promise;
  let ranStaleWrite = false;
  const stale = fence.enqueue(oldScope, async () => { ranStaleWrite = true; });
  const current = fence.advance();
  let newSaved = false;
  const save = fence.enqueue(current, async () => { newSaved = true; });
  blocked.resolve();
  await failure;
  assert.equal(await stale, false);
  assert.equal(await save, true);
  assert.equal(ranStaleWrite, false);
  assert.equal(newSaved, true);
});

test('unscoped legacy caches and caches owned by another session are not restored', () => {
  assert.equal(readSessionCache({ revision: 30, concerns: ['legacy data'] }, 'new'), null);
  assert.equal(readSessionCache({ sessionId: 'old', value: ['old queue'] }, 'new'), null);
  assert.deepEqual(readSessionCache({ sessionId: 'new', value: [] }, 'new'), []);
});

test('account deletion cleanup survives session revocation and never clears a replacement account', async () => {
 const fence=createSessionFence(),blocked=deferred(),started=deferred();
 const disk=new Map([['old','private'],['new','new data']]);
 const scope=fence.capture();
 const oldWrite=fence.enqueue(scope,async()=>{started.resolve();await blocked.promise;disk.set('old','last old write');});
 await started.promise;
 fence.advance();
 const cleanup=fence.cleanup(async()=>{disk.delete('old');});
 const newWrite=fence.enqueue(fence.capture(),async()=>{disk.set('new','current data');});
 blocked.resolve();await oldWrite;await cleanup;await newWrite;
 assert.equal(disk.has('old'),false);assert.equal(disk.get('new'),'current data');
});
