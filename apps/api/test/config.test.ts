import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.ts';

test('Clerk production configuration rejects missing/development credentials and mismatched issuer/origins',async()=>{
  const saved={...process.env};
  try {
    for(const key of Object.keys(process.env))if(/^(CLERK_|AUTH_MODE|APP_ENV|DEMO_ACCESS_CODE|AI_PROVIDER|HIVE_)/.test(key))delete process.env[key];
    process.env.AI_PROVIDER='demo';process.env.AUTH_MODE='clerk';
    await assert.rejects(readConfig(),/production live keys/);
    process.env.CLERK_SECRET_KEY='sk_test_synthetic';process.env.CLERK_PUBLISHABLE_KEY='pk_test_synthetic';
    await assert.rejects(readConfig(),/production live keys/);
    process.env.CLERK_SECRET_KEY='sk_live_synthetic';process.env.CLERK_PUBLISHABLE_KEY=`pk_live_${Buffer.from('clerk.reeknee.example$').toString('base64')}`;
    process.env.CLERK_ISSUER='https://clerk.other.example';process.env.CLERK_AUTHORIZED_PARTIES='https://reeknee.example';
    await assert.rejects(readConfig(),/issuer does not match/);
    process.env.CLERK_ISSUER='https://clerk.reeknee.example';process.env.CLERK_AUTHORIZED_PARTIES='http://localhost:8081';
    await assert.rejects(readConfig(),/exact HTTPS authorized origins/);
    process.env.CLERK_AUTHORIZED_PARTIES='https://reeknee.example';
    assert.equal((await readConfig()).clerk?.issuer,'https://clerk.reeknee.example');
  } finally {for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});

test('Firebase configuration pins project, forbids emulators and unapproved providers, and requires backend credentials',async()=>{
 const saved={...process.env};
 try{
  for(const key of Object.keys(process.env))if(/^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS|CLERK_|AUTH_MODE|APP_ENV|DEMO_ACCESS_CODE|AI_PROVIDER|HIVE_|ALLOWED_ORIGINS)/.test(key))delete process.env[key];
  process.env.AI_PROVIDER='demo';process.env.AUTH_MODE='firebase';await assert.rejects(readConfig(),/explicit FIREBASE_PROJECT_ID/);
  process.env.FIREBASE_PROJECT_ID='reeknee-synthetic';process.env.ALLOWED_ORIGINS='https://reeknee.example';await assert.rejects(readConfig(),/backend service account file/);
  process.env.FIREBASE_USE_ADC='true';const config=await readConfig();assert.equal(config.firebase?.projectId,'reeknee-synthetic');assert.deepEqual(config.firebase?.allowedProviders,['password','google.com']);assert.equal(config.clerk,undefined);
  process.env.FIREBASE_AUTH_EMULATOR_HOST='localhost:9099';await assert.rejects(readConfig(),/emulator is not permitted/);delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  process.env.FIREBASE_ALLOWED_PROVIDERS='anonymous';await assert.rejects(readConfig(),/providers are invalid/);process.env.FIREBASE_ALLOWED_PROVIDERS='password';
  process.env.ALLOWED_ORIGINS='http://reeknee.example';await assert.rejects(readConfig(),/exact HTTPS/);
 }finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
