import test from 'node:test';
import assert from 'node:assert/strict';
import {detectedTimezone,isTimezone,localDateAt,currentCheckinPayload} from '../src/timezone.ts';
test('initial timezone accepts device IANA aliases and preserves daylight-saving zones',()=>{
  for(const zone of ['Asia/Calcutta','Asia/Kolkata','America/New_York','Pacific/Kiritimati','UTC'])assert.equal(detectedTimezone(()=>zone),zone);
});
test('task taps after local midnight target the new day even when yesterday was checked',()=>{
  const target={targetType:'task',targetId:'owned-task',timezone:'Asia/Calcutta'};
  const yesterday={...target,localDate:'2026-11-13',completed:true};
  const at=new Date('2026-11-13T18:31:00Z');
  const payload=currentCheckinPayload([yesterday],target,at);
  assert.equal(payload.localDate,'2026-11-14');assert.equal(payload.completed,true);
  assert.equal(currentCheckinPayload([{...yesterday,localDate:'2026-11-14'}],target,at).completed,false);
});
test('reminder slots use their own saved timezone and toggle only the current day/slot',()=>{
  const target={targetType:'reminder',targetId:'owned-reminder',timezone:'America/Los_Angeles',slot:'09:00'};
  const at=new Date('2026-11-14T00:01:00Z');
  const payload=currentCheckinPayload([{...target,localDate:'2026-11-14',completed:true}],target,at);
  assert.equal(payload.localDate,'2026-11-13');assert.equal(payload.slot,'09:00');assert.equal(payload.completed,true);
  assert.equal(currentCheckinPayload([{...target,localDate:'2026-11-13',completed:true}],target,at).completed,false);
  assert.equal(localDateAt('America/New_York',new Date('2026-11-01T05:30:00Z')),'2026-11-01');
  assert.equal(localDateAt('America/New_York',new Date('2026-11-01T06:30:00Z')),'2026-11-01');
});
test('missing or invalid device timezone has an explicit safe UTC fallback',()=>{
  for(const value of ['',undefined,'not/a-zone'])assert.equal(detectedTimezone(()=>value),'UTC');
  assert.equal(detectedTimezone(()=>{throw new Error('unavailable');}),'UTC');
  assert.equal(isTimezone('  Asia/Kolkata  '),true);assert.equal(isTimezone(''),false);assert.equal(isTimezone('invalid'),false);
});
