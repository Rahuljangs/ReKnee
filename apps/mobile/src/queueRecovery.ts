interface RecoverableItem {id:string;kind:string;status:'pending'|'conflict'|'failed';attemptedAt?:string;conversationId?:string;retryable?:boolean;error?:string}
/** A transport interruption never grants permission to repeat a possibly billable turn. */
export function recoverInterruptedChats<T extends RecoverableItem>(items:T[]):T[]{
 return items.map(item=>{
  if(item.kind!=='chat'||item.status!=='pending')return item;
  if(!item.conversationId)return {...item,status:'failed',retryable:false,error:'This older message has no saved conversation. Discard it and send a new message in the conversation you choose.'};
  if(item.attemptedAt)return {...item,status:'failed',retryable:true,error:'The app closed before this response was confirmed. Retry when you’re ready; we’ll keep the same message ID.'};
  return item;
 });
}
/** Persist the attempt before sending any network bytes. Rejections prevent provider work. */
export async function beginChatAttempt<T extends RecoverableItem,R>(items:T[],id:string,persist:(next:T[])=>Promise<unknown>,send:()=>Promise<R>,now=new Date().toISOString()):Promise<R>{
 const item=items.find(value=>value.id===id);if(!item||item.kind!=='chat'||!item.conversationId)throw new Error('This message has no saved conversation.');
 await persist(items.map(value=>value.id===id?{...value,attemptedAt:now}:value));
 return send();
}
