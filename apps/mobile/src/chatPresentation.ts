import type {Message,Reminder} from '@reeknee/contracts';
/** Suggestions belong to the most recent completed answer, never an earlier turn. */
export function conversationSuggestions(messages:Message[],hasUnfinishedTurn:boolean,initial:string[]):string[]{
 if(hasUnfinishedTurn)return [];
 const latest=messages.at(-1);
 const values=latest?(latest.role==='assistant'?latest.suggestions??[]:[]):initial;
 return [...new Set(values.map(value=>value.trim()).filter(Boolean))].slice(0,4);
}

export function reminderNextOccurrence(reminder:Pick<Reminder,'enabled'|'nextDueAt'|'timezone'>,locale?:string){
 if(!reminder.enabled||!reminder.nextDueAt)return null;
 return new Intl.DateTimeFormat(locale,{timeZone:reminder.timezone,day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(reminder.nextDueAt));
}
