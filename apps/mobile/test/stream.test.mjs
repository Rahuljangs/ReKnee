import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventDecoder, consumeEvents } from '../src/stream.ts';

test('real stream chunks preserve split Hindi text and separate status/delta/complete events', () => {
  const decode = createEventDecoder();
  const input = new TextEncoder().encode(': heartbeat\r\nevent: status\r\ndata: {"phase":"search","label":"Finding sources"}\r\n\r\nevent: delta\r\ndata: {"text":"आराम matters"}\r\n\r\nevent: complete\r\ndata: {"done":true}\r\n\r\n');
  const output=[];
  for(let offset=0;offset<input.length;offset+=3) output.push(...decode(input.slice(offset,offset+3)));
  output.push(...decode(undefined,true));
  assert.deepEqual(output.map(frame=>frame.event),['status','delta','complete']);
  assert.equal(output[1].data.text,'आराम matters');
});

test('a truncated last event fails visibly instead of accepting an incomplete answer', () => {
  const decode=createEventDecoder(); decode(new TextEncoder().encode('event: complete\ndata: {"snapshot":'));
  assert.throws(()=>decode(undefined,true),/ended before/);
});

test('an error event is delivered without being mistaken for assistant text', async()=>{
  const chunks=['event: delta\ndata: {"text":"A partial answer"}\n\n','event: error\ndata: {"code":"PROVIDER_ERROR","message":"Try again"}\n\n'];
  const stream=new ReadableStream({start(controller){for(const chunk of chunks)controller.enqueue(new TextEncoder().encode(chunk));controller.close();}});
  const seen=[];await consumeEvents(stream,event=>seen.push(event));
  assert.equal(seen[1].event,'error'); assert.equal(seen[1].data.code,'PROVIDER_ERROR');
});
