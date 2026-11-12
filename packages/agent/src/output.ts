import type { Snapshot, SavedAction } from '@reeknee/contracts';

const hiddenStarts=['<suggestions>','<think>','[resource:','[source:'];
/** Streaming presentation transform only. Never invents delays or exposes model reasoning.
 * Holds incomplete metadata/citation prefixes across arbitrary SSE chunk boundaries.
 */
export function createVisibleStream(onDelta?:(text:string)=>void){
  let raw='',emitted='';
  return {
    push(delta:string){
      raw+=delta;
      let end=raw.length;
      for(const start of ['<suggestions>','<think>']){const index=raw.indexOf(start);if(index>=0)end=Math.min(end,index);}
      for(const start of hiddenStarts)for(let n=1;n<start.length;n++)if(raw.endsWith(start.slice(0,n)))end=Math.min(end,raw.length-n);
      const citationStart=Math.max(raw.lastIndexOf('[resource:'),raw.lastIndexOf('[source:'));
      if(citationStart>=0&&raw.indexOf(']',citationStart)<0)end=Math.min(end,citationStart);
      const visible=raw.slice(0,end).replace(/\[(?:source|resource):[^\]]*\]/g,'');
      if(visible.startsWith(emitted)){const next=visible.slice(emitted.length);if(next)onDelta?.(next);emitted=visible;}
    },
  };
}

/** Confirm action claims before displaying a sentence, not after the user has
 * read an optimistic plan. This is still live provider streaming: bounded text
 * segments are released as received, without replay/typewriter delays.
 */
export function createGroundedStream(options:{onDelta?:(text:string)=>void;actions:SavedAction[];confirmedWrites:number;fallback:string;allowedUrls?:string[];nextDueLabels?:string[]}){
  let pending='',visible='',replaced=false;
  const emit=(text:string)=>{const part=text.slice(0,Math.max(0,12000-visible.length));if(part){visible+=part;options.onDelta?.(part);}};
  const accept=(segment:string,split=true):void=>{
    if(split){const clauses=segment.split(/(\s+(?:but|however|whereas|while|yet)\s+|;\s*)/i);if(clauses.length>1){for(const clause of clauses)accept(clause,false);return;}}
    // Only a delivery predicate identifies a next-due date. Creation, editing
    // and historical dates must retain their original meaning. Replace that
    // one date phrase, never every relative date elsewhere in the sentence.
    const deliveryDate=/\b((?:(?:next|first)\s+)?(?:alert|reminder|notification|ping)\s+(?:is(?:\s+(?:due|scheduled|set)(?:\s+for)?)?|will be|(?:will\s+)?(?:fire|appear|arrive|start)s?)(?:\s+(?:on|at|for))?\s+)(?:today|tomorrow|yesterday)(?: morning| afternoon| evening| night)?\b(?:,\s*)?/i.exec(segment);
    if(options.nextDueLabels?.length&&deliveryDate){
      const following=segment.slice(deliveryDate.index+deliveryDate[0].length);
      const alreadyAbsolute=/^\s*(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?|January|February|March|April|May|June|July|August|September|October|November|December)\b/i.test(following);
      const label=options.nextDueLabels.length===1?options.nextDueLabels[0]!:'the next saved scheduled time';
      segment=segment.slice(0,deliveryDate.index)+deliveryDate[1]+(alreadyAbsolute?'':label)+following;
    }
    const urls=new Set(options.allowedUrls??[]);
    segment=segment.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,(raw,label:string,url:string)=>urls.has(url)?raw:`${label} (unverified link omitted)`);
    segment=segment.replace(/https?:\/\/[^\s)\]<>]+/g,raw=>{const url=raw.replace(/[.,!?;:]+$/,'');return urls.has(url)?raw:`(unverified link omitted)${raw.slice(url.length)}`;});
    const negated=/\b(?:not|couldn't|could not|haven't|have not|wasn't|was not|weren't|were not|unable|didn't|did not)\b/i.test(segment);
    const claims=!negated&&(/\b(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just |successfully |now )?(?:created|saved|scheduled|updated|logged|bookmarked|cancelled|canceled|set up|set your|added)\b/i.test(segment)||/^\s*(?:done\b|all (?:\w+ )?(?:set|done|saved)\b|both (?:are |have been )?(?:set|saved|created)\b)/i.test(segment)||/\b(?:plan|task|reminder|timer|schedule|check-in)\b[^.!?\n]{0,60}\b(?:is|was|has been|are|were)\s+(?:now )?(?:saved|created|scheduled|updated|set|added)\b/i.test(segment));
    const types=[...new Set((segment.match(/\b(?:plan|task|reminder|timer|concern|check-in|bookmark)s?\b/gi)??[]).map(type=>/task|plan/i.test(type)?'plan':/reminder|timer/i.test(type)?'reminder':/check-in/i.test(type)?'checkin':type.toLowerCase().replace(/s$/,'')))];
    const countWord=segment.match(/\ball (one|two|three|four|five|six|\d+)\b/i)?.[1]?.toLowerCase();
    const count=countWord?(({one:1,two:2,three:3,four:4,five:5,six:6} as Record<string,number>)[countWord]??Number(countWord)):0;
    const unconfirmed=claims&&(!options.confirmedWrites||types.some(type=>!options.actions.some(action=>action.type===type))||count>options.actions.length||/\b(?:both|all (?:the |your )?(?:changes|actions|updates))\b/i.test(segment)&&options.actions.length<2);
    // One successful reminder does not prove that another requested reminder
    // succeeded. Preserve explicit partial failures, including the same type.
    const differentItem=/\b(?:another|other|second|third|fourth|remaining|additional|different|unconfirmed|unsaved)\b/i.test(segment);
    const contradicts=!differentItem&&options.actions.length>0&&types.some(type=>options.actions.some(action=>action.type===type))&&/\b(?:not sure|unclear|couldn't|could not|didn't|did not|haven't|have not|hasn't|has not|not been|need (?:a |the )?(?:clearer|explicit|specific)|what (?:task|reminder) (?:means|you mean)|which (?:task|reminder) (?:to|should))\b/i.test(segment);
    const unsafe=/\b(?:your|the) graft (?:is|looks|seems) (?:definitely |completely |perfectly )?(?:intact|fine|healthy|healed|safe|strong|undamaged)\b|\byou (?:are cleared|can safely|are safe) to (?:run|jump|return to sport)\b/i.test(segment);
    if(unconfirmed||contradicts||unsafe){if(!replaced){emit(unsafe?'I cannot assess graft integrity or clear activity through chat. ':`${options.fallback} `);replaced=true;}return;}
    emit(segment);
  };
  return {
    push(text:string){pending+=text;while(true){const match=[...pending.matchAll(/[.!?](?=\s|$)|\n\n/g)].find(match=>!(/https?:\/\/[^\s]+$/.test(pending.slice(0,match.index!+match[0].length))&&match.index!+match[0].length===pending.length));if(!match)break;const end=match.index!+match[0].length;accept(pending.slice(0,end));pending=pending.slice(end);}if(pending.length>1500&&!/https?:\/\/[^\s]*$/.test(pending)){accept(pending);pending='';}},
    finish(){if(pending){accept(pending);pending='';}return visible;},
    get content(){return visible;},
    get corrected(){return replaced;},
  };
}

export function parseAssistantOutput(raw:string):{content:string;suggestions:string[]}{
  const marker=raw.indexOf('<suggestions>');
  const content=(marker<0?raw:raw.slice(0,marker)).replace(/<think>[\s\S]*?(?:<\/think>|$)/g,'').trim();
  let suggestions:string[]=[];
  if(marker>=0){
    const data=raw.slice(marker+13).split('</suggestions>')[0]!.trim();
    try{const value:unknown=JSON.parse(data);if(Array.isArray(value))suggestions=[...new Set(value.filter((v):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=160).map(v=>v.trim()))].slice(0,4);}catch{/* Safe contextual fallback below; malformed metadata is never shown. */}
  }
  return {content,suggestions};
}

export function contextualSuggestions(snapshot:Snapshot,content='',conversationId?:string):string[]{
  const lower=content.toLowerCase();
  if(/seed|nutrition|food|supplement|protein/.test(lower))return ['What does the research actually show?','Help me track a food I choose','What should I ask a dietitian?'];
  if(/graft|ligament|healing/.test(lower))return ['Explain the evidence in simple terms','Help me prepare questions for my physiotherapist','Create a learning checklist'];
  if(/remind|schedule|routine/.test(lower))return ['Show my reminder schedule','Help me change a reminder','Show today’s check-ins'];
  if(/pain|swelling|concern/.test(lower))return ['Show my open concerns','Help me record a change','Prepare questions for my care team'];
  if(/plan|check.in|completed|progress/.test(lower))return ['Show my active plans','Log today’s progress','Help me adjust a personal plan'];
  const messages=snapshot.messages.filter(item=>!conversationId||item.conversationId===conversationId);
  const saved=messages.filter(item=>item.role==='assistant'&&item.suggestions?.length).at(-1)?.suggestions;
  if(saved?.length&&content)return saved.slice(0,4);
  // Fresh chat keeps a fresh greeting while offering optional interests from
  // prior history; no claim that an old symptom is still present is made here.
  const suggestions=['I’d like to talk about how I’m feeling'];
  if(snapshot.plans.some(plan=>plan.status==='active'))suggestions.push('Help me check in on my plans');
  else if((snapshot.reminders??[]).some(item=>item.enabled))suggestions.push('Show what I’m tracking today');
  else suggestions.push('Help me create a personal plan');
  const interests=snapshot.messages.filter(item=>item.role==='user').slice(-30).map(item=>item.content).join(' ').toLowerCase();
  if(/food|seed|fruit|nutrition|supplement|protein|apple|muskmell?on/.test(interests))suggestions.push('Explore food and recovery research');
  else if(/exercise|walk|running|sport|physio/.test(interests))suggestions.push('Help me organize questions about my routine');
  else if(/sleep|lonely|anxious|worried|stress/.test(interests))suggestions.push('Talk through what’s on my mind');
  else suggestions.push('Teach me something about my knee');
  if(snapshot.messages.some(item=>item.bookmarked))suggestions.push('Revisit something I bookmarked');
  return suggestions.slice(0,4);
}
