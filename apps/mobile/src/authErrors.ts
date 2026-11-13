export function authenticationMessage(error:unknown){
  const code=(error as {code?:string})?.code;
  if(code==='auth/popup-closed-by-user'||code==='auth/cancelled-popup-request'||code==='ERR_REQUEST_CANCELED'||code==='SIGN_IN_CANCELLED')return null;
  if(code==='auth/popup-blocked')return 'Your browser blocked the Google sign-in window. Allow pop-ups for this site or use email sign-in.';
  if(code==='auth/invalid-credential'||code==='auth/wrong-password'||code==='auth/user-not-found')return 'Check your email and password, or reset your password.';
  if(code==='auth/email-already-in-use')return 'This email already has an account. Sign in instead, or reset your password.';
  if(code==='auth/weak-password')return 'Choose a stronger password with at least 8 characters.';
  if(code==='auth/invalid-email')return 'Enter a valid email address.';
  if(code==='auth/too-many-requests')return 'There have been several attempts. Please wait a little before trying again.';
  if(code==='auth/network-request-failed')return 'Check your connection and try again. Your records have not changed.';
  if(code==='auth/account-exists-with-different-credential')return 'This email uses a different sign-in method. Use the method you used when creating your account.';
  if(code==='auth/unauthorized-domain'||code==='auth/operation-not-allowed'||code==='DEVELOPER_ERROR')return 'This sign-in method is not configured for this app yet. Please try email sign-in or contact support.';
  return 'Sign-in could not finish. Please try again.';
}
