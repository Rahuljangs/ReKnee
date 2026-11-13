/** The public page never chooses an account ID or email for deletion. */
export function validatedApiOrigin(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('Account service is not configured.');
  return url.origin;
}
export async function deleteOwnAccount({ apiBaseUrl, token, fetcher = fetch, signal }) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('Sign in again before deleting your account.');
  const origin = validatedApiOrigin(apiBaseUrl);
  let response;
  try {
    response = await fetcher(`${origin}/v1/account`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ confirm: 'DELETE' }), credentials: 'omit', cache: 'no-store', redirect: 'error', signal });
  } catch { throw new Error('The connection ended before we could confirm deletion. Your account may already have been removed. Reconnect and check your sign-in before trying again.'); }
  let data; try { data = await response.json(); } catch { throw new Error('The service returned an unreadable result. Deletion could not be confirmed.'); }
  if (!response.ok) {
    if (response.status === 401) throw new Error('This sign-in is no longer valid. Sign in again; if the account was already deleted, it will no longer be available.');
    if (response.status === 429) throw new Error('Too many attempts. Wait a moment before trying again.');
    throw new Error('Deletion could not be confirmed. Please try again later or use the support contact.');
  }
  if (data?.ok !== true) throw new Error('The service did not confirm deletion. Please use the support contact.');
  return { pendingProviderDeletion: data.pendingProviderDeletion === true };
}
