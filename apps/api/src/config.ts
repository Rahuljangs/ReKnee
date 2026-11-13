import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import type { ClerkConfig } from './auth.ts';

try { loadEnvFile(fileURLToPath(new URL('../../../.env',import.meta.url))); }
catch(error) { if(!(error instanceof Error && 'code' in error && error.code==='ENOENT')) throw error; }

export const defaultDatabaseUrl = 'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
export async function readConfig() {
  const provider = process.env.AI_PROVIDER ?? 'demo';
  if (provider !== 'demo' && provider !== 'hive') throw new Error('AI_PROVIDER must be demo or hive.');
  const host = process.env.HOST ?? '127.0.0.1';
  const authMode=process.env.AUTH_MODE??'preview';
  if(authMode!=='preview'&&authMode!=='clerk')throw new Error('AUTH_MODE must be preview or clerk.');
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
  let clerkWebhook:{signingSecret:string;instanceId:string}|undefined;
  if(process.env.CLERK_WEBHOOK_SECRET_FILE){
    const signingSecret=(await readFile(process.env.CLERK_WEBHOOK_SECRET_FILE,'utf8')).trim();
    const instanceId=process.env.CLERK_INSTANCE_ID;
    if(!signingSecret.startsWith('whsec_')||!instanceId?.startsWith('ins_'))throw new Error('Clerk webhook configuration is incomplete.');
    clerkWebhook={signingSecret,instanceId};
  }
  return {
    databaseUrl: process.env.DATABASE_URL ?? defaultDatabaseUrl,
    port: Number(process.env.PORT ?? 3100), host, accessCode,clerk,clerkWebhook,
    provider:provider as 'demo'|'hive', apiKey,
    model: process.env.HIVE_MODEL ?? 'deepseek-ai/deepseek-v4.1-flash-1017',
    reasoningEffort: process.env.HIVE_REASONING_EFFORT ?? 'none',
    webDist: process.env.WEB_DIST,
    origins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:8081,http://127.0.0.1:8081,http://localhost:8082,http://127.0.0.1:8082').split(',')
  };
}
