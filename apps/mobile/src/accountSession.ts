import type { AccountAuth } from './authContext';
import type {Snapshot} from '@reeknee/contracts';

/** A cached incomplete profile must not initialize a draft before bootstrap hydration. */
export function accountEntryScreen(mode:'preview'|'firebase',snapshot:Pick<Snapshot,'profile'>|null,loading:boolean){
  if(!snapshot)return loading?'loading':'welcome';
  if(mode==='firebase'&&!snapshot.profile.onboardingCompleted)return loading?'loading':'onboarding';
  return 'app';
}

export type PreviewSession = { token: string; expiresAt: string; cacheId: string; kind?: 'preview' };
export type AccountSession = PreviewSession | { kind: 'firebase'; subject: string; cacheId: string };
export const accountCacheKey = (owner: AccountSession, key: string) => owner.kind === 'firebase' ? `${owner.cacheId}:${key}` : key;
export const firebaseCacheId = (subject: string) => `firebase.${subject}`;
export const accountViewIdentity = (auth: Pick<AccountAuth, 'userId' | 'sessionId'>) => auth.userId && auth.sessionId ? `${firebaseCacheId(auth.userId)}:${auth.sessionId}` : null;
export const previewViewIdentity = (owner: PreviewSession, auth: Pick<AccountAuth, 'configured' | 'userId' | 'sessionId'>) => auth.configured ? `legacy.${owner.cacheId}:${accountViewIdentity(auth)}` : owner.cacheId;
export function canShowAccount(viewIdentity: string | null, auth: Pick<AccountAuth, 'configured' | 'ready' | 'userId' | 'sessionId'>, previewRequested: boolean) {
  if (!viewIdentity || !auth.ready) return false;
  if (auth.configured) {
    if (!auth.userId || !auth.sessionId) return false;
    if (previewRequested) return viewIdentity.startsWith('legacy.') && viewIdentity.endsWith(`:${accountViewIdentity(auth)}`);
    return viewIdentity === accountViewIdentity(auth);
  }
  return !viewIdentity.startsWith('firebase.') && !viewIdentity.startsWith('legacy.');
}

const legacyRoutes = new Set(['/v1/snapshot','/v1/commands','/v1/export','/v1/logout']);
export function legacyBridgePath(path: string) {
  if (!legacyRoutes.has(path)) throw new Error('This earlier preview is available for reviewing, syncing and exporting. Return to your account for other features.');
  return path.replace('/v1/', '/v1/legacy/');
}

/** Never reuse a token acquired for another signed-in identity, even if it arrives late. */
export async function accountToken(owner: AccountSession, currentAuth: () => AccountAuth, forceRefresh = false) {
  if (owner.kind !== 'firebase') return owner.token;
  const before = currentAuth();
  if (!before.ready || before.userId !== owner.subject) throw new Error('Your account changed. Sign in again to continue.');
  const token = await before.getToken(forceRefresh);
  const after = currentAuth();
  if (after.userId !== owner.subject || after.sessionId !== before.sessionId) throw new Error('Your sign-in session changed. Please try again.');
  if (!token) throw new Error('Your session has expired. Sign in again to continue.');
  return token;
}

/** Both attempts belong to the original session; a new login is never a refresh. */
export async function authenticatedAccountRequest<T>(owner:AccountSession,currentAuth:()=>AccountAuth,send:(token:string)=>Promise<T>,shouldRefresh:(error:unknown)=>boolean):Promise<T>{
  const identity=owner.kind==='firebase'?accountViewIdentity(currentAuth()):null;
  const token=async(force=false)=>{
    if(owner.kind==='firebase'&&(!identity||accountViewIdentity(currentAuth())!==identity))throw new Error('Your sign-in session changed. Please try again.');
    return accountToken(owner,currentAuth,force);
  };
  try{return await send(await token());}
  catch(error){if(owner.kind==='firebase'&&shouldRefresh(error))return send(await token(true));throw error;}
}
