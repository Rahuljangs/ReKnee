import {createHash} from 'node:crypto';
import {applicationDefault,cert,getApps,initializeApp,type ServiceAccount} from 'firebase-admin/app';
import {getAuth,type Auth,type DecodedIdToken} from 'firebase-admin/auth';
import {DomainError} from '@reeknee/domain';
import type {AccountAuth} from './auth.ts';

export interface FirebaseConfig {projectId:string;authorizedOrigins:string[];allowedProviders:Array<'password'|'google.com'|'apple.com'>;serviceAccount?:ServiceAccount}
type FirebaseClient=Pick<Auth,'verifyIdToken'|'getUser'|'revokeRefreshTokens'|'deleteUser'>;
const unauthorized=()=>new DomainError(401,'UNAUTHORIZED','Please sign in again to continue.');
const unavailable=()=>new DomainError(503,'AUTH_UNAVAILABLE','Sign-in could not be verified right now. Please try again shortly.');
const codeOf=(e:unknown)=>typeof e==='object'&&e&&'code'in e?String(e.code):'';
function authError(error:unknown):never{
  if(['auth/argument-error','auth/invalid-argument','auth/invalid-id-token','auth/id-token-expired','auth/id-token-revoked','auth/user-disabled','auth/user-not-found'].includes(codeOf(error)))throw unauthorized();
  throw unavailable();
}
function firebaseClient(config:FirebaseConfig):FirebaseClient{
  if(process.env.FIREBASE_AUTH_EMULATOR_HOST)throw new Error('Firebase Auth emulator is not permitted for account authentication.');
  const name=`reeknee-${createHash('sha256').update(config.projectId).digest('hex').slice(0,16)}`;
  const app=getApps().find(app=>app.name===name)??initializeApp({projectId:config.projectId,credential:config.serviceAccount?cert(config.serviceAccount):applicationDefault()},name);
  return getAuth(app);
}

/** Firebase Admin verifies signature, lifetime and revocation; app policy is checked separately. */
export function createFirebaseAccountAuth(config:FirebaseConfig,client:FirebaseClient=firebaseClient(config)):AccountAuth{
  return {
    provider:'firebase',issuer:`https://securetoken.google.com/${config.projectId}`,
    async verify(token,origin,options){
      if(origin&&!config.authorizedOrigins.includes(origin))throw unauthorized();
      let claims:DecodedIdToken;
      try{claims=await client.verifyIdToken(token,true);}catch(error){authError(error);}
      if(claims.iss!==`https://securetoken.google.com/${config.projectId}`||claims.aud!==config.projectId||typeof claims.sub!=='string'||!claims.sub||claims.sub.length>128||claims.uid!==claims.sub||claims.firebase?.tenant||!config.allowedProviders.includes(claims.firebase?.sign_in_provider as never))throw unauthorized();
      let user;
      try{user=await client.getUser(claims.sub);}catch(error){authError(error);}
      if(user.disabled||user.uid!==claims.sub)throw unauthorized();
      // A stale verified-email token cannot preserve access after an email change.
      if(options?.purpose!=='delete'&&(!claims.email_verified||!user.emailVerified||!user.email||claims.email!==user.email))throw new DomainError(403,'EMAIL_VERIFICATION_REQUIRED','Verify your email address, then refresh your sign-in to continue.');
      return {subject:claims.sub,sessionId:claims.sub};
    },
    async revokeSession(uid){
      // Firebase revocation is account-wide; all reads above check revocation.
      try{await client.revokeRefreshTokens(uid);}catch(error){if(codeOf(error)!=='auth/user-not-found')throw unavailable();}
    },
    async deleteUser(uid){
      try{await client.deleteUser(uid);}catch(error){if(codeOf(error)!=='auth/user-not-found')throw unavailable();}
    }
  };
}
