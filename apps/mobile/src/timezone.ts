import type {Checkin} from '@reeknee/contracts';

export function isTimezone(value:string):boolean {
  if(!value.trim()||value.length>100)return false;
  try{new Intl.DateTimeFormat('en',{timeZone:value.trim()});return true;}catch{return false;}
}
/** Only a creation hint; the server ignores it for an existing account. */
export function detectedTimezone(resolve=()=>Intl.DateTimeFormat().resolvedOptions().timeZone):string {
  try{const value=resolve();return typeof value==='string'&&isTimezone(value)?value.trim():'UTC';}catch{return 'UTC';}
}
export function localDateAt(timezone:string,at=new Date()):string {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);
  const part=(name:string)=>parts.find(value=>value.type===name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
/** Evaluate at the tap, so a snapshot from before local midnight cannot backdate a check-in. */
export function currentCheckinPayload(checkins:Checkin[],target:{targetType:'task'|'reminder';targetId:string;timezone:string;slot?:string},at=new Date()) {
  const localDate=localDateAt(target.timezone,at);
  const completed=checkins.some(check=>check.targetType===target.targetType&&check.targetId===target.targetId&&check.localDate===localDate&&check.slot===target.slot&&check.completed);
  return {targetType:target.targetType,targetId:target.targetId,localDate,...(target.slot?{slot:target.slot}:{}),completed:!completed,note:''};
}
