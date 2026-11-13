import type { AccountAuth } from './authContext';

export type PreviewSession = { token: string; expiresAt: string; cacheId: string; kind?: 'preview' };
export type AccountSession = PreviewSession | { kind: 'clerk'; subject: string; cacheId: string };
export const accountCacheKey = (owner: AccountSession, key: string) => owner.kind === 'clerk' ? `${owner.cacheId}:${key}` : key;
export const clerkCacheId = (subject: string) => `clerk.${subject}`;
export const accountViewIdentity = (auth: Pick<AccountAuth, 'userId' | 'sessionId'>) => auth.userId && auth.sessionId ? `${clerkCacheId(auth.userId)}:${auth.sessionId}` : null;
export const previewViewIdentity = (owner: PreviewSession, auth: Pick<AccountAuth, 'configured' | 'userId' | 'sessionId'>) => auth.configured ? `legacy.${owner.cacheId}:${accountViewIdentity(auth)}` : owner.cacheId;
export function canShowAccount(viewIdentity: string | null, auth: Pick<AccountAuth, 'configured' | 'ready' | 'userId' | 'sessionId'>, previewRequested: boolean) {
  if (!viewIdentity || !auth.ready) return false;
  if (auth.configured) {
    if (!auth.userId || !auth.sessionId) return false;
    if (previewRequested) return viewIdentity.startsWith('legacy.') && viewIdentity.endsWith(`:${accountViewIdentity(auth)}`);
    return viewIdentity === accountViewIdentity(auth);
  }
  return !viewIdentity.startsWith('clerk.') && !viewIdentity.startsWith('legacy.');
}

const legacyRoutes = new Set(['/v1/snapshot','/v1/commands','/v1/export','/v1/logout']);
export function legacyBridgePath(path: string) {
  if (!legacyRoutes.has(path)) throw new Error('This earlier preview is available for reviewing, syncing and exporting. Return to your account for other features.');
  return path.replace('/v1/', '/v1/legacy/');
}

/** Never reuse a token acquired for another signed-in identity, even if it arrives late. */
export async function accountToken(owner: AccountSession, currentAuth: () => AccountAuth, forceRefresh = false) {
  if (owner.kind !== 'clerk') return owner.token;
  const before = currentAuth();
  if (!before.ready || before.userId !== owner.subject) throw new Error('Your account changed. Sign in again to continue.');
  const token = await before.getToken(forceRefresh);
  const after = currentAuth();
  if (after.userId !== owner.subject || after.sessionId !== before.sessionId) throw new Error('Your sign-in session changed. Please try again.');
  if (!token) throw new Error('Your session has expired. Sign in again to continue.');
  return token;
}
