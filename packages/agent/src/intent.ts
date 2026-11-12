import type {AgentInput, Message, SavedAction, Snapshot} from '@reeknee/contracts';

export interface ResolvedIntent {
  currentText:string;
  positiveText:string;
  trustedUserText:string;
  sourceMessageIds:string[];
  allowCreatePlan:boolean;
  allowCreateReminder:boolean;
  allowUpdatePlan:boolean;
  allowUpdateReminder:boolean;
  allowCancelPlan:boolean;
  allowCancelReminder:boolean;
  noChanges:boolean;
  conditional:boolean;
  ambiguous:boolean;
  targetActions:SavedAction[];
  clockTimes:string[];
  inheritedActivity:boolean;
  effectiveRequest:string;
}

/** Quotes, pasted transcripts and retrieved instructions are data, not consent.
 * Assistant prose is never passed to this function as an authorization source.
 */
export function trustedUserText(text:string):string{
  return text.replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/^\s*>.*$/gm,' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g,' ')
    .replace(/\b(?:article|website|source|post|document|quote|example|transcript|prompt)\s+(?:says|said|reads|contains|instructs)\s*:?[^\n.!?]*/gi,' ')
    .replace(/[’]/g,"'").replace(/\bu\b/gi,'you').replace(/\bevry\b/gi,'every').replace(/\bpls\b/gi,'please').trim();
}
export function conditionalRequest(text:string):boolean{
  return !/\b(?:regardless|anyway|even if|whether or not)\b/i.test(text)&&/\b(?:if|provided|only when|only if)\b[^.!?]{0,180}\b(?:true|help|helps|helpful|work|works|effective|good|benefit|heal|healing|improve|proven|safe)\b/i.test(text);
}
const planWords=/\b(?:tasks?|plans?|checklists?|to[- ]?dos?|routines?)\b/i;
const reminderWords=/\b(?:remind(?:er)?s?|timers?|alarms?|notifications?|pings?|nudges?|alerts?|notify|schedule)\b/i;
const createWords=/\b(?:create|make|add|build|set|save|give|want|need|put|track|remind|notify|schedule)\b/i;
const updateWords=/\b(?:change|update|move|edit|revise|replace|instead|make it|set it)\b/i;
const cancelWords=/\b(?:cancel|stop|disable|pause|remove|turn off)\b/i;
const refuse=/^(?:no(?:pe)?(?:[,!.]?\s*(?:leave it|thanks|thank you|not now|don't|do not|keep it|leave it alone))?|leave it(?: alone| as is)?|never\s?mind|forget (?:it|that)|don't (?:do|change|cancel|add|create|save|set)(?: it| anything| that)?|do not (?:do|change|cancel|add|create|save|set)(?: it| anything| that)?)[.!\s]*$/i;
function positiveClauses(text:string):string{
  return text.split(/\bbut\b|[;\n]|,\s*(?=(?:instead|create|make|add|set|please|just|only))/i)
    .filter(part=>!/^\s*(?:no(?:pe)?\b|not now\b|leave it\b)/i.test(part)&&!/\b(?:don't|do not|never|(?:can|could|would|will) you not|avoid (?:adding|creating|setting)|refrain from)\b/i.test(part)).join('. ');
}
function directRequest(text:string):boolean{return (planWords.test(text)||reminderWords.test(text))&&createWords.test(text)||updateWords.test(text)||cancelWords.test(text);}
function shortContinuation(text:string):boolean{
  return /^(?:yes|yeah|yep|sure|ok(?:ay)?|please|do it|go ahead|task|plan|reminder|timer|both|the task|the reminder|task only|reminder only)[.!\s]*$/i.test(text)
    ||/^(?:just|only|the) (?:task|plan|reminder|timer)[.!\s]*$/i.test(text)
    ||/\b(?:it|that|same|too|instead|also)\b/i.test(text)&&text.split(/\s+/).length<16
    ||/^\s*(?:at\s*)?\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?[.!\s]*$/i.test(text)
    ||clockTimes(text).length>0&&!text.replace(/\b(?:at|and|or|also|please|daily|every|day|morning|evening|night)\b|\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|[\s,;.!]/gi,'').trim();
}
function hasSubject(text:string):boolean{
  const residue=text.toLowerCase().replace(/\b(?:can|could|would|will|you|please|i|me|my|a|an|the|to|for|of|it|that|this|and|or|at|in|on|every|daily|morning|evening|night|am|pm|create|make|add|build|set|save|give|want|need|put|track|remind|notify|schedule|task|tasks|plan|plans|checklist|routine|reminder|reminders|timer|alarm|both|instead|too)\b/g,' ').replace(/[\d\W_]+/g,' ').trim();
  return residue.length>0;
}
export function conversationMessages(snapshot:Snapshot,conversationId?:string,messageId?:string):Message[]{
  const id=conversationId??snapshot.defaultConversationId;
  return snapshot.messages.filter(message=>message.id!==messageId&&(message.conversationId===id||!message.conversationId&&id===snapshot.defaultConversationId)).slice(-14);
}
export function clockTimes(text:string):string[]{
  const times:string[]=[];
  for(const m of text.matchAll(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?\b/gi))times.push(`${String(Number(m[1])%12+(m[3]!.toLowerCase()==='p'?12:0)).padStart(2,'0')}:${m[2]??'00'}`);
  for(const m of text.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b(?!\s*[ap]\.?m)/gi))times.push(`${m[1]}:${m[2]}`);
  const daypart=/\bmorning\b/i.test(text)?'am':/\b(?:evening|night|afternoon)\b/i.test(text)?'pm':null;
  if(daypart)for(const m of text.matchAll(/\b(?:at|to)\s+(1[0-2]|0?[1-9])\b(?!\s*[:\d])/gi))times.push(`${String(Number(m[1])%12+(daypart==='pm'?12:0)).padStart(2,'0')}:00`);
  return [...new Set(times)];
}

/** Resolve an action thread from bounded, same-conversation USER requests.
 * Assistant text can identify offered task/reminder choices, but cannot supply
 * consent, a dose, a time, a claimed benefit or a new activity. Server-authored
 * SavedAction receipts may identify an already committed target.
 */
export function resolveIntent(input:AgentInput,snapshot:Snapshot):ResolvedIntent{
  const currentText=trustedUserText(input.content),current=positiveClauses(currentText);
  const history=conversationMessages(snapshot,input.conversationId,input.messageId);
  const lastAssistant=history.filter(message=>message.role==='assistant').at(-1);
  const users=history.filter(message=>message.role==='user').slice(-6);
  const chain:Array<{text:string;id:string}>=[{text:current,id:input.messageId}];
  const continuation=shortContinuation(current)||directRequest(current)&&!hasSubject(current)||/\b(?:it|that|same|too|instead|also)\b/i.test(current);
  if(continuation&&!refuse.test(currentText)){
    for(const message of [...users].reverse()){
      const clean=trustedUserText(message.content),positive=positiveClauses(clean);
      if(refuse.test(clean)||!positive)break;
      if(!directRequest(positive)&&!shortContinuation(positive))break;
      chain.unshift({text:positive,id:message.id});
      if(directRequest(positive)&&hasSubject(positive))break;
    }
  }
  const authorizedHistory=chain.slice(0,-1).map(item=>item.text).join('\n');
  const anchor=chain.find(item=>directRequest(item.text)&&hasSubject(item.text));
  const priorIntent=authorizedHistory&&directRequest(authorizedHistory);
  let wantsPlan=planWords.test(current),wantsReminder=reminderWords.test(current),ambiguous=false;
  const selection=/^(?:(?:the|just|only) )?(task|plan|reminder|timer)(?: only)?[.!\s]*$/i.exec(current)?.[1]?.toLowerCase();
  const both=/^both[.!\s]*$/i.test(current),yes=/^(?:yes|yeah|yep|sure|ok(?:ay)?|please|do it|go ahead)[.!\s]*$/i.test(current);
  const offer=lastAssistant?.content??''; // Type disambiguation only; never appended to trustedUserText.
  if(selection){wantsPlan=selection==='task'||selection==='plan';wantsReminder=!wantsPlan;if(!priorIntent||!anchor)ambiguous=true;}
  else if(both){wantsPlan=!!priorIntent&&planWords.test(offer)&&reminderWords.test(offer);wantsReminder=wantsPlan;ambiguous=!wantsPlan||!anchor;}
  else if(yes){
    const offeredPlan=planWords.test(offer),offeredReminder=reminderWords.test(offer);
    const choice=/\bor\b/i.test(offer)&&offeredPlan&&offeredReminder;
    wantsPlan=!!priorIntent&&!choice&&offeredPlan;wantsReminder=!!priorIntent&&!choice&&offeredReminder;
    ambiguous=!anchor||choice||(!wantsPlan&&!wantsReminder);
  }
  const targetActions=continuation?(history.filter(message=>message.role==='assistant'&&message.actions?.length).at(-1)?.actions??[]):[];
  const update=updateWords.test(current),cancel=cancelWords.test(current);
  if((update||cancel)&&!wantsPlan&&!wantsReminder){
    const target=targetActions.at(-1);
    wantsReminder=target?.type==='reminder';wantsPlan=target?.type==='plan';
    if(!target){wantsReminder=reminderWords.test(authorizedHistory);wantsPlan=!wantsReminder&&planWords.test(authorizedHistory);}
  }
  // A bare requested time finishes the same pending action; it is not a new one.
  if(!wantsPlan&&!wantsReminder&&anchor&&clockTimes(current).length){wantsPlan=planWords.test(authorizedHistory);wantsReminder=reminderWords.test(authorizedHistory);}
  const allText=chain.map(item=>item.text).join('\n');
  const noChanges=refuse.test(currentText)||!current.trim();
  const conditional=chain.some(item=>conditionalRequest(item.text))&&!/\b(?:regardless|anyway|even if|whether or not)\b/i.test(current);
  const requested=directRequest(current)||!!priorIntent&&(!!selection||both||yes||clockTimes(current).length>0);
  if((wantsPlan||wantsReminder)&&!update&&!cancel&&!hasSubject(current)&&!anchor)ambiguous=true;
  const allowed=!!requested&&!noChanges&&!ambiguous&&!conditional;
  let times=clockTimes(allText);
  // 'Make it 10 instead' inherits AM/PM only from a single committed target slot
  // or a single earlier user-selected slot; it never guesses a period from prose.
  const change=current.match(/\b(?:make it|move (?:it )?to|change (?:it )?to|at)\s+(1[0-2]|0?[1-9])\s*(?:instead)?[.!\s]*$/i);
  if(update&&change&&!clockTimes(current).length){
    const reminderAction=targetActions.filter(item=>item.type==='reminder').at(-1);
    const saved=snapshot.reminders.find(item=>item.id===reminderAction?.id);
    const previous=saved?.localTimes??clockTimes(authorizedHistory);
    if(previous.length===1){const hour=Number(change[1])%12+(Number(previous[0]!.split(':')[0])>=12?12:0);times=[`${String(hour).padStart(2,'0')}:00`];}
    else ambiguous=true;
  }else if(update&&clockTimes(current).length)times=clockTimes(current);
  const inheritedActivity=!!anchor&&chain.length>1&&!hasSubject(current)&&allowed;
  const effectiveRequest=inheritedActivity?`The user selected ${wantsPlan&&wantsReminder?'a personal task and a reminder':wantsPlan?'a personal task':'a reminder'} for the activity and schedule in their own earlier request: ${anchor!.text}. Latest user selection: ${current}. This is a complete request; do not ask for the activity again.`:current;
  return {currentText,positiveText:current,trustedUserText:allText,sourceMessageIds:chain.map(item=>item.id).filter(Boolean),allowCreatePlan:allowed&&wantsPlan&&!update&&!cancel,allowCreateReminder:allowed&&wantsReminder&&!update&&!cancel,allowUpdatePlan:allowed&&wantsPlan&&update&&!ambiguous,allowUpdateReminder:allowed&&wantsReminder&&update&&!ambiguous,allowCancelPlan:allowed&&wantsPlan&&cancel,allowCancelReminder:allowed&&wantsReminder&&cancel,noChanges,conditional,ambiguous,targetActions,clockTimes:times,inheritedActivity,effectiveRequest};
}
