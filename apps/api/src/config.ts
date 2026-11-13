import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import type { ClerkConfig } from './auth.ts';
import type { FirebaseConfig } from './firebase-auth.ts';

try { loadEnvFile(fileURLToPath(new URL('../../../.env',import.meta.url))); }
catch(error) { if(!(error instanceof Error && 'code' in error && error.code==='ENOENT')) throw error; }

export const defaultDatabaseUrl = 'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
export async function readConfig() {
  const positiveInteger=(name:string,fallback:number,max:number)=>{const value=Number(process.env[name]??fallback);if(!Number.isSafeInteger(value)||value<1||value>max)throw new Error(`${name} must be an integer from 1 to ${max}.`);return value;};
  const chatBudget={dailyUserTurns:positiveInteger('AI_DAILY_USER_TURN_LIMIT',30,10000),dailyGlobalTurns:positiveInteger('AI_DAILY_GLOBAL_TURN_LIMIT',300,100000),maxAttemptsPerMessage:positiveInteger('AI_MAX_ATTEMPTS_PER_MESSAGE',3,10)};
  const provider = process.env.AI_PROVIDER ?? 'demo';
  if (provider !== 'demo' && provider !== 'hive') throw new Error('AI_PROVIDER must be demo or hive.');
  const host = process.env.HOST ?? '127.0.0.1';
  const authMode=process.env.AUTH_MODE??'preview';
  if(!['preview','clerk','firebase'].includes(authMode))throw new Error('AUTH_MODE must be preview, clerk or firebase.');
  const accessCode = process.env.DEMO_ACCESS_CODE;
  if (authMode==='preview' && (process.env.APP_ENV === 'preview' || !['127.0.0.1','localhost','::1'].includes(host)) && (!accessCode || accessCode.length < 16)) {
    throw new Error('A remotely accessible preview requires a DEMO_ACCESS_CODE of at least 16 characters.');
  }
  let apiKey = process.env.HIVE_API_KEY;
  if (provider === 'hive' && !apiKey && process.env.HIVE_API_KEY_FILE) apiKey = (await readFile(process.env.HIVE_API_KEY_FILE, 'utf8')).trim();
  if (provider === 'hive' && !apiKey) throw new Error('Hive mode requires a backend-only key or key file.');
  let clerk:ClerkConfig|undefined;
  if(authMode==='clerk') {
    const secretKey=process.env.CLERK_SECRET_KEY??(process.env.CLERK_SECRET_KEY_FILE?(await readFile(process.env.CLERK_SECRET_KEY_FILE,'utf8')).trim():undefined);
    const publishableKey=process.env.CLERK_PUBLISHABLE_KEY;
    const issuer=process.env.CLERK_ISSUER;
    const authorizedParties=(process.env.CLERK_AUTHORIZED_PARTIES??'').split(',').map(v=>v.trim()).filter(Boolean);
    if(!secretKey?.startsWith('sk_live_')||!publishableKey?.startsWith('pk_live_'))throw new Error('Clerk mode requires production live keys.');
    if(!issuer||new URL(issuer).protocol!=='https:'||!authorizedParties.length||authorizedParties.some(v=>new URL(v).origin!==v||!v.startsWith('https://')))throw new Error('Clerk mode requires a fixed HTTPS issuer and exact HTTPS authorized origins.');
    const expectedHost=Buffer.from(publishableKey.slice(8),'base64').toString('utf8').replace(/\$$/,'');
    if(new URL(issuer).origin!==issuer||new URL(issuer).hostname!==expectedHost)throw new Error('Clerk issuer does not match the configured production publishable key.');
    const jwtKey=process.env.CLERK_JWT_KEY_FILE?await readFile(process.env.CLERK_JWT_KEY_FILE,'utf8'):undefined;
    clerk={secretKey,publishableKey,issuer,authorizedParties,jwtKey};
  }
  let firebase:FirebaseConfig|undefined;
  if(authMode==='firebase'){
    const projectId=process.env.FIREBASE_PROJECT_ID;
    const authorizedOrigins=(process.env.ALLOWED_ORIGINS??'').split(',').map(value=>value.trim()).filter(Boolean);
    const allowedProviders=(process.env.FIREBASE_ALLOWED_PROVIDERS??'password,google.com').split(',').map(value=>value.trim());
    if(!projectId||!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId))throw new Error('Firebase mode requires an explicit FIREBASE_PROJECT_ID.');
    if(process.env.FIREBASE_AUTH_EMULATOR_HOST)throw new Error('Firebase Auth emulator is not permitted for account authentication.');
    if(!authorizedOrigins.length||authorizedOrigins.some(value=>new URL(value).origin!==value||!value.startsWith('https://')))throw new Error('Firebase mode requires exact HTTPS ALLOWED_ORIGINS.');
    if(!allowedProviders.length||allowedProviders.some(value=>!['password','google.com','apple.com'].includes(value)))throw new Error('Firebase allowed sign-in providers are invalid.');
    const credentialFile=process.env.FIREBASE_SERVICE_ACCOUNT_FILE??process.env.GOOGLE_APPLICATION_CREDENTIALS;
    let serviceAccount:FirebaseConfig['serviceAccount'];
    if(credentialFile){
      let parsed;try{parsed=JSON.parse(await readFile(credentialFile,'utf8'));}catch{throw new Error('Firebase service account file could not be loaded.');}
      if(parsed.type!=='service_account'||parsed.project_id!==projectId||typeof parsed.client_email!=='string'||typeof parsed.private_key!=='string')throw new Error('Firebase service account must match the pinned project.');
      serviceAccount={projectId:parsed.project_id,clientEmail:parsed.client_email,privateKey:parsed.private_key};
    }else if(process.env.FIREBASE_USE_ADC!=='true')throw new Error('Firebase mode requires a backend service account file or explicit FIREBASE_USE_ADC=true.');
    firebase={projectId,authorizedOrigins,allowedProviders:allowedProviders as FirebaseConfig['allowedProviders'],serviceAccount};
  }
  let clerkWebhook:{signingSecret:string;instanceId:string}|undefined;
  if(authMode==='clerk'&&process.env.CLERK_WEBHOOK_SECRET_FILE){
    const signingSecret=(await readFile(process.env.CLERK_WEBHOOK_SECRET_FILE,'utf8')).trim();
    const instanceId=process.env.CLERK_INSTANCE_ID;
    if(!signingSecret.startsWith('whsec_')||!instanceId?.startsWith('ins_'))throw new Error('Clerk webhook configuration is incomplete.');
    clerkWebhook={signingSecret,instanceId};
  }
  return {
    chatBudget,
    databaseUrl: process.env.DATABASE_URL ?? defaultDatabaseUrl,
    port: Number(process.env.PORT ?? 3100), host, accessCode,clerk,firebase,clerkWebhook,
    provider:provider as 'demo'|'hive', apiKey,
    model: process.env.HIVE_MODEL ?? 'deepseek-ai/deepseek-v4.1-flash-1017',
    reasoningEffort: process.env.HIVE_REASONING_EFFORT ?? 'none',
    webDist: process.env.WEB_DIST,
    origins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:8081,http://127.0.0.1:8081,http://localhost:8082,http://127.0.0.1:8082').split(',').map(value=>value.trim()).filter(Boolean)
  };
}
