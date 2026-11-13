export interface DeletionIdentity {userId:string;sessionId:string}
export const deletionIdentityKey=(identity:DeletionIdentity|null|undefined)=>identity?`${identity.userId}:${identity.sessionId}`:null;
export function mayDeleteAccount(confirmation:{identityKey:string|null;text:string},identity:DeletionIdentity|null|undefined){
  return Boolean(identity&&confirmation.identityKey===deletionIdentityKey(identity)&&confirmation.text==='DELETE');
}
/** Cleanup always targets the originally authorized account, including after auth revocation. */
export async function finishAccountDeletion(identity:DeletionIdentity,work:{remove:()=>Promise<void>;purge:(userId:string)=>Promise<void>;current:()=>DeletionIdentity|null|undefined;signOut:()=>Promise<void>}){
  await work.remove();
  await work.purge(identity.userId);
  if(deletionIdentityKey(work.current())===deletionIdentityKey(identity))await work.signOut();
}
