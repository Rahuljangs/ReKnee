import type {SavedAction,Snapshot,Plan} from '@reeknee/contracts';
export type RecoverySection='plans'|'reminders'|'tracking'|'timeline'|'progress';
export interface RecoveryDestination {section:RecoverySection;recordId?:string;requestId:number}
export type ActionDestination={kind:'recovery';section:RecoverySection;recordId:string}|{kind:'chat';conversationId:string;messageId?:string};
export function savedActionDestination(action:SavedAction,snapshot:Snapshot):ActionDestination|null{
 if(action.type==='plan')return snapshot.plans.some(p=>p.id===action.id)?{kind:'recovery',section:'plans',recordId:action.id}:null;
 if(action.type==='reminder')return snapshot.reminders.some(r=>r.id===action.id)?{kind:'recovery',section:'reminders',recordId:action.id}:null;
 if(action.type==='concern')return snapshot.concerns.some(c=>c.id===action.id)?{kind:'recovery',section:'tracking',recordId:action.id}:null;
 if(action.type==='checkin')return snapshot.checkins.some(c=>c.id===action.id)||snapshot.logs.some(l=>l.id===action.id)?{kind:'recovery',section:'timeline',recordId:action.id}:null;
 if(action.type==='bookmark'){
  const message=action.targetType==='conversation'?undefined:snapshot.messages.find(m=>m.id===action.id);
  if(message)return {kind:'chat',conversationId:message.conversationId??snapshot.defaultConversationId,messageId:message.id};
  const conversation=snapshot.conversations.find(c=>c.id===action.id);if(conversation)return {kind:'chat',conversationId:conversation.id};
 }
 return null;
}
export function newestPersonalPlans(plans:Plan[]){return plans.filter(p=>p.kind==='personal'&&p.status==='active').sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
