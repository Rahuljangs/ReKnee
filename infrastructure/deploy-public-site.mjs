#!/usr/bin/env node
// Firebase Hosting REST deployment: https://firebase.google.com/docs/hosting/api-deploy
import { createRequire } from 'node:module';
import { readFile, readdir, lstat, mkdir, writeFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderPublicFirebaseConfig } from './public-firebase-config.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'apps/api/package.json'));
const {cert}=require('firebase-admin/app');
const project='reeknee';
const directory=join(root,'apps/public-site/public');
const manifest=JSON.parse(await readFile(join(root,'apps/public-site/firebase.json'),'utf8'));
// This separate file is Firebase's browser config, not the Admin service account.
// Render in memory; keep the tracked source template free of credential literals.
const webConfig=JSON.parse(await readFile(join(homedir(),'.config/reeknee/firebase/web-config.json'),'utf8'));
const keyPath=process.env.FIREBASE_SERVICE_ACCOUNT_FILE??join(homedir(),'.config/reeknee/firebase/service-account.json');
const key=JSON.parse(await readFile(keyPath,'utf8'));
if(key.project_id!==project||key.type!=='service_account')throw new Error('Wrong Firebase project credential.');
const compressed=new Map(),files={};
async function collect(dir){
  for(const name of await readdir(dir)){
    if(name.startsWith('.'))throw new Error('Hidden file in public directory.');
    const path=join(dir,name),stat=await lstat(path);
    if(stat.isSymbolicLink())throw new Error('Symlink in public directory.');
    if(stat.isDirectory()){await collect(path);continue;}
    if(!/\.(html|css|js|svg|png|webp|ico|txt|json)$/.test(name)||/service.?account|credentials|\.env/i.test(name))throw new Error('Unexpected public file.');
    const publicPath='/'+relative(directory,path).split('\\').join('/');
    let bytes=await readFile(path);
    if(publicPath==='/config.js')bytes=Buffer.from(renderPublicFirebaseConfig(bytes.toString('utf8'),webConfig));
    if(bytes.includes(Buffer.from('-----BEGIN PRIVATE KEY-----'))||bytes.includes(Buffer.from('"private_key"')))throw new Error('Private credential detected.');
    const gz=gzipSync(bytes,{level:9}),hash=createHash('sha256').update(gz).digest('hex');
    files[publicPath]=hash;compressed.set(hash,gz);
  }
}
await collect(directory);
if(!files['/index.html']||!files['/privacy.html']||!files['/support.html']||!files['/delete-account.html']||!files['/config.js'])throw new Error('Required pages missing.');
if([...compressed.values()].reduce((sum,b)=>sum+b.length,0)>50*1024*1024)throw new Error('Unexpected upload size.');
const config={headers:manifest.hosting.headers.map(rule=>({glob:rule.source,headers:Object.fromEntries(rule.headers.map(header=>[header.key,header.value]))}))};
if(!process.argv.includes('--deploy')){
  console.log(JSON.stringify({dryRun:true,project,files:Object.keys(files),credentialChecked:true}));
  process.exit(0);
}
const token=await cert(key).getAccessToken();
const base='https://firebasehosting.googleapis.com/v1beta1/';
async function request(path,method='GET',body){
  const response=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token.access_token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new Error(`Hosting ${method} failed (${response.status}).`);
  return response.json();
}
const version=await request(`sites/${project}/versions`,'POST',{config});
if(!version.name?.startsWith(`sites/${project}/versions/`))throw new Error('Unexpected hosting version.');
const upload=await request(`${version.name}:populateFiles`,'POST',{files});
const url=new URL(upload.uploadUrl);
if(url.protocol!=='https:'||url.hostname!=='upload-firebasehosting.googleapis.com')throw new Error('Unexpected upload destination.');
for(const hash of upload.uploadRequiredHashes??[]){
  const bytes=compressed.get(hash);if(!bytes)throw new Error('Unknown required file.');
  const response=await fetch(`${upload.uploadUrl}/${hash}`,{method:'POST',headers:{Authorization:`Bearer ${token.access_token}`,'Content-Type':'application/octet-stream'},body:bytes,signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new Error(`Hosting upload failed (${response.status}).`);
}
const finalized=await request(`${version.name}?update_mask=status`,'PATCH',{status:'FINALIZED'});
if(finalized.status!=='FINALIZED')throw new Error('Version did not finalize.');
const release=await request(`sites/${project}/releases?versionName=${encodeURIComponent(version.name)}`,'POST');
const receipt={url:`https://${project}.web.app`,release:release.name,version:version.name,releaseTime:release.releaseTime,fileCount:Object.keys(files).length};
const receiptDir=join(root,'artifacts/deployments');await mkdir(receiptDir,{recursive:true});
await writeFile(join(receiptDir,'firebase-hosting.json'),JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify(receipt));
