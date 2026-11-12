import type { Checkin, ProgressSummary, Reminder } from '@reeknee/contracts';

const formatters=new Map<string,Intl.DateTimeFormat>();
function formatter(timezone:string) {
  let value=formatters.get(timezone);
  if(!value){value=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});formatters.set(timezone,value);}
  return value;
}
function parts(date:Date,timezone:string) {
  const result:Record<string,string>={};for(const item of formatter(timezone).formatToParts(date))result[item.type]=item.value;
  return {date:`${result.year}-${result.month}-${result.day}`,time:`${result.hour}:${result.minute}`};
}
export function localDate(date:Date,timezone:string):string{return parts(date,timezone).date;}
export function addDays(date:string,count:number):string {return new Date(Date.parse(`${date}T12:00:00Z`)+count*86400000).toISOString().slice(0,10);}
function localEpoch(date:string,time:string):number{return Date.parse(`${date}T${time}:00Z`);}

/** A repeated fall-back clock time fires once (the earlier instant). A missing spring-forward
 * time moves to the first valid local minute after the gap. A wholly skipped local date is omitted. */
export function localTimeInstant(date:string,time:string,timezone:string):Date|null {
  const target=localEpoch(date,time),offsets=new Set<number>();
  for(let hour=-36;hour<=36;hour+=6){const instant=target+hour*3600000;const at=parts(new Date(instant),timezone);offsets.add(localEpoch(at.date,at.time)-instant);}
  const candidates=[...offsets].map(offset=>target-offset).sort((a,b)=>a-b);
  const exact=candidates.filter(instant=>{const at=parts(new Date(instant),timezone);return at.date===date&&at.time===time;});
  if(exact.length)return new Date(exact[0]!);
  const from=Math.min(...candidates)-120*60000,to=Math.max(...candidates)+120*60000;
  for(let instant=from;instant<=to;instant+=60000){const at=parts(new Date(instant),timezone);if(at.date===date&&at.time>=time)return new Date(instant);}
  return null;
}
export interface ReminderOccurrence {dueAt:string;key:string;localDate:string;localTime:string}
export function nextReminderOccurrence(reminder:Pick<Reminder,'enabled'|'localTimes'|'weekdays'|'timezone'|'startDate'>,after:Date):ReminderOccurrence|null {
  if(!reminder.enabled)return null;
  const first=[localDate(after,reminder.timezone),reminder.startDate].sort().at(-1)!;
  for(let day=0;day<9;day++){
    const date=addDays(first,day),weekday=new Date(`${date}T12:00:00Z`).getUTCDay();
    if(!reminder.weekdays.includes(weekday))continue;
    const candidates=[...new Set(reminder.localTimes)].map(time=>({time,instant:localTimeInstant(date,time,reminder.timezone)})).filter(item=>item.instant&&item.instant.getTime()>after.getTime()).sort((a,b)=>a.instant!.getTime()-b.instant!.getTime());
    if(candidates[0])return {dueAt:candidates[0].instant!.toISOString(),key:`${date}/${candidates[0].time}`,localDate:date,localTime:candidates[0].time};
  }
  return null;
}
export function buildProgress(checkins:Checkin[],timezone:string,now=new Date()):ProgressSummary {
  const today=localDate(now,timezone),counts=new Map<string,{date:string;completed:number;total:number}>();
  for(const checkin of checkins){
    let displayDate=checkin.localDate;
    if(checkin.timezone!==timezone){
      const firstLogged=new Date(checkin.createdAt);
      // Credit a current-day report at its first logging instant. Corrections retain
      // createdAt, so toggling completion later cannot move its calendar contribution.
      if(Number.isFinite(firstLogged.getTime())&&localDate(firstLogged,checkin.timezone)===checkin.localDate)displayDate=localDate(firstLogged,timezone);
      else {
        // Intentional backdated entries keep their source-day meaning, projected
        // from their chosen slot (or local noon when no slot was recorded).
        const occurrence=localTimeInstant(checkin.localDate,checkin.slot??'12:00',checkin.timezone);
        if(occurrence)displayDate=localDate(occurrence,timezone);
      }
    }
    if(displayDate>today)continue;const day=counts.get(displayDate)??{date:displayDate,completed:0,total:0};day.total++;if(checkin.completed)day.completed++;counts.set(day.date,day);
  }
  const active=[...counts.values()].filter(day=>day.completed>0).map(day=>day.date).sort();
  let longestStreak=0,running=0,previous='';for(const date of active){running=previous&&addDays(previous,1)===date?running+1:1;longestStreak=Math.max(longestStreak,running);previous=date;}
  const activeSet=new Set(active);let currentStreak=0,cursor=activeSet.has(today)?today:addDays(today,-1);while(activeSet.has(cursor)){currentStreak++;cursor=addDays(cursor,-1);}
  const days=Array.from({length:366},(_,index)=>{const date=addDays(today,index-365);return counts.get(date)??{date,completed:0,total:0};});
  return {timezone,today,days,currentStreak,longestStreak,totalCompleted:[...counts.values()].reduce((sum,day)=>sum+day.completed,0),activeDays:active.length};
}
