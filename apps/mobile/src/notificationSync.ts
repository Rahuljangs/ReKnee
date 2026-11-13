import type { DeviceReminderSchedule } from '@reeknee/contracts';

export const reminderNamespace = 'reeknee.saved-reminder.v1';
export type ScheduledReminder = { identifier:string; data:Record<string,unknown> };
export type ReminderOccurrence = DeviceReminderSchedule['occurrences'][number];
export interface NotificationAdapter {
  list():Promise<ScheduledReminder[]>;
  cancel(identifier:string):Promise<void>;
  schedule(owner:string, occurrence:ReminderOccurrence):Promise<string>;
}
export function reminderFingerprint(occurrence:ReminderOccurrence) {
  return `${occurrence.id}:${occurrence.reminderVersion}:${occurrence.fireAt}`;
}
export function changesReminderSchedule(type:string){return /^(reminder\.|plan\.|checkin\.|activity\.|preferences\.)/.test(type);}
export function pendingReminderChanges(queue:Array<{kind:string;status:string;command?:{type:string}}>){
  return queue.some(item=>item.kind==='chat'?item.status==='pending':Boolean(item.command&&changesReminderSchedule(item.command.type)));
}
/** OS operations are serialized; an identity change also invalidates an in-flight schedule. */
export function createNotificationSync(adapter:NotificationAdapter, now=()=>Date.now()) {
  let generation=0;
  let tail:Promise<unknown>=Promise.resolve();
  const reconcile=(owner:string|null, schedule:DeviceReminderSchedule|null):Promise<number>=>{
    const current=++generation;
    const work=tail.catch(()=>{}).then(async()=>{
      if(current!==generation)return 0;
      const desired=owner&&schedule?schedule.occurrences.filter(v=>Number.isFinite(Date.parse(v.fireAt))&&Date.parse(v.fireAt)>now()).slice(0,60):[];
      const expected=new Map(desired.map(v=>[reminderFingerprint(v),v]));
      const existing=await adapter.list();
      const kept=new Set<string>();
      for(const item of existing){
        if(current!==generation)return 0;
        if(item.data.namespace!==reminderNamespace)continue;
        const fingerprint=String(item.data.fingerprint??'');
        if(item.data.owner===owner&&expected.has(fingerprint)&&!kept.has(fingerprint))kept.add(fingerprint);
        else await adapter.cancel(item.identifier);
      }
      for(const [fingerprint,occurrence] of expected){
        if(current!==generation)return 0;
        if(kept.has(fingerprint))continue;
        const identifier=await adapter.schedule(owner!,occurrence);
        if(current!==generation){await adapter.cancel(identifier);return 0;}
        kept.add(fingerprint);
      }
      return kept.size;
    });
    tail=work;
    return work;
  };
  return {reconcile,cancel:()=>reconcile(null,null)};
}
