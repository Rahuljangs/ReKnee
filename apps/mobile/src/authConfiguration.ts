export function authConfiguration(mode: string | undefined, publishableKey: string | undefined) {
  if (!mode || mode === 'preview') return { mode: 'preview' as const };
  if (mode === 'clerk' && publishableKey?.trim().startsWith('pk_live_')) return { mode: 'clerk' as const, publishableKey: publishableKey.trim() };
  return { mode: 'unavailable' as const, error: 'Account sign-in is not configured for this build. Please try again after the app is updated.' };
}
