import type { Preferences } from '@reeknee/contracts';
import { DomainError } from './errors.ts';

function quietAt(date:Date,prefs:Preferences):boolean {
  if(prefs.quietStart===prefs.quietEnd)return false;
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:prefs.timezone,hour:'2-digit',hourCycle:'h23'}).format(date));
  return prefs.quietStart<prefs.quietEnd ? hour>=prefs.quietStart&&hour<prefs.quietEnd : hour>=prefs.quietStart||hour<prefs.quietEnd;
}

// Search UTC minutes so half-hour timezones and daylight-saving changes use the same rule.
export function nextAllowedTime(date:Date,prefs:Preferences):Date {
  if(!quietAt(date,prefs))return date;
  let candidate=new Date(Math.floor(date.getTime()/60000)*60000+60000);
  for(let i=0;i<26*60;i++,candidate=new Date(candidate.getTime()+60000))if(!quietAt(candidate,prefs))return candidate;
  throw new DomainError(422,'QUIET_HOURS','Could not find a delivery time outside quiet hours.');
}
