import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Reminder, Snapshot } from '@reeknee/contracts';
import { buildDeviceReminderSchedule } from '../src/deviceSchedule.ts';
import { defaultPreferences } from '../src/seed.ts';

const reminder:Reminder={id:'apple',title:'Private health title',detail:'Private detail',version:2,localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:'Asia/Kolkata',startDate:'2026-11-01',enabled:true,provenance:'user_defined',nextDueAt:null,createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'};
function snapshot(extra:Partial<Snapshot>={}):Snapshot{return {revision:12,preferences:defaultPreferences,reminders:[reminder],plans:[],checkins:[],...extra} as Snapshot;}

test('daily 9am routine projects UTC, stable IDs and no health text',()=>{
  const data=snapshot(),now=new Date('2026-11-13T00:00:00Z');
  const result=buildDeviceReminderSchedule(data,now);
  assert.equal(result.occurrences.length,14);
  assert.equal(result.occurrences[0]?.fireAt,'2026-11-13T03:30:00.000Z');
  assert.equal(result.occurrences[0]?.id,buildDeviceReminderSchedule(data,new Date(now.getTime()+1000)).occurrences[0]?.id);
  assert.ok(!JSON.stringify(result).includes('Private'));
  assert.equal(result.validUntil,'2026-11-27T00:00:00.000Z');
});
test('quiet hours carry yesterday forward once and coalesce clashing slots',()=>{
  const result=buildDeviceReminderSchedule(snapshot({reminders:[{...reminder,localTimes:['22:00','23:00']}]}),new Date('2026-11-13T00:00:00Z'));
  assert.equal(result.occurrences[0]?.fireAt,'2026-11-13T02:30:00.000Z');
  assert.equal(result.occurrences[0]?.occurrenceKey,'2026-11-12/22:00');
  assert.equal(new Set(result.occurrences.map(item=>item.fireAt)).size,result.occurrences.length);
});
test('completed slots cancel only matching occurrences; paused plans suppress all',()=>{
  const data=snapshot({reminders:[{...reminder,localTimes:['09:00','17:00'],planId:'p',taskId:'t'}],plans:[{id:'p',kind:'personal',status:'active',tasks:[{id:'t'}]} as any],checkins:[{targetType:'task',targetId:'t',completed:true,localDate:'2026-11-13',slot:'09:00'} as any]});
  assert.equal(buildDeviceReminderSchedule(data,new Date('2026-11-13T00:00:00Z')).occurrences[0]?.occurrenceKey,'2026-11-13/17:00');
  data.plans[0]!.status='paused';
  assert.equal(buildDeviceReminderSchedule(data,new Date('2026-11-13T00:00:00Z')).occurrences.length,0);
});
test('disabled and missing-plan reminders do not schedule',()=>{
  const data=snapshot({reminders:[{...reminder,enabled:false},{...reminder,id:'missing',planId:'missing'}]});
  assert.deepEqual(buildDeviceReminderSchedule(data,new Date('2026-11-13T00:00:00Z')).occurrences,[]);
});
test('changing quiet hours never resurrects an occurrence already consumed by the worker',()=>{
  const data=snapshot({preferences:{...defaultPreferences,quietStart:9,quietEnd:10},reminders:[{...reminder,nextDueAt:'2026-11-14T03:30:00.000Z',nextOccurrenceKey:'2026-11-14/09:00'}]});
  const now=new Date('2026-11-13T04:00:00Z');
  assert.equal(buildDeviceReminderSchedule(data,now).occurrences[0]?.occurrenceKey,'2026-11-14/09:00');
  delete data.reminders[0]!.nextOccurrenceKey;
  assert.equal(buildDeviceReminderSchedule(data,now).occurrences[0]?.occurrenceKey,'2026-11-14/09:00');
});
test('capacity truncation exposes first omitted instant as exclusive coverage boundary',()=>{
  const data=snapshot({reminders:Array.from({length:6},(_,i)=>({...reminder,id:`r${i}`}))});
  const result=buildDeviceReminderSchedule(data,new Date('2026-11-13T00:00:00Z'));
  assert.equal(result.occurrences.length,60);
  assert.equal(result.validUntil,'2026-11-23T03:30:00.000Z');
});
test('spring DST gap and autumn fold each schedule once using canonical recurrence',()=>{
  const preferences={...defaultPreferences,timezone:'America/New_York',quietStart:0,quietEnd:0};
  const base={...reminder,timezone:preferences.timezone,startDate:'2026-01-01'};
  const spring=buildDeviceReminderSchedule(snapshot({preferences,reminders:[{...base,localTimes:['02:30']}]}),new Date('2026-03-08T00:00:00Z'));
  assert.equal(spring.occurrences[0]?.fireAt,'2026-03-08T07:00:00.000Z');
  const autumn=buildDeviceReminderSchedule(snapshot({preferences,reminders:[{...base,localTimes:['01:30']}]}),new Date('2026-11-01T00:00:00Z'));
  assert.equal(autumn.occurrences[0]?.fireAt,'2026-11-01T05:30:00.000Z');
  assert.equal(autumn.occurrences.filter(item=>item.occurrenceKey==='2026-11-01/01:30').length,1);
});
