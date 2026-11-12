import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

try { loadEnvFile(fileURLToPath(new URL('../../../.env',import.meta.url))); }
catch(error) { if(!(error instanceof Error && 'code' in error && error.code==='ENOENT')) throw error; }

export const defaultDatabaseUrl = 'postgresql://reeknee:local-development-only@127.0.0.1:15432/reeknee';
export async function readConfig() {
  const provider = process.env.AI_PROVIDER ?? 'demo';
  if (provider !== 'demo' && provider !== 'hive') throw new Error('AI_PROVIDER must be demo or hive.');
  const host = process.env.HOST ?? '127.0.0.1';
  const accessCode = process.env.DEMO_ACCESS_CODE;
  if ((process.env.APP_ENV === 'preview' || !['127.0.0.1','localhost','::1'].includes(host)) && (!accessCode || accessCode.length < 16)) {
    throw new Error('A remotely accessible preview requires a DEMO_ACCESS_CODE of at least 16 characters.');
  }
  let apiKey = process.env.HIVE_API_KEY;
  if (provider === 'hive' && !apiKey && process.env.HIVE_API_KEY_FILE) apiKey = (await readFile(process.env.HIVE_API_KEY_FILE, 'utf8')).trim();
  if (provider === 'hive' && !apiKey) throw new Error('Hive mode requires a backend-only key or key file.');
  return {
    databaseUrl: process.env.DATABASE_URL ?? defaultDatabaseUrl,
    port: Number(process.env.PORT ?? 3100), host, accessCode,
    provider:provider as 'demo'|'hive', apiKey,
    model: process.env.HIVE_MODEL ?? 'deepseek-ai/deepseek-v4.1-flash-1017',
    reasoningEffort: process.env.HIVE_REASONING_EFFORT ?? 'none',
    webDist: process.env.WEB_DIST,
    origins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:8081,http://127.0.0.1:8081,http://localhost:8082,http://127.0.0.1:8082').split(',')
  };
}
