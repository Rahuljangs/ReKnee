#!/usr/bin/env node
/** Two owned synthetic accounts, one paid-provider turn at most, no public posts.
 * Runs only with --run against the pinned ReeKnee deployment. */
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'apps/api/package.json'));
const {initializeApp,cert,deleteApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
if(!process.argv.includes('--run'))throw new Error('Pass --run to authorize the bounded synthetic cloud smoke.');
const base='https://reeknee.129-154-239-50.sslip.io';
const key=JSON.parse(await readFile(join(homedir(),'.config/reeknee/firebase/service-account.json'),'utf8'));
const web=JSON.parse(await readFile(join(homedir(),'.config/reeknee/firebase/web-config.json'),'utf8'));
if(key.project_id!=='reeknee'||web.projectId!=='reeknee')throw new Error('Wrong project.');
const app=initializeApp({credential:cert(key)}),auth=getAuth(app);
const run=randomUUID(),owned=[],checks=[];let stage='start',ok=false,metrics={},aiTurns=0;
const activeManifest=join(homedir(),'.config/reeknee/firebase/cloud-smoke-active.json');
try{const old=JSON.parse(await readFile(activeManifest,'utf8'));if(!old.complete)throw new Error('Prior synthetic run needs cleanup.');}catch(error){if(error.code!=='ENOENT')throw error;}
async function record(){await writeFile(activeManifest,JSON.stringify({run,complete:false,owned}),{mode:0o600});}
function check(condition,label){if(!condition)throw new Error(label);}
async function request(path,{token,body,method=body===undefined?'GET':'POST',expected=200,stream=false}={}){
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:base,...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(stream?110000:30000)});
  check(r.status===expected,`HTTP_${r.status}_EXPECTED_${expected}`);
  return stream?r:r.json();
}
try{
  const health=await request('/health');check(health.authentication==='firebase'&&health.provider==='hive','WRONG_DEPLOYMENT');
  await request('/v1/snapshot',{expected:401});
  await request('/v1/demo-session',{body:{},expected:404});
  for(let n=0;n<2;n++){
    stage='create-synthetic-account';
    const user={uid:`reeknee-cloud-smoke-${run}-${n}`,email:`cloud.${run}.${n}@reeknee-smoke.invalid`,password:randomBytes(32).toString('base64url')+'Aa1!',token:null,bootstrapped:false};owned.push(user);await record();
    await auth.createUser({uid:user.uid,email:user.email,password:user.password,emailVerified:true});
    const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${web.apiKey}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password:user.password,returnSecureToken:true}),signal:AbortSignal.timeout(20000)});
    check(response.ok,'SIGN_IN_FAILED');user.token=(await response.json()).idToken;check(user.token,'TOKEN_MISSING');await record();
    // Record before provisioning so an interrupted request is treated as possibly committed.
    user.bootstrapped=true;await record();
    const first=await request('/v1/account/bootstrap',{token:user.token,body:{}});check(first.snapshot.profile.demo===false&&first.snapshot.profile.name==='','PROFILE_NOT_BLANK');
    check((await request('/v1/account/bootstrap',{token:user.token,body:{}})).existing===true,'BOOTSTRAP_NOT_IDEMPOTENT');
  }
  const token=owned[0].token,other=owned[1].token;
  const command=(type,payload,extra={})=>request('/v1/commands',{token,body:{operationId:randomUUID(),type,payload,...extra}});
  stage='consent';
  const blocked=await request('/v1/chat',{token,body:{messageId:randomUUID(),content:'Synthetic consent test'},expected:403});check(blocked.error.code==='AI_CONSENT_REQUIRED','CONSENT_NOT_ENFORCED');
  await request('/v1/consents/ai',{token,body:{version:'2026-11-13',accepted:true}});
  checks.push('firebase-sign-in','blank-profile','bootstrap-replay','consent-gate');
  stage='live-stream';
  const message={messageId:randomUUID(),content:'This is a synthetic software test, not a medical instruction. can u add a timer to eat apple evry morning at 9 am'};
  aiTurns++;const began=Date.now(),response=await request('/v1/chat/stream',{token,body:message,stream:true});
  check(response.headers.get('content-type')?.startsWith('text/event-stream'),'SSE_MISSING');
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',event='',visible='',complete,deltaCount=0,firstDelta;
  for(;;){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let end;
    while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
      if(line.startsWith('event: '))event=line.slice(7);
      if(line.startsWith('data: ')){const data=JSON.parse(line.slice(6));check(event!=='error','STREAM_ERROR');if(event==='delta'){firstDelta??=Date.now()-began;deltaCount++;visible+=data.text;}if(event==='complete')complete=data;}
    }
  }
  check(complete&&deltaCount>=1,'STREAM_INCOMPLETE');check(visible===complete.message.content,'STREAM_TEXT_REPLACED');
  check(!visible.includes('<think>')&&!visible.includes('<suggestions>'),'INTERNAL_MARKUP_VISIBLE');
  const reminders=complete.snapshot.reminders.filter(item=>item.enabled&&item.localTimes.includes('09:00')&&/apple/i.test(item.title+' '+item.detail));check(reminders.length===1,'APPLE_REMINDER_NOT_SAVED');
  const snapshot=await request('/v1/snapshot',{token});check(snapshot.reminders.some(item=>item.id===reminders[0].id),'SAVED_REMINDER_MISSING');
  check(!(await request('/v1/snapshot',{token:other})).reminders.length,'CROSS_ACCOUNT_LEAK');
  const replay=await request('/v1/chat',{token,body:message});check(replay.replayed===true&&replay.message.id===complete.message.id,'CHAT_REPLAY_FAILED');
  checks.push('live-stream','visible-text-stable','apple-9am-saved','snapshot-persistence','account-isolation','chat-replay');
  metrics={firstDeltaMs:firstDelta,deltaCount,turnMs:Date.now()-began};
  stage='report-and-schedule';
  const report=await request(`/v1/messages/${complete.message.id}/report`,{token,body:{reason:'other',details:'Synthetic launch smoke report; no real issue.'}});check(!report.existing,'REPORT_CREATE_FAILED');
  check((await request(`/v1/messages/${complete.message.id}/report`,{token,body:{reason:'other'}})).existing,'REPORT_REPLAY_FAILED');
  await request(`/v1/messages/${complete.message.id}/report`,{token:other,body:{reason:'other'},expected:404});
  const schedule=await request('/v1/device-reminders/schedule',{token});check(schedule.occurrences.some(item=>item.reminderId===reminders[0].id),'SCHEDULE_MISSING');check(!JSON.stringify(schedule).toLowerCase().includes('apple'),'LOCKSCREEN_HEALTH_TEXT');
  await command('reminder.update',{...reminders[0],enabled:false},{entityId:reminders[0].id,expectedVersion:reminders[0].version});
  check(!(await request('/v1/device-reminders/schedule',{token})).occurrences.some(item=>item.reminderId===reminders[0].id),'PAUSED_REMINDER_SCHEDULED');
  await request('/v1/consents/ai',{token,body:{version:'2026-11-13',accepted:false}});
  await request('/v1/chat',{token,body:{messageId:randomUUID(),content:'Synthetic withdrawn consent test'},expected:403});
  checks.push('private-report-and-dedup','canonical-schedule','paused-reminder-cancelled','consent-withdrawn');
  ok=true;
}catch(error){console.error(JSON.stringify({ok:false,stage,code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'SMOKE_FAILED'}));}
finally{
  const cleanupErrors=[];
  for(const user of owned){
    let locallyErased=!user.bootstrapped;
    try{if(user.token){const removed=await request('/v1/account',{token:user.token,method:'DELETE',body:{confirm:'DELETE'}});locallyErased=true;check(!removed.pendingProviderDeletion,'REMOTE_DELETE_PENDING');await request('/v1/snapshot',{token:user.token,expected:401});}}
    catch{cleanupErrors.push(user.uid);}
    if(locallyErased)try{await auth.deleteUser(user.uid);}catch(error){if(error.code!=='auth/user-not-found')cleanupErrors.push(user.uid);}
  }
  await deleteApp(app);ok&&=cleanupErrors.length===0;
  const result={ok,checks,...metrics,syntheticUsers:owned.length,aiTurns,cleanupErrors};
  if(!cleanupErrors.length)await writeFile(activeManifest,JSON.stringify({run,complete:true}),{mode:0o600});
  await mkdir(join(root,'artifacts/qa'),{recursive:true});await writeFile(join(root,'artifacts/qa/firebase-cloud-smoke.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));process.exitCode=ok?0:1;
}
