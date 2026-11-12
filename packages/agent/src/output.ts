import type { Snapshot } from '@reeknee/contracts';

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
