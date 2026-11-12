import type { CommandDraft, CommandResult, SavedAction, Snapshot } from '@reeknee/contracts';

type Mutation = {type:CommandDraft['type'];payload:Record<string,unknown>};

/** Receipts come from committed records, never from the model's prose or tool arguments. */
export function savedAction(command:Mutation,result:CommandResult):SavedAction|undefined {
  const {snapshot:s,entityId:id}=result;
  if(!id)return;
  if(command.type.startsWith('plan.')) {
    const p=s.plans.find(p=>p.id===id);if(!p)return;
    return {type:'plan',id,title:p.title,version:p.version,operation:command.type==='plan.create'?'created':p.status==='completed'?'completed':'updated'};
  }
  if(command.type.startsWith('reminder.')) {
    const r=s.reminders.find(r=>r.id===id);if(!r)return;
    return {type:'reminder',id,title:r.title,version:r.version,operation:!r.enabled?'cancelled':command.type==='reminder.create'?'created':'updated'};
  }
  if(command.type.startsWith('concern.')) {
    const c=s.concerns.find(c=>c.id===id);if(!c)return;
    return {type:'concern',id,title:c.title,version:c.version,operation:command.type==='concern.create'?'created':c.status==='user_reports_resolved'?'completed':'updated'};
  }
  if(command.type.startsWith('followup.')) {
    const f=s.followups.find(f=>f.id===id),c=s.concerns.find(c=>c.id===f?.concernId);if(!c)return;
    return {type:'concern',id:c.id,title:c.title,version:c.version,operation:'updated'};
  }
  if(command.type==='activity.log') {
    const log=s.logs.find(l=>l.id===id),p=s.plans.find(p=>p.id===log?.planId);if(!p)return;
    return {type:'plan',id:p.id,title:p.title,version:p.version,operation:'updated'};
  }
  if(command.type==='checkin.log') {
    const c=s.checkins.find(c=>c.id===id);if(!c)return;
    const title=c.targetType==='reminder'?s.reminders.find(r=>r.id===c.targetId)?.title:c.targetType==='plan'?s.plans.find(p=>p.id===c.targetId)?.title:s.plans.flatMap(p=>p.tasks).find(t=>t.id===c.targetId)?.title;
    return {type:'checkin',id,title:title??'Progress update',operation:c.completed?'completed':'updated'};
  }
  if(command.type==='message.bookmark'||command.type==='conversation.bookmark') {
    const conversation=command.type==='conversation.bookmark',item=conversation?s.conversations.find(c=>c.id===id):s.messages.find(m=>m.id===id);if(!item)return;
    return {type:'bookmark',id,title:conversation?(item as Snapshot['conversations'][number]).title:'Saved message',targetType:conversation?'conversation':'message',operation:command.payload.bookmarked?'created':'cancelled'};
  }
}

export function describeCommittedChange(command:Mutation,result:CommandResult):string {
  const action=savedAction(command,result);
  if(action)return `${action.operation[0].toUpperCase()+action.operation.slice(1)} ${action.type}: ${action.title}`;
  const labels:Partial<Record<CommandDraft['type'],string>>={
    'preferences.update':'Updated your preferences','profile.update':'Updated your profile',
    'notification.read':'Marked the notification as read','conversation.create':'Created the chat',
    'conversation.rename':'Renamed the chat','conversation.archive':command.payload.archived?'Archived the chat':'Unarchived the chat',
    'followup.schedule':'Scheduled the follow-up','followup.cancel':'Cancelled the follow-up'
  };
  return labels[command.type]??`Saved ${command.type.replace('.', ' ')}`;
}
