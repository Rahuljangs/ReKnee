import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { renderPublicFirebaseConfig, validatePublicFirebaseConfig } from '../../../infrastructure/public-firebase-config.mjs';

const template=await readFile(new URL('../public/config.js',import.meta.url),'utf8');
const browser={apiKey:'synthetic-public-browser-key',authDomain:'reeknee.firebaseapp.com',projectId:'reeknee',storageBucket:'reeknee.firebasestorage.app',messagingSenderId:'12345',appId:'1:12345:web:abcdef'};

test('tracked template stays unconfigured; rendered browser config contains only the original public settings',()=>{
  const local={};runInNewContext(template,{window:local});
  assert.equal(local.REEKNEE_PUBLIC_CONFIG.firebase,null);
  const deployed={};runInNewContext(renderPublicFirebaseConfig(template,browser),{window:deployed});
  assert.deepEqual(JSON.parse(JSON.stringify(deployed.REEKNEE_PUBLIC_CONFIG.firebase)),browser);
  assert.equal(Object.isFrozen(deployed.REEKNEE_PUBLIC_CONFIG),true);
  for(const [key,value] of Object.entries(local.REEKNEE_PUBLIC_CONFIG))if(key!=='firebase')assert.deepEqual(deployed.REEKNEE_PUBLIC_CONFIG[key],value);
  assert.match(template,/firebase: null/);
  assert.equal(template.includes(browser.apiKey),false);
});

test('Admin credentials and extra secret fields are rejected rather than partially copied',()=>{
  for(const value of [null,[],{type:'service_account',project_id:'reeknee',private_key:'synthetic-private-value'},
    {...browser,private_key:'synthetic-private-value'},{...browser,access_token:'synthetic-token'},
    {...browser,client_email:'synthetic@example.invalid'}]) {
    assert.throws(()=>renderPublicFirebaseConfig(template,value),/only the six public/);
  }
});

test('project, auth host, bucket, app identity and required values must match before deployment',()=>{
  for(const value of [{...browser,projectId:'another-project'},{...browser,authDomain:'untrusted.example'},
    {...browser,storageBucket:'other.firebasestorage.app'},{...browser,appId:'1:999:web:abcdef'},
    {...browser,apiKey:''},{...browser,appId:undefined}])assert.throws(()=>validatePublicFirebaseConfig(value));
});

test('public config cannot inject executable content or private key material through an allowed field',()=>{
  for(const apiKey of ['synthetic\"};globalThis.injected=true;//','-----BEGIN PRIVATE KEY-----','synthetic\nprivate-value']) {
    assert.throws(()=>renderPublicFirebaseConfig(template,{...browser,apiKey}),/Invalid public/);
  }
});

test('missing, repeated or already populated Firebase placeholders fail closed',()=>{
  for(const value of [template.replace('firebase: null','firebase: {}'),template.replace('@deployment-firebase-public-config','@deployment-firebase-public-config-changed'),template+'\n'+template,
    template+'\nconst other = {firebase: null};',renderPublicFirebaseConfig(template,browser)]) {
    assert.throws(()=>renderPublicFirebaseConfig(value,browser),/exactly one/);
  }
});
