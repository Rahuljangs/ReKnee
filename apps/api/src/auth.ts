import { createClerkClient, verifyToken } from '@clerk/backend';
import { DomainError } from '@reeknee/domain';

export interface AccountIdentity { subject:string; sessionId:string }
export interface AccountAuth {
  issuer:string;
  provider?:'clerk'|'firebase';
  verify(token:string,origin?:string,options?:{purpose?:'access'|'delete'}):Promise<AccountIdentity>;
  revokeSession(sessionId:string):Promise<void>;
  deleteUser(subject:string):Promise<void>;
}
export interface ClerkConfig {
  secretKey:string;
  publishableKey:string;
  issuer:string;
  authorizedParties:string[];
  jwtKey?:string;
}
const unauthorized=()=>new DomainError(401,'UNAUTHORIZED','Please sign in again to continue.');
const unavailable=()=>new DomainError(503,'AUTH_UNAVAILABLE','Sign-in could not be verified right now. Please try again shortly.');
function statusOf(error:unknown) {return typeof error==='object'&&error&&'status' in error?error.status:undefined;}

/** Bearer-only auth: the app fetches a fresh Clerk token for every request. */
export function createAccountAuth(config:ClerkConfig,client=createClerkClient({secretKey:config.secretKey,publishableKey:config.publishableKey,telemetry:{disabled:true}})):AccountAuth {
  return {
    issuer:config.issuer,
    async verify(token,origin) {
      if(origin&&!config.authorizedParties.includes(origin))throw unauthorized();
      let claims;
      try {
        claims=await verifyToken(token,{secretKey:config.secretKey,jwtKey:config.jwtKey,issuer:config.issuer,authorizedParties:origin?config.authorizedParties:undefined,clockSkewInMs:5000});
      } catch(error) {
        if(error instanceof TypeError||(typeof error==='object'&&error&&'reason' in error&&['jwk-remote-failed-to-load','jwk-remote-invalid','secret-key-invalid'].includes(String(error.reason))))throw unavailable();
        throw unauthorized();
      }
      // Native clients may have no azp/origin. Always check a present azp after
      // signature verification; browser requests additionally require it in SDK.
      // A signed JWT alone is insufficient: pending, revoked and ended sessions
      // must not access recovery records, even before the short JWT expires.
      if(typeof claims.sub!=='string'||!claims.sub.startsWith('user_')||typeof claims.sid!=='string'||!claims.sid.startsWith('sess_')||claims.iss!==config.issuer||claims.sts==='pending'||claims.act)throw unauthorized();
      if(claims.azp!==undefined&&(typeof claims.azp!=='string'||!config.authorizedParties.includes(claims.azp)))throw unauthorized();
      let session;
      try {session=await client.sessions.getSession(claims.sid);}
      catch(error) {if(statusOf(error)===404)throw unauthorized();throw unavailable();}
      if(session.status!=='active'||session.userId!==claims.sub||session.expireAt<=Date.now())throw unauthorized();
      return {subject:claims.sub,sessionId:claims.sid};
    },
    async revokeSession(sessionId) {
      try {await client.sessions.revokeSession(sessionId);} catch(error){if(statusOf(error)!==404)throw unavailable();}
    },
    async deleteUser(subject) {
      try {await client.users.deleteUser(subject);}catch(error){if(statusOf(error)!==404)throw unavailable();}
    }
  };
}
