/** Bounded, explicitly enabled live Firebase check. No AI calls or email sends.
 * All users have run-owned UIDs and .invalid email addresses; app rows live in
 * an isolated schema. Never print credentials, passwords, tokens or HTTP bodies.
 */
import {readFile,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {cert,deleteApp,initializeApp,type App} from 'firebase-admin/app';
import {getAuth,type Auth} from 'firebase-admin/auth';
import {createAgent} from '@reeknee/agent';
import {createStore,DomainError,type Store} from '@reeknee/domain';
import {createFirebaseAccountAuth} from '../src/firebase-auth.ts';
import {createServer} from '../src/server.ts';

if(process.env.LIVE_FIREBASE_SMOKE!=='confirm')throw new Error('Live Firebase smoke is disabled. Set LIVE_FIREBASE_SMOKE=confirm only after authorization.');

const runId=randomUUID().replaceAll('-','');
const schema=`rk_firebase_live_${runId}`;
const manifestPath=join(tmpdir(),`reeknee-firebase-smoke-${runId}.json`);
const credentialPath=process.env.FIREBASE_SERVICE_ACCOUNT_FILE??join(homedir(),'.config/reeknee/firebase/service-account.json');
const webConfigPath=process.env.FIREBASE_WEB_CONFIG_FILE??join(homedir(),'.config/reeknee/firebase/web-config.json');
const databaseUrl=process.env.DATABASE_URL??'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
const ownedUsers=new Set<string>();
const checks:string[]=[];
let stage='configuration',projectId='',schemaCreated=false,fbApp:App|undefined,fbAuth:Auth|undefined;
let databaseAdmin:Store|undefined,store:Store|undefined,app:Awaited<ReturnType<typeof createServer>>|undefined;
let passwordLogins=0,failed=false;
const started=Date.now();

class SmokeFailure extends Error {constructor(readonly check:string){super('Synthetic smoke check failed.');}}
const check=(condition:unknown,name:string)=>{if(!condition)throw new SmokeFailure(name);};
const safeCode=(error:unknown)=>{
  if(error instanceof SmokeFailure)return error.check;
  if(error instanceof DomainError)return error.code;
  const code=typeof error==='object'&&error&&'code'in error?String(error.code):'';
  return /^(auth|app)\/[a-z-]{1,70}$/.test(code)?code:'SMOKE_OPERATION_FAILED';
};
async function manifest(status:string){
  // Contains only synthetic cleanup identifiers. Never credentials or tokens.
  await writeFile(manifestPath,JSON.stringify({runId,projectId,schema,ownedUsers:[...ownedUsers],status,checks},null,2),{mode:0o600});
}
async function userMissing(uid:string){
  try{await fbAuth!.getUser(uid);return false;}catch(error){if(safeCode(error)==='auth/user-not-found')return true;throw error;}
}

try{
  const credential=JSON.parse(await readFile(credentialPath,'utf8'));
  const web=JSON.parse(await readFile(webConfigPath,'utf8'));
  check(credential.type==='service_account'&&typeof credential.project_id==='string','SERVICE_ACCOUNT_REQUIRED');
  check(web.projectId===credential.project_id&&typeof web.apiKey==='string'&&typeof web.authDomain==='string','FIREBASE_PROJECT_CONFIG_MISMATCH');
  check(!process.env.FIREBASE_AUTH_EMULATOR_HOST,'EMULATOR_NOT_ALLOWED');
  projectId=credential.project_id;
  const origin=`https://${web.authDomain}`;
  fbApp=initializeApp({projectId,credential:cert(credential)},`reeknee-live-smoke-${runId}`);
  fbAuth=getAuth(fbApp);
  const auth=createFirebaseAccountAuth({projectId,authorizedOrigins:[origin],allowedProviders:['password']},fbAuth);
  databaseAdmin=createStore(databaseUrl);
  const isolatedUrl=new URL(databaseUrl);isolatedUrl.searchParams.set('options',`-c search_path=${schema}`);
  await databaseAdmin.pool.query(`CREATE SCHEMA ${schema}`);schemaCreated=true;
  store=createStore(isolatedUrl.toString());await store.migrate();
  app=await createServer({store,agent:createAgent({provider:'demo'}),provider:'demo',auth,origins:[origin]});await app.ready();
  await manifest('running');

  async function createSyntheticUser(label:'verified'|'unverified',emailVerified:boolean){
    const uid=`reeknee-smoke-${runId}-${label}`;
    const email=`${label}.${runId}@reeknee-smoke.invalid`;
    const password=`${randomBytes(32).toString('base64url')}Aa1!`;
    ownedUsers.add(uid);await manifest('running');
    await fbAuth!.createUser({uid,email,password,emailVerified,disabled:false});
    return {uid,email,password};
  }
  async function signIn(user:{email:string;password:string}){
    passwordLogins++;check(passwordLogins<=4,'PASSWORD_LOGIN_BUDGET_EXCEEDED');
    const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(web.apiKey)}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password:user.password,returnSecureToken:true}),signal:AbortSignal.timeout(15000),
    });
    check(response.ok,`PASSWORD_SIGNIN_HTTP_${response.status}`);
    const body=await response.json() as {idToken?:unknown};check(typeof body.idToken==='string','PASSWORD_SIGNIN_TOKEN_MISSING');return body.idToken as string;
  }
  const headers=(token:string)=>({authorization:`Bearer ${token}`,origin});
  const bootstrap=(token:string)=>app!.inject({method:'POST',url:'/v1/account/bootstrap',headers:headers(token),payload:{}});
  const snapshot=(token:string)=>app!.inject({url:'/v1/snapshot',headers:headers(token)});
  const remove=(token:string)=>app!.inject({method:'DELETE',url:'/v1/account',headers:headers(token),payload:{confirm:'DELETE'}});

  stage='verified-account';
  const verified=await createSyntheticUser('verified',true);let token=await signIn(verified);
  const verifiedIdentity=await auth.verify(token,origin);check(verifiedIdentity.subject===verified.uid,'VERIFIED_SUBJECT_MISMATCH');
  const first=await bootstrap(token);check(first.statusCode===200,'VERIFIED_BOOTSTRAP_FAILED');check(first.json().snapshot.profile.demo===false&&first.json().snapshot.profile.name==='','REAL_PROFILE_NOT_BLANK');
  const userId=(await store.resolveAccount('firebase',verified.uid))!;check(userId,'LOCAL_IDENTITY_MISSING');
  check((await bootstrap(token)).json().existing===true,'BOOTSTRAP_NOT_IDEMPOTENT');
  check((await snapshot(token)).statusCode===200,'VERIFIED_READ_FAILED');
  checks.push('verified-signin-and-bootstrap');

  stage='private-report-and-schedule';
  const messageId=randomUUID();await store.appendMessage(userId,{id:messageId,role:'assistant',content:'Synthetic software test reply.',createdAt:new Date().toISOString()});
  const report=()=>app!.inject({method:'POST',url:`/v1/messages/${messageId}/report`,headers:headers(token),payload:{reason:'incorrect',details:'Synthetic test report.'}});
  check((await report()).json().existing===false,'REPORT_CREATE_FAILED');check((await report()).json().existing===true,'REPORT_REPLAY_FAILED');
  const reminder=await app.inject({method:'POST',url:'/v1/commands',headers:headers(token),payload:{operationId:randomUUID(),type:'reminder.create',payload:{title:'Synthetic reminder',detail:'Software test only',localTimes:['09:00'],weekdays:[0,1,2,3,4,5,6],timezone:'UTC',startDate:new Date().toISOString().slice(0,10),enabled:true}}});
  check(reminder.statusCode===200,'REMINDER_CREATE_FAILED');
  const schedule=await app.inject({url:'/v1/device-reminders/schedule',headers:headers(token)});check(schedule.statusCode===200&&schedule.json().occurrences.length>0,'DEVICE_SCHEDULE_FAILED');
  checks.push('private-report-deduplication','authenticated-device-schedule');

  stage='unverified-access-and-deletion';
  const unverified=await createSyntheticUser('unverified',false);const unverifiedToken=await signIn(unverified);
  const denied=await bootstrap(unverifiedToken);check(denied.statusCode===403&&denied.json().error.code==='EMAIL_VERIFICATION_REQUIRED','UNVERIFIED_ACCESS_NOT_BLOCKED');
  check(await store.resolveAccount('firebase',unverified.uid)===null,'UNVERIFIED_USER_WAS_PROVISIONED');
  const unverifiedDeletion=await remove(unverifiedToken);check(unverifiedDeletion.statusCode===200&&!unverifiedDeletion.json().pendingProviderDeletion,'PREBOOTSTRAP_DELETE_FAILED');
  check(await userMissing(unverified.uid),'UNVERIFIED_REMOTE_USER_REMAINS');
  checks.push('unverified-email-blocked','unverified-prebootstrap-self-deletion');

  stage='disabled-account';
  await fbAuth.updateUser(verified.uid,{disabled:true});check((await snapshot(token)).statusCode===401,'DISABLED_ACCOUNT_NOT_BLOCKED');
  await fbAuth.updateUser(verified.uid,{disabled:false});token=await signIn(verified);
  check((await snapshot(token)).statusCode===200,'REENABLED_SIGNIN_FAILED');checks.push('disabled-account-blocked');

  stage='revoked-session';
  // Firebase auth_time has one-second precision. Cross a full second before
  // revocation so this specifically tests an older authentication timestamp.
  await new Promise(resolve=>setTimeout(resolve,1500));
  const logout=await app.inject({method:'POST',url:'/v1/logout',headers:headers(token)});check(logout.statusCode===200,'LOGOUT_REVOCATION_FAILED');
  check((await snapshot(token)).statusCode===401,'REVOKED_TOKEN_NOT_BLOCKED');checks.push('revoked-token-blocked');

  stage='account-deletion';
  token=await signIn(verified);const deleted=await remove(token);check(deleted.statusCode===200&&!deleted.json().pendingProviderDeletion,'VERIFIED_ACCOUNT_DELETE_FAILED');
  check(await userMissing(verified.uid),'VERIFIED_REMOTE_USER_REMAINS');
  check((await snapshot(token)).statusCode===401,'DELETED_TOKEN_NOT_BLOCKED');
  let tombstone=false;try{await store.resolveAccount('firebase',verified.uid);}catch(error){tombstone=error instanceof DomainError&&error.code==='ACCOUNT_DELETED';}
  check(tombstone,'LOCAL_TOMBSTONE_MISSING');
  check((await store.pool.query('SELECT 1 FROM rk_users WHERE id=$1',[userId])).rowCount===0,'LOCAL_RECORDS_NOT_ERASED');
  check((await store.pool.query('SELECT 1 FROM rk_assistant_reports WHERE user_id=$1',[userId])).rowCount===0,'REPORT_NOT_ERASED');
  check((await store.listPendingAccountDeletions('firebase')).length===0,'PROVIDER_DELETION_QUEUE_NOT_COMPLETED');
  checks.push('local-and-provider-account-deletion','deleted-token-blocked','deletion-tombstone');
}catch(error){
  failed=true;console.error(JSON.stringify({ok:false,stage,code:safeCode(error),syntheticOnly:true}));
}finally{
  const cleanupErrors:string[]=[];
  if(fbAuth)for(const uid of ownedUsers){
    try{await fbAuth.deleteUser(uid);}catch(error){if(safeCode(error)!=='auth/user-not-found')cleanupErrors.push('synthetic-user-cleanup');}
  }
  try{await app?.close();}catch{cleanupErrors.push('api-close');}
  try{await store?.close();}catch{cleanupErrors.push('isolated-store-close');}
  if(schemaCreated)try{await databaseAdmin!.pool.query(`DROP SCHEMA ${schema} CASCADE`);}catch{cleanupErrors.push('isolated-schema-cleanup');}
  try{await databaseAdmin?.close();}catch{cleanupErrors.push('admin-store-close');}
  if(fbApp)try{await deleteApp(fbApp);}catch{cleanupErrors.push('firebase-sdk-close');}
  if(cleanupErrors.length)failed=true;
  try{await manifest(failed?'failed':'complete');}catch{failed=true;cleanupErrors.push('cleanup-manifest');}
  console.log(JSON.stringify({ok:!failed,checks,passwordLogins,syntheticUsers:ownedUsers.size,cleanupErrors,cleanupManifest:manifestPath,elapsedMs:Date.now()-started,syntheticOnly:true,aiCalls:0}));
  process.exitCode=failed?1:0;
}
