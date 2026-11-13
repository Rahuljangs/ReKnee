import type { DeviceReminderSchedule, Snapshot } from '@reeknee/contracts';
import { nextReminderOccurrence } from './recurrence.ts';
import { nextAllowedTime } from './quietHours.ts';

/** A bounded, disposable projection for OS-local notifications. It does not mark
 * server reminders delivered or include health information in lock-screen text. */
export function buildDeviceReminderSchedule(snapshot:Snapshot,now=new Date()):DeviceReminderSchedule {
  const horizon=new Date(now.getTime()+14*86400000);
  const candidates:DeviceReminderSchedule['occurrences']=[];
  for(const reminder of snapshot.reminders){
    if(!reminder.enabled)continue;
    if(reminder.planId){
      const plan=snapshot.plans.find(item=>item.id===reminder.planId);
      if(!plan||plan.status!=='active'||plan.kind==='clinician_routine'||(reminder.taskId&&!plan.tasks.some(task=>task.id===reminder.taskId)))continue;
    }
    // Include yesterday's occurrence when quiet hours move it into the future.
    let cursor=new Date(now.getTime()-24*3600000);
    const deliveryTimes=new Set<string>();
    for(let count=0;count<400;count++){
      const occurrence=nextReminderOccurrence(reminder,cursor);
      if(!occurrence)break;
      const due=new Date(occurrence.dueAt);
      if(due>=horizon)break;
      cursor=due;
      if(reminder.nextOccurrenceKey&&occurrence.key<reminder.nextOccurrenceKey)continue;
      if(snapshot.checkins.some(checkin=>checkin.completed&&checkin.localDate===occurrence.localDate&&(!checkin.slot||checkin.slot===occurrence.localTime)&&(
        (checkin.targetType==='reminder'&&checkin.targetId===reminder.id)||
        (checkin.targetType==='task'&&checkin.targetId===reminder.taskId)
      )))continue;
      const allowed=nextAllowedTime(due,snapshot.preferences),fireAt=allowed.toISOString();
      if(!reminder.nextOccurrenceKey&&due<=now&&reminder.nextDueAt&&new Date(reminder.nextDueAt)>allowed)continue;
      if(allowed<=now||allowed>=horizon||deliveryTimes.has(fireAt))continue;
      deliveryTimes.add(fireAt);
      candidates.push({
        id:`reeknee:${reminder.id}:${reminder.version}:${occurrence.key}`,reminderId:reminder.id,
        reminderVersion:reminder.version,occurrenceKey:occurrence.key,fireAt,
        title:'ReeKnee reminder',body:'A saved reminder is ready. Open ReeKnee to check in.',
      });
    }
  }
  candidates.sort((a,b)=>a.fireAt.localeCompare(b.fireAt)||a.id.localeCompare(b.id));
  // This is an exclusive coverage boundary. When capped, the phone must not claim
  // a full fortnight of reminders has been scheduled.
  return {revision:snapshot.revision,generatedAt:now.toISOString(),validUntil:candidates[60]?.fireAt??horizon.toISOString(),occurrences:candidates.slice(0,60)};
}
