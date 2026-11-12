import type { AgentInput, Concern, Snapshot } from '@reeknee/contracts';
import { searchResources } from './context.js';
import type { Completion } from './provider.js';
import { conditionalHealthRequest, statedSide, userReportsResolution } from './tools.js';
import type { ToolReply } from './tools.js';

type Action = { name: string; args: (snapshot: Snapshot, results: ToolReply[]) => Record<string, unknown> };
export interface DemoSession { next(snapshot: Snapshot, results: ToolReply[]): Completion }

function chooseConcern(snapshot: Snapshot, text: string): Concern | undefined {
  let concerns = snapshot.concerns.filter(concern => concern.status !== 'user_reports_resolved');
  const side = statedSide(text);
  const region = text.match(/\b(knee|calf|ankle|thigh|shin)\b/i)?.[1]?.toLowerCase();
  if (side === 'left' || side === 'right') concerns = concerns.filter(concern => concern.side === side);
  if (region) concerns = concerns.filter(concern => concern.bodyRegion.toLowerCase().includes(region));
  return concerns.length === 1 ? concerns[0] : undefined;
}

function memoryAnswer(snapshot: Snapshot): string {
  const lines: string[] = [];
  if (snapshot.profile.side !== 'unspecified') lines.push(`Your saved profile lists ${snapshot.profile.side}-side surgery${snapshot.profile.surgeryDate ? ` on ${snapshot.profile.surgeryDate}` : ''}.`);
  else lines.push('Your surgery side is not specified in the saved profile.');
  for (const concern of snapshot.concerns.slice(-5)) {
    const state = concern.status === 'user_reports_resolved' ? 'you reported it resolved' : 'still open for follow-up';
    lines.push(`${concern.title} (${concern.side === 'unspecified' ? 'side not specified' : concern.side}): ${state}. Your latest saved report: “${concern.details.slice(0, 180)}”`);
  }
  if (!snapshot.concerns.length) lines.push('There are no saved concerns yet. Tell me what you want to keep track of.');
  for (const plan of snapshot.plans.filter(plan => plan.status === 'active').slice(0, 2)) {
    const latest = new Map<string, boolean>();
    for (const log of snapshot.logs.filter(log => log.planId === plan.id)) latest.set(log.taskId, log.completed);
    const done = plan.tasks.filter(task => latest.get(task.id)).length;
    lines.push(`Your plan “${plan.title}” has ${done} of ${plan.tasks.length} tasks marked complete.`);
  }
  lines.push('These are your current saved records, not a medical assessment. You can correct them at any time.');
  return lines.join('\n\n');
}

function reminderTime(text: string, snapshot: Snapshot): string | undefined {
  const relative = text.match(/\bin\s+(\d{1,3})\s+(minute|hour|day)s?\b/i);
  if (relative) {
    const scale = relative[2]!.toLowerCase() === 'minute' ? 60_000 : relative[2]!.toLowerCase() === 'hour' ? 3600_000 : 86400_000;
    return new Date(Date.parse(snapshot.serverTime) + Number(relative[1]) * scale).toISOString();
  }
  if (/\btomorrow\b/i.test(text) && !/\b(?:at|am|pm|morning|evening)\b|\d[:.]\d/.test(text)) return new Date(Date.parse(snapshot.serverTime) + 86400_000).toISOString();
  return undefined;
}
function localClockTimes(text:string):string[]{
  const times:string[]=[];
  for(const match of text.matchAll(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?\b/gi)){
    const hour=Number(match[1])%12+(match[3]!.toLowerCase()==='p'?12:0);times.push(`${String(hour).padStart(2,'0')}:${match[2]??'00'}`);
  }
  for(const match of text.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b(?!\s*[ap]\.?m)/gi))times.push(`${match[1]}:${match[2]}`);
  return [...new Set(times)].sort();
}

/** Narrow, conservative escalation examples; not a diagnostic or exhaustive triage system. */
export function urgentResponse(text: string): string | undefined {
  const positive = text.toLowerCase().replace(/\b(?:no|without|not having|don'?t have|do not have)\s+(?:any\s+)?(?:chest pain|shortness of breath|trouble breathing)\b/g, '');
  if (/\b(?:chest pain|shortness of breath|trouble breathing|can'?t breathe|cannot breathe|coughing (?:up )?blood)\b/.test(positive)) {
    return 'If you are experiencing chest pain, trouble breathing or coughing blood, seek emergency medical help now. Do not wait for a chat response or a scheduled check-in. This app cannot assess an emergency.';
  }
  if (/\bcalf\b/.test(positive) && /\b(?:swollen|swelling)\b/.test(positive) && /\b(?:red|warm|hot|pain|painful)\b/.test(positive)) {
    return 'New calf swelling with pain, warmth or redness after surgery needs prompt in-person medical assessment. Contact your surgical team or an urgent medical service now. If you also have chest pain or trouble breathing, seek emergency help. This app cannot determine the cause.';
  }
  return undefined;
}

export function createDemoSession(input: AgentInput, starting: Snapshot): DemoSession {
  const text = input.content.trim();
  const lower = text.toLowerCase();
  const actions: Action[] = [];
  let respond: (snapshot: Snapshot, results: ToolReply[]) => string;
  const literal = (value: string) => () => value;
  const active = starting.concerns.filter(concern => concern.status !== 'user_reports_resolved');
  const side = statedSide(text);
  const existing = chooseConcern(starting, text);
  const wantsReminder = /\b(?:remind(?:er)?s?|check.?ins?|follow.?ups?|ping me|check (?:on|with) me)\b/i.test(text);
  const wantsCancel = wantsReminder && /\b(?:cancel|stop|remove|don'?t|do not)\b/i.test(text);
  const wantsResources = /\b(?:resources?|articles?|videos?|youtube|sources?|blogs?|read about|learn about|explain)\b/i.test(text);
  const wantsPlan = /\bplan\b|learning checklist/i.test(text) && /\b(?:make|create|build|give|want|need|can|could|please)\b/i.test(text);
  const wantsCorrection = /\b(?:actually|correction|i meant|i mean|not (?:my |the )?(?:left|right)|change.*side)\b/i.test(text) && (side === 'left' || side === 'right');
  const isSymptom = /\b(?:pain|hurts?|aching|ache|sore|swelling|swollen|stiff|stiffness|worried|worry|anxious)\b/i.test(text);
  const isPersonal = /\b(?:i|i'm|my|it|still|again)\b/i.test(text);

  if((wantsPlan||wantsReminder)&&conditionalHealthRequest(text)){
    respond=literal('This scripted demo cannot verify that health claim, so I have not created the conditional plan or reminder. If you choose to track it as your own habit regardless, say so and include the times you want. The live AI mode can check published sources.');
  } else if((wantsPlan||wantsReminder)&&!wantsCancel&&/\b(?:personal|my chosen|i choose|food|seeds?|supplements?|vitamins?|water|meal|protein)\b/i.test(text)&&!/\b(?:learning|education|reading)\b/i.test(text)){
    const category=/supplement|vitamin/i.test(text)?'supplement':/food|seed|meal|protein/i.test(text)?'nutrition':/exercise|walk/i.test(text)?'exercise':'general';
    if(wantsPlan)actions.push({name:'create_personal_plan',args:()=>({title:'My chosen personal routine',category,tasks:[{title:'Track my chosen routine',detail:text.slice(0,3000)}]})});
    const times=localClockTimes(text);
    if(wantsReminder&&times.length&&/\b(?:daily|every day)\b/i.test(text))actions.push({name:'create_reminder',args:snapshot=>({title:'My chosen routine',detail:text.slice(0,3000),localTimes:times,weekdays:[0,1,2,3,4,5,6],timezone:snapshot.preferences.timezone,startDate:new Intl.DateTimeFormat('en-CA',{timeZone:snapshot.preferences.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(snapshot.serverTime)),enabled:true})});
    respond=literal(`${wantsPlan?'I saved your personal tracking plan. ':''}${wantsReminder?(times.length&&/\b(?:daily|every day)\b/i.test(text)?`I set the daily reminder for ${times.join(' and ')} in ${starting.preferences.timezone}. `:'Which exact clock times and days would you like for the reminder? '):''}This records your chosen habit; it does not claim a treatment benefit. This is the scripted demo.`);
  } else if (side === 'ambiguous' && (isSymptom || wantsCorrection)) {
    respond = literal('You mentioned both left and right. Which side is this concern about? I’ll keep the existing record unchanged until that is clear.');
  } else if (/\b(?:what.*(?:remember|know|told|saved)|(?:what|which|show|list).*concerns?|show.*memory|which (?:knee|side)|my progress|how.*doing)\b/i.test(text)) {
    actions.push({ name: 'get_context', args: () => ({}) });
    respond = memoryAnswer;
  } else if (/\b(?:enable|disable|turn on|turn off|stop|allow)\b.*\b(?:follow.?ups?|reminders?|notifications?)\b/i.test(text)) {
    const enabled = !/\b(?:disable|turn off|stop)\b/i.test(text);
    actions.push({ name: 'update_preferences', args: () => ({ followupsEnabled: enabled }) });
    respond = literal(enabled ? 'Follow-ups are enabled. Tell me which concern you want a check-in for and when.' : 'Follow-ups are disabled in your preferences. They are optional; you can turn them on again in Settings.');
  } else if (/\b(?:short|shorter|brief|detailed|more detail|hindi|hinglish|gentle|direct)\b/i.test(text) && /\b(?:reply|replies|answer|answers|speak|talk|keep|be|respond|prefer)\b/i.test(text)) {
    const preferences: Record<string, unknown> = {};
    if (/\b(?:short|shorter|brief)\b/i.test(text)) preferences.responseStyle = 'brief';
    if (/\b(?:detailed|more detail)\b/i.test(text)) preferences.responseStyle = 'detailed';
    if (/\bhinglish\b/i.test(text)) preferences.language = 'hinglish';
    else if (/\bhindi\b/i.test(text)) preferences.language = 'hi';
    if (/\bgentle\b/i.test(text)) preferences.encouragement = 'gentle';
    if (/\bdirect\b/i.test(text)) preferences.encouragement = 'direct';
    actions.push({ name: 'update_preferences', args: () => preferences });
    respond = literal('I saved your communication preferences. This deterministic demo demonstrates saved preferences; full language and style adaptation requires the configured AI provider.');
  } else if (wantsCorrection) {
    // A correction can refer to the old side, so use the sole open concern when the new side does not match.
    const target = existing ?? (active.length === 1 ? active[0] : undefined);
    if (!target) respond = literal('Which saved concern should I correct? A symptom-side correction does not automatically change your recorded surgery side.');
    else {
      actions.push({ name: 'update_concern', args: snapshot => {
        const current = snapshot.concerns.find(concern => concern.id === target.id)!;
        return { concernId: current.id, expectedVersion: current.version, side, details: text, title: current.title.replace(/\b(?:left|right)\b/i, String(side)) };
      } });
      respond = literal(`I corrected that concern to the ${side} side and saved your clarification. Your surgery profile is separate and has not been changed.`);
    }
  } else if (userReportsResolution(text)) {
    if (!existing) respond = literal(active.length ? 'Which concern has resolved? I want to update the correct record.' : 'There is no open concern to close. If this refers to a new symptom, tell me which one you want recorded.');
    else {
      actions.push({ name: 'update_concern', args: snapshot => ({ concernId: existing.id, expectedVersion: snapshot.concerns.find(concern => concern.id === existing.id)!.version, status: 'user_reports_resolved', details: text }) });
      respond = literal(`I saved “${existing.title}” as resolved according to your report. That records how you feel; it does not establish graft healing or clearance for activity.`);
    }
  } else if (wantsCancel) {
    const scheduled = starting.followups.filter(followup => followup.status === 'scheduled' && (!existing || followup.concernId === existing.id));
    if (scheduled.length === 1) {
      actions.push({ name: 'cancel_followup', args: () => ({ followupId: scheduled[0]!.id }) });
      respond = literal('I cancelled that check-in. Your concern remains in your saved records.');
    } else respond = literal(scheduled.length ? 'Which scheduled check-in should I cancel? You can also choose it from your concern card.' : 'There are no matching scheduled check-ins to cancel.');
  } else if (wantsPlan) {
    if (/\b(?:exercise|workout|rehab(?:ilitation)?|running|weight.?bearing|diet|meal)\s+plan\b/i.test(text) && !/\b(?:learning|education|reading)\b/i.test(text)) {
      respond = literal('I can create a learning checklist and help you follow a plan already prescribed by your treating team. I cannot prescribe exercises, change restrictions or assess graft strength. Share what you want to understand, such as your recovery milestones or questions for your physiotherapist.');
    } else {
      const resources = searchResources(starting.resources, `${text} ACL recovery`);
      if (!resources.length) respond = literal('There are no matching references in the saved catalogue yet. I won’t invent a sourced plan. I can help you list questions for your treating team.');
      else {
        actions.push({ name: 'search_resources', args: () => ({ query: `${text.slice(0, 170)} ACL recovery` }) });
        actions.push({ name: 'create_learning_plan', args: () => ({ title: /graft/i.test(text) ? 'Understanding graft recovery: learning checklist' : 'Understanding your ACL recovery', resourceIds: resources.slice(0, 3).map(resource => resource.id) }) });
        respond = literal(`I created a learning checklist in Plans using the saved reference catalogue. It includes reading and questions to bring to your treating team. It does not assess your graft or prescribe a rehabilitation programme. ${resources.slice(0, 3).map(resource => `[resource:${resource.id}]`).join(' ')}`);
      }
    }
  } else if (isSymptom && isPersonal) {
    const region = lower.match(/\b(knee|calf|ankle|thigh|shin)\b/)?.[1] ?? 'knee';
    const symptom = /sw(?:ell|ollen)/i.test(text) ? 'swelling' : /stiff/i.test(text) ? 'stiffness' : /worri|worry|anxious/i.test(text) ? 'recovery concern' : 'pain';
    if (existing) {
      actions.push({ name: 'update_concern', args: snapshot => ({ concernId: existing.id, expectedVersion: snapshot.concerns.find(concern => concern.id === existing.id)!.version, details: text, status: 'monitoring' }) });
    } else if (/\bit\b|\bstill\b/i.test(text) && !/\b(?:knee|calf|ankle|thigh|shin)\b/i.test(text) && active.length > 1) {
      respond = literal('Which saved concern does this update refer to? I want to keep your records accurate.');
      return session(actions, respond);
    } else {
      actions.push({ name: 'record_concern', args: () => ({ title: `${side === 'left' || side === 'right' ? `${side} ` : ''}${region} ${symptom}`, details: text, side: side ?? 'unspecified', bodyRegion: region }) });
    }
    if (wantsReminder) {
      const dueAt = reminderTime(text, starting);
      if (dueAt && starting.preferences.followupsEnabled) actions.push({ name: 'schedule_followup', args: (snapshot, results) => {
        const concernId = existing?.id ?? results.find(result => result.entityId)?.entityId;
        const current = snapshot.concerns.find(concern => concern.id === concernId);
        return { concernId: current?.id, expectedVersion: current?.version, dueAt };
      } });
      respond = (_snapshot, results) => {
        const saved = 'I saved your report as a concern so it can be followed up. I cannot determine the cause or your graft’s condition from chat.';
        if (!starting.preferences.followupsEnabled) return `${saved} Follow-ups are currently off; you can enable them in Settings if you want a reminder.`;
        if (!dueAt) return `${saved} When would you like the check-in? For example, “in 2 hours” or “tomorrow”.`;
        return `${saved} A check-in is scheduled for ${new Date(dueAt).toLocaleString('en', { timeZone: starting.preferences.timezone })} (${starting.preferences.timezone}).`;
      };
    } else respond = literal('I saved your report as a concern so we can keep track of changes. I cannot determine the cause or your graft’s condition through chat. If this is new or worsening, contact your treating team. What changed compared with how it felt before?');
  } else if (wantsReminder) {
    const dueAt = reminderTime(text, starting);
    if (!existing) respond = literal('Which concern would you like a check-in for? A check-in is a reminder, not continuous medical monitoring.');
    else if (!starting.preferences.followupsEnabled) respond = literal('Follow-ups are currently off. You can enable them in Settings, then ask for a check-in.');
    else if (!dueAt) respond = literal('When would you like the check-in? For example, “in 2 hours” or “tomorrow”.');
    else {
      actions.push({ name: 'schedule_followup', args: snapshot => ({ concernId: existing.id, expectedVersion: snapshot.concerns.find(concern => concern.id === existing.id)!.version, dueAt }) });
      respond = literal(`I scheduled a check-in for “${existing.title}” at ${new Date(dueAt).toLocaleString('en', { timeZone: starting.preferences.timezone })} (${starting.preferences.timezone}). You can cancel it from the concern card.`);
    }
  } else if (wantsResources || /\bgraft|knee|acl|recovery\b/i.test(text)) {
    const resources = searchResources(starting.resources, `${text} ACL recovery`);
    actions.push({ name: 'search_resources', args: () => ({ query: `${text.slice(0, 170)} ACL recovery` }) });
    respond = literal(resources.length ? `Here are relevant references from the saved catalogue. They explain general recovery; your treating team’s instructions take priority. ${/graft/i.test(text) ? 'Chat cannot assess the integrity or quality of your graft. ' : ''}${resources.map(resource => `${resource.title} [resource:${resource.id}]`).join('\n')}` : 'There is no matching reference in the saved catalogue yet. I can still help you write questions for your clinician.');
  } else {
    respond = literal('I’m here to help you keep track of your recovery. You can tell me about a concern, ask what I remember, request a learning checklist, or find a saved resource. This demo uses synthetic records and scripted responses; it is not a live clinical service.');
  }
  return session(actions, respond);
}

function session(actions: Action[], respond: (snapshot: Snapshot, results: ToolReply[]) => string): DemoSession {
  let cursor = 0;
  return {
    next(snapshot, results) {
      const failed = results.find(result => !result.ok);
      if (failed) return { content: failed.code === 'VERSION_CONFLICT' ? 'That record changed while I was working, so I did not overwrite it. Please check the latest concern and try again.' : 'I could not finish that update reliably. Please check your current records before trying again; I will not claim an action was saved without confirmation.', toolCalls: [] };
      const action = actions[cursor++];
      if (!action) return { content: respond(snapshot, results), toolCalls: [] };
      return { content: '', toolCalls: [{ id: `demo-call-${cursor}`, type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args(snapshot, results)) } }] };
    },
  };
}
