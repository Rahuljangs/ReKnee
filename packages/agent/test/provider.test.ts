import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentError, createHiveProvider, readHiveStream } from '../src/provider.js';

test('SSE assembles fragmented function name/arguments and multibyte text with usage', async () => {
  const parts = [
    { choices: [{ delta: { reasoning_content: 'private' } }] },
    { choices: [{ delta: { content: 'नमस्ते ', tool_calls: [{ index: 0, id: 'call_1', function: { name: 'record_', arguments: '{"title":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'concern', arguments: '"knee pain"}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } },
  ];
  const bytes = new TextEncoder().encode(`${parts.map(part => `data: ${JSON.stringify(part)}\r\n\r\n`).join('')}data: [DONE]\r\n\r\n`);
  const stream = new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); } });
  const result = await readHiveStream(stream);
  assert.equal(result.content, 'नमस्ते ');
  assert.equal(result.reasoningContent, 'private');
  assert.equal(result.toolCalls[0]?.function.name, 'record_concern');
  assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), { title: 'knee pain' });
  assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 20, totalTokens: 30 });
});

test('truncated stream is rejected rather than executing partial arguments', async () => {
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"unfinished"}}]}\n\n')); controller.close(); } });
  await assert.rejects(readHiveStream(stream), (error: unknown) => error instanceof AgentError && error.code === 'INVALID_PROVIDER_RESPONSE');
});

test('provider errors expose a safe code and Retry-After, not response body or key', async () => {
  const provider = createHiveProvider({ apiKey: 'never-expose-this-key', maxRequestsPerSecond: 5, fetch: async () => new Response('sensitive upstream body', { status: 429, headers: { 'Retry-After': '3' } }) });
  await assert.rejects(provider.complete({ messages: [{ role: 'user', content: 'synthetic' }], tools: [] }), (error: unknown) => {
    assert.ok(error instanceof AgentError);
    assert.equal(error.code, 'RATE_LIMITED');
    assert.equal(error.retryAfterSeconds, 3);
    assert.doesNotMatch(String(error), /sensitive|never-expose/);
    return true;
  });
});

test('GLM does not silently accept an undocumented reasoning none option', () => {
  assert.throws(() => createHiveProvider({ apiKey: 'synthetic-key', model: 'zai-org/glm-5.3-flash', reasoningEffort: 'none' }), (error: unknown) => error instanceof AgentError && error.code === 'CONFIGURATION');
});

test('aborted requests do not call fetch', async () => {
  const controller = new AbortController();
  controller.abort();
  let count = 0;
  const provider = createHiveProvider({ apiKey: 'synthetic-key', fetch: async () => { count++; throw new Error('unexpected'); } });
  await assert.rejects(provider.complete({ messages: [], tools: [], signal: controller.signal }), (error: unknown) => error instanceof AgentError && error.code === 'ABORTED');
  assert.equal(count, 0);
});

test('provider honors its timeout without leaking fetch exception details', async () => {
  const provider = createHiveProvider({ apiKey: 'synthetic-key', timeoutMs: 100, maxRequestsPerSecond: 5, fetch: async (_url, init) => await new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('private network exception')), { once: true })) });
  await assert.rejects(provider.complete({ messages: [{ role: 'user', content: 'hello' }], tools: [] }), (error: unknown) => error instanceof AgentError && error.code === 'PROVIDER_TIMEOUT');
});
