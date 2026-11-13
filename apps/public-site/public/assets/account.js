import { deleteOwnAccount, validatedApiOrigin } from './deletion.js';

const config = window.REEKNEE_PUBLIC_CONFIG ?? {};
const byId = id => document.getElementById(id);
const status = byId('account-status');
const message = (text, error = false) => { status.textContent = text; status.classList.toggle('error', error); status.hidden = false; };
let busy = false, user = null, generation = 0, authApi, auth;
function render() {
  byId('signed-out').hidden = !!user;
  byId('signed-in').hidden = !user;
  byId('identity').textContent = user?.email ?? 'Authenticated account';
  document.querySelectorAll('#account-tools button, #account-tools input').forEach(element => { element.disabled = busy; });
  byId('delete-button').disabled = busy || !user || !byId('understand').checked || byId('confirmation').value !== 'DELETE';
}
function resetConfirmation() { byId('understand').checked = false; byId('confirmation').value = ''; }
function authError(error) {
  const messages = {
    'auth/popup-closed-by-user': 'Sign-in was cancelled. Nothing was deleted.',
    'auth/cancelled-popup-request': 'Sign-in was cancelled. Nothing was deleted.',
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site, then try again.',
    'auth/invalid-credential': 'Sign-in did not work. Check your email and password or use your original sign-in method.',
    'auth/user-disabled': 'This account is disabled. Use the support contact for help with deletion.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment before trying again.',
    'auth/network-request-failed': 'Sign-in could not connect. Check your connection and try again.',
    'auth/operation-not-allowed': 'This sign-in method is not enabled yet. Use the support contact.',
    'auth/unauthorized-domain': 'Sign-in is not enabled on this website yet. Use the support contact.',
  };
  return messages[error?.code] ?? 'Sign-in could not finish. Please try again or use the support contact.';
}
async function withBusy(work) {
  if (busy) return;
  busy = true; render();
  try { await work(); } catch (error) { message(authError(error), true); }
  finally { busy = false; render(); }
}
async function initialize() {
  const firebase = config.firebase;
  if (config.accountDeletionEnabled !== true || !firebase?.apiKey || !firebase?.authDomain || !firebase?.projectId || !config.apiBaseUrl) { message('Online account deletion is not connected in this preview build. Existing preview users can delete their account in the app’s Preferences. Contact support if you cannot access the in-app controls.'); return; }
  try {
    validatedApiOrigin(config.apiBaseUrl);
    const [appApi, api] = await Promise.all([import('https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js'), import('https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js')]);
    authApi = api; auth = api.getAuth(appApi.initializeApp(firebase, 'reeknee-public-account'));
    await api.setPersistence(auth, api.inMemoryPersistence);
    byId('account-tools').hidden = false;
    byId('google-button').hidden = config.googleSignInEnabled === false;
    byId('email-form').hidden = config.emailSignInEnabled === false;
    byId('sign-in-divider').hidden = config.googleSignInEnabled === false || config.emailSignInEnabled === false;
    message('Sign in using the same method you used in ReeKnee. This page does not load your conversations or health records.');
    api.onAuthStateChanged(auth, next => { generation++; user = next; resetConfirmation(); render(); });
  } catch { message('Account sign-in could not load. Please try again later or use the support contact.', true); }
}
byId('google-button').addEventListener('click', () => void withBusy(async () => {
  const provider = new authApi.GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' });
  await authApi.signInWithPopup(auth, provider); message('You are signed in. Review the deletion details before continuing.');
}));
byId('email-form').addEventListener('submit', event => {
  event.preventDefault(); void withBusy(async () => {
    await authApi.signInWithEmailAndPassword(auth, byId('email').value.trim(), byId('password').value);
    byId('password').value = ''; message('You are signed in. Review the deletion details before continuing.');
  });
});
byId('reset-password').addEventListener('click', () => void withBusy(async () => {
  const email = byId('email').value.trim();
  if (!email || !byId('email').checkValidity()) { message('Enter your account email above first.', true); return; }
  await authApi.sendPasswordResetEmail(auth, email);
  message('If this address has an eligible email/password account, a password-reset email will arrive. Check your spam folder too.');
}));
byId('sign-out-button').addEventListener('click', () => void withBusy(async () => {
  await authApi.signOut(auth); message('Signed out of this page. Nothing was deleted.');
}));
for (const id of ['understand', 'confirmation']) byId(id).addEventListener('input', render);
byId('delete-form').addEventListener('submit', event => {
  event.preventDefault(); if (busy || !user || !byId('understand').checked || byId('confirmation').value !== 'DELETE') return;
  void withBusy(async () => {
    const owner = user, scope = generation;
    const abort = new AbortController(); const timeout = setTimeout(() => abort.abort(), 20000);
    try {
      const token = await owner.getIdToken(true);
      if (generation !== scope || auth.currentUser?.uid !== owner.uid) { message('The signed-in account changed. Review it before trying again.', true); return; }
      const result = await deleteOwnAccount({ apiBaseUrl: config.apiBaseUrl, token, signal: abort.signal });
      if (generation !== scope) return;
      await authApi.signOut(auth).catch(() => undefined);
      user = null; resetConfirmation();
      byId('account-tools').hidden = true;
      message(result.pendingProviderDeletion ? 'Your active ReeKnee records have been deleted. Sign-in account removal is queued for retry. Encrypted backup and provider retention limits are explained below.' : 'Your active ReeKnee records and sign-in account have been deleted. Encrypted backup and provider retention limits are explained below.');
    } catch (error) { message(error instanceof Error ? error.message : 'Deletion could not be confirmed.', true); }
    finally { clearTimeout(timeout); }
  });
});
void initialize();
