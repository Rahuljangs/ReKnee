import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { commandSchema, chatRequestSchema } from '@reeknee/contracts';
import type { ActivityLog, AppNotification, ChatRequest, ChatResponse, Command, CommandResult, Concern, Followup, MemoryFact, Message, Observation, Plan, Preferences, Profile, SessionResponse, Snapshot } from '@reeknee/contracts';
import { initialMigration } from './migration.ts';
import { defaultPreferences, demoProfile, resources } from './seed.ts';

export class DomainError extends Error {
  constructor(public readonly status:number, public readonly code:string, message:string) { super(message); this.name='DomainError'; }
}
export type ChatTurnClaim = {status:'claimed';snapshot:Snapshot;leaseId:string}|{status:'completed';response:ChatResponse}|{status:'busy'};
export interface FollowupProcessingResult { delivered:number;rescheduled:number;skipped:number }
export interface Store {
  pool:Pool;
  migrate():Promise<void>;
  createDemoSession():Promise<SessionResponse>;
  resolveSession(token:string):Promise<string|null>;
  revokeSession(token:string):Promise<void>;
  deleteAccount(userId:string):Promise<void>;
  getSnapshot(userId:string):Promise<Snapshot>;
  execute(userId:string,command:Command,origin?:'ui'|'chat',leaseId?:string):Promise<CommandResult>;
  appendMessage(userId:string,message:Message):Promise<void>;
  getChatTurn(userId:string,messageId:string):Promise<ChatResponse|null>;
  beginChatTurn(userId:string,request:ChatRequest):Promise<ChatTurnClaim>;
  finishChatTurn(userId:string,messageId:string,response:ChatResponse,leaseId?:string):Promise<void>;
  failChatTurn(userId:string,messageId:string,leaseId?:string):Promise<void>;
  processDueFollowups(now?:Date):Promise<FollowupProcessingResult>;
  close():Promise<void>;
}
type UserRow = {id:string;revision:number;profile:Profile;preferences:Preferences};
type ChatRow = {fingerprint:string;status:'running'|'completed'|'failed';lease_id:string;lease_expires_at:Date;response:ChatResponse|null};
const json=(value:unknown)=>JSON.stringify(value);
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const nowIso=()=>new Date().toISOString();
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Stable object key order makes request idempotency independent of JSON transport ordering.
function canonical(value:unknown):string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value==='object') return `{${Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function notFound(entity:string):never { throw new DomainError(404,'NOT_FOUND',`${entity} was not found.`); }
function versionMatches(actual:number,expected:number) { if(actual!==expected) throw new DomainError(409,'VERSION_CONFLICT','This item changed. Refresh and try again.'); }
function quietAt(date:Date,prefs:Preferences):boolean {
  if(prefs.quietStart===prefs.quietEnd) return false;
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:prefs.timezone,hour:'2-digit',hourCycle:'h23'}).format(date));
  return prefs.quietStart<prefs.quietEnd ? hour>=prefs.quietStart&&hour<prefs.quietEnd : hour>=prefs.quietStart||hour<prefs.quietEnd;
}
// Search UTC minutes rather than guessing timezone offsets; handles DST and half-hour zones.
export function nextAllowedTime(date:Date,prefs:Preferences):Date {
  if(!quietAt(date,prefs)) return date;
  let candidate=new Date(Math.floor(date.getTime()/60000)*60000+60000);
  for(let i=0;i<26*60;i++,candidate=new Date(candidate.getTime()+60000)) if(!quietAt(candidate,prefs)) return candidate;
  throw new DomainError(422,'QUIET_HOURS','Could not find a delivery time outside quiet hours.');
}

export function createStore(databaseUrl:string):Store {
  const pool=new Pool({connectionString:databaseUrl,max:12,connectionTimeoutMillis:10000,idleTimeoutMillis:30000});
  // Avoid crashing the process on a dropped idle connection; requests still receive errors.
  pool.on('error',()=>{});

  async function transaction<T>(userId:string|undefined,fn:(client:PoolClient,user?:UserRow)=>Promise<T>):Promise<T> {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      let user:UserRow|undefined;
      if(userId) {
        if(!uuidPattern.test(userId)) notFound('User');
        const result=await client.query<UserRow>('SELECT id, revision, profile, preferences FROM rk_users WHERE id=$1 FOR UPDATE',[userId]);
        user=result.rows[0]; if(!user) notFound('User');
      }
      const value=await fn(client,user);
      await client.query('COMMIT'); return value;
    } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
  }
  async function bump(client:PoolClient,userId:string) {await client.query('UPDATE rk_users SET revision=revision+1 WHERE id=$1',[userId]);}
  async function audit(client:PoolClient,userId:string,action:string,origin:string,entityId:string|null,data:unknown,sourceMessageId:string|null=null) {
    await client.query('INSERT INTO rk_audit(id,user_id,action,origin,entity_id,source_message_id,data) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),userId,action,origin,entityId,sourceMessageId,json(data)]);
  }
  async function list<T>(client:PoolClient,table:string,userId:string):Promise<T[]> {
    // Table names are internal constants, never caller-controlled.
    const order=table==='rk_activity_logs'?'sequence':"data->>'createdAt',id";
    const result=await client.query<{data:T}>(`SELECT data FROM ${table} WHERE user_id=$1 ORDER BY ${order}`,[userId]);
    return result.rows.map(row=>row.data);
  }
  async function get<T>(client:PoolClient,table:string,userId:string,id:string):Promise<T> {
    const result=await client.query<{data:T}>(`SELECT data FROM ${table} WHERE user_id=$1 AND id=$2`,[userId,id]);
    if(!result.rows[0]) notFound('Item'); return result.rows[0].data;
  }
  async function snapshot(client:PoolClient,userId:string):Promise<Snapshot> {
    const result=await client.query<UserRow>('SELECT id,revision,profile,preferences FROM rk_users WHERE id=$1',[userId]);
    const user=result.rows[0]; if(!user) notFound('User');
    const concerns=await list<Concern>(client,'rk_concerns',userId);
    const observations=await list<Observation>(client,'rk_observations',userId);
    const plans=await list<Plan>(client,'rk_plans',userId);
    const logs=await list<ActivityLog>(client,'rk_activity_logs',userId);
    const followups=await list<Followup>(client,'rk_followups',userId);
    const notifications=await list<AppNotification>(client,'rk_notifications',userId);
    const messages=await list<Message>(client,'rk_messages',userId);
    const provenance=await client.query<{id:string;action:string;created_at:Date}>('SELECT id,action,created_at FROM rk_audit WHERE user_id=$1 AND action IN (\'profile.update\',\'preferences.update\',\'demo.seed\') ORDER BY created_at,id',[userId]);
    const sourcesFor=(action:string)=>provenance.rows.filter(row=>row.action===action||row.action==='demo.seed');
    const profileSources=sourcesFor('profile.update'); const preferenceSources=sourcesFor('preferences.update');
    const memories:MemoryFact[]=[
      {key:'profile',kind:'profile',text:`${user.profile.name}; ${user.profile.side} side; ${user.profile.procedure}. Graft: ${user.profile.graftType??'unknown'}. Surgery date: ${user.profile.surgeryDate??'unknown'}. Reported restrictions: ${user.profile.restrictions.length?user.profile.restrictions.join('; '):'none recorded — not confirmation of unrestricted activity'}.`,sourceIds:profileSources.map(source=>source.id),updatedAt:profileSources.at(-1)?.created_at.toISOString()??nowIso()},
      {key:'preferences',kind:'preference',text:`${user.preferences.language}; ${user.preferences.responseStyle}; ${user.preferences.encouragement} encouragement. Follow-ups ${user.preferences.followupsEnabled?'enabled':'disabled'}; ${user.preferences.timezone}; quiet hours ${user.preferences.quietStart}:00–${user.preferences.quietEnd}:00.`,sourceIds:preferenceSources.map(source=>source.id),updatedAt:preferenceSources.at(-1)?.created_at.toISOString()??nowIso()},
      ...concerns.map((concern):MemoryFact=>({key:`concern:${concern.id}`,kind:'concern',text:`User-reported ${concern.title} (${concern.side}, ${concern.bodyRegion}): ${concern.details}. Status: ${concern.status}; revision ${concern.version}. A resolved report is not clinical clearance.`,sourceIds:[concern.id,...(concern.sourceMessageId?[concern.sourceMessageId]:[]),...observations.filter(item=>item.concernId===concern.id).map(item=>item.id)],updatedAt:concern.updatedAt})),
      ...plans.map((plan):MemoryFact=>({key:`plan:${plan.id}`,kind:'plan',text:`${plan.title}; ${plan.kind}; ${plan.status}; revision ${plan.version}. Source: ${plan.sourceLabel}. Latest task reports: ${plan.tasks.map(task=>{const log=logs.filter(item=>item.planId===plan.id&&item.taskId===task.id).at(-1);return `${task.title}: ${log?(log.completed?'reported completed':'reported incomplete'):'not logged'}`;}).join('; ')}.`,sourceIds:[plan.id,...logs.filter(item=>item.planId===plan.id).map(item=>item.id)],updatedAt:logs.filter(item=>item.planId===plan.id).at(-1)?.createdAt??plan.createdAt})),
    ];
    return {revision:user.revision,serverTime:nowIso(),profile:user.profile,preferences:user.preferences,concerns,observations,plans,logs,followups,notifications,memories,messages,resources};
  }
  async function saveFollowup(client:PoolClient,userId:string,item:Followup) {
    await client.query('UPDATE rk_followups SET status=$3,due_at=$4,data=$5 WHERE user_id=$1 AND id=$2',[userId,item.id,item.status,item.dueAt,json(item)]);
  }
  async function cancelScheduled(client:PoolClient,userId:string,concernId?:string) {
    const result=await client.query<{data:Followup}>('SELECT data FROM rk_followups WHERE user_id=$1 AND status=\'scheduled\' AND ($2::uuid IS NULL OR concern_id=$2)',[userId,concernId??null]);
    for(const row of result.rows) await saveFollowup(client,userId,{...row.data,status:'cancelled'});
  }
  async function insertMessage(client:PoolClient,userId:string,message:Message):Promise<boolean> {
    if(!uuidPattern.test(message.id)||!['user','assistant'].includes(message.role)||!message.content.trim()||message.content.length>24000||!Number.isFinite(Date.parse(message.createdAt))) throw new DomainError(422,'INVALID_MESSAGE','Message is invalid.');
    const existing=await client.query<{data:Message}>('SELECT data FROM rk_messages WHERE user_id=$1 AND id=$2',[userId,message.id]);
    if(existing.rows[0]) {
      if(canonical(existing.rows[0].data)!==canonical(message)) throw new DomainError(409,'MESSAGE_CONFLICT','This message ID already has different content.');
      return false;
    }
    await client.query('INSERT INTO rk_messages(user_id,id,role,data,created_at) VALUES($1,$2,$3,$4,$5)',[userId,message.id,message.role,json(message),message.createdAt]);
    return true;
  }

  const store:Store={
    pool,
    async migrate() {
      const client=await pool.connect();
      try {await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(1784520231)');await client.query(initialMigration);await client.query('COMMIT');}
      catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    },
    async createDemoSession() {
      return transaction(undefined,async client=>{
        const userId=randomUUID(),token=randomBytes(32).toString('base64url');
        const expiresAt=new Date(Date.now()+30*24*60*60*1000).toISOString();
        await client.query('INSERT INTO rk_users(id,profile,preferences) VALUES($1,$2,$3)',[userId,json(demoProfile),json(defaultPreferences)]);
        await client.query('INSERT INTO rk_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[hash(token),userId,expiresAt]);
        const plan:Plan={id:randomUUID(),title:'Get to know your recovery',kind:'learning',status:'active',version:1,sourceLabel:'Educational demo; resources are reference only, not a prescribed rehabilitation plan',tasks:[{id:randomUUID(),title:'Learn what an ACL does',detail:'Read the patient overview and save any questions for your own care team.',resourceId:'aaos-acl-patient-summary'},{id:randomUUID(),title:'Collect your own instructions',detail:'Have your surgeon or physiotherapist confirm your procedure, restrictions, and current rehabilitation plan.'},{id:randomUUID(),title:'Learn how progression is assessed',detail:'Use this clinical reference to prepare questions; it does not authorize exercise progression.',resourceId:'aspetar-aclr-guideline'}],createdAt:nowIso()};
        await client.query('INSERT INTO rk_plans(user_id,id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);
        await client.query('INSERT INTO rk_plan_revisions(user_id,plan_id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);
        await audit(client,userId,'demo.seed','system',plan.id,{synthetic:true,profile:demoProfile,preferences:defaultPreferences});
        return {token,expiresAt,snapshot:await snapshot(client,userId)};
      });
    },
    async resolveSession(token) {
      if(typeof token!=='string'||token.length<32||token.length>256) return null;
      const result=await pool.query<{user_id:string}>('SELECT user_id FROM rk_sessions WHERE token_hash=$1 AND expires_at>now()',[hash(token)]);
      return result.rows[0]?.user_id??null;
    },
    async revokeSession(token) {
      if(typeof token!=='string'||token.length>256) return;
      const tokenHash=hash(token);
      const result=await pool.query<{user_id:string}>('SELECT user_id FROM rk_sessions WHERE token_hash=$1',[tokenHash]);
      if(result.rows[0]) await transaction(result.rows[0].user_id,async client=>{await client.query('DELETE FROM rk_sessions WHERE token_hash=$1',[tokenHash]);});
    },
    async deleteAccount(userId) {
      await transaction(userId,async client=>{await client.query('DELETE FROM rk_users WHERE id=$1',[userId]);});
    },
    async getSnapshot(userId) {return transaction(userId,client=>snapshot(client,userId));},
    async execute(userId,input,origin='ui',leaseId) {
      const parsed=commandSchema.safeParse(input);
      if(!parsed.success) throw new DomainError(422,'INVALID_COMMAND','The command is invalid.');
      const command=parsed.data, fingerprint=hash(canonical({command,origin}));
      return transaction(userId,async(client,user)=>{
        if(origin==='chat'&&!command.sourceMessageId) throw new DomainError(422,'SOURCE_REQUIRED','Chat changes must reference the user message that requested them.');
        if(command.sourceMessageId) {
          const source=await client.query('SELECT 1 FROM rk_messages WHERE user_id=$1 AND id=$2 AND role=\'user\'',[userId,command.sourceMessageId]);
          if(!source.rowCount) throw new DomainError(422,'INVALID_SOURCE','The source must be a user message in this account.');
        }
        if(origin==='chat') {
          const found=await client.query<ChatRow>('SELECT status,lease_id,lease_expires_at FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,command.sourceMessageId]);
          const turn=found.rows[0];
          if(!leaseId||!turn||turn.status!=='running'||turn.lease_id!==leaseId||turn.lease_expires_at.getTime()<=Date.now()) throw new DomainError(409,'CHAT_LEASE_LOST','This chat generation is no longer current.');
        }
        const duplicate=await client.query<{fingerprint:string;response:CommandResult}>('SELECT fingerprint,response FROM rk_operations WHERE user_id=$1 AND operation_id=$2',[userId,command.operationId]);
        if(duplicate.rows[0]) {
          if(duplicate.rows[0].fingerprint!==fingerprint) throw new DomainError(409,'OPERATION_CONFLICT','This operation ID was used for a different request.');
          return {...duplicate.rows[0].response,snapshot:await snapshot(client,userId),duplicate:true};
        }
        const stamp=nowIso();let entityId:string|undefined;
        switch(command.type) {
          case 'concern.create': {
            const concern:Concern={id:randomUUID(),...command.payload,status:'open',version:1,sourceMessageId:command.sourceMessageId??null,createdAt:stamp,updatedAt:stamp};
            entityId=concern.id;
            await client.query('INSERT INTO rk_concerns(user_id,id,version,data) VALUES($1,$2,$3,$4)',[userId,concern.id,1,json(concern)]);
            const observation:Observation={id:randomUUID(),concernId:concern.id,text:command.payload.details||command.payload.title,side:concern.side,sourceMessageId:command.sourceMessageId??null,origin,createdAt:stamp};
            await client.query('INSERT INTO rk_observations(user_id,id,concern_id,data) VALUES($1,$2,$3,$4)',[userId,observation.id,concern.id,json(observation)]);
            break;
          }
          case 'concern.update': {
            const old=await get<Concern>(client,'rk_concerns',userId,command.entityId);versionMatches(old.version,command.expectedVersion);
            const concern:Concern={...old,...command.payload,version:old.version+1,sourceMessageId:command.sourceMessageId??null,updatedAt:stamp};entityId=concern.id;
            await client.query('UPDATE rk_concerns SET version=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,concern.id,concern.version,json(concern)]);
            const observation:Observation={id:randomUUID(),concernId:concern.id,text:Object.entries(command.payload).map(([key,value])=>`${key}: ${value}`).join('; '),side:concern.side,sourceMessageId:command.sourceMessageId??null,origin,createdAt:stamp};
            await client.query('INSERT INTO rk_observations(user_id,id,concern_id,data) VALUES($1,$2,$3,$4)',[userId,observation.id,concern.id,json(observation)]);
            await cancelScheduled(client,userId,concern.id);break;
          }
          case 'plan.create': {
            for(const task of command.payload.tasks) if(task.resourceId&&!resources.some(resource=>resource.id===task.resourceId)) throw new DomainError(422,'INVALID_RESOURCE','The referenced resource is not in the library.');
            const plan:Plan={id:randomUUID(),...command.payload,tasks:command.payload.tasks.map(task=>({...task,id:randomUUID()})),version:1,status:command.payload.kind==='clinician_routine'?'pending_review':'active',createdAt:stamp};entityId=plan.id;
            await client.query('INSERT INTO rk_plans(user_id,id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);
            await client.query('INSERT INTO rk_plan_revisions(user_id,plan_id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);break;
          }
          case 'plan.status': {
            const old=await get<Plan>(client,'rk_plans',userId,command.entityId);versionMatches(old.version,command.expectedVersion);
            if(old.kind==='clinician_routine') throw new DomainError(403,'CLINICIAN_REVIEW_REQUIRED','A clinician routine needs verified clinical review before patient activation or completion.');
            const plan:Plan={...old,status:command.payload.status,version:old.version+1};entityId=plan.id;
            await client.query('UPDATE rk_plans SET version=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,plan.id,plan.version,json(plan)]);
            await client.query('INSERT INTO rk_plan_revisions(user_id,plan_id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,plan.version,json(plan)]);break;
          }
          case 'plan.revise': {
            const old=await get<Plan>(client,'rk_plans',userId,command.entityId);versionMatches(old.version,command.expectedVersion);
            const seenIds=new Set<string>();
            for(const task of command.payload.tasks) {
              if(task.id&&!old.tasks.some(existing=>existing.id===task.id)) throw new DomainError(422,'INVALID_TASK','A retained task ID must belong to this plan.');
              if(task.id&&seenIds.has(task.id)) throw new DomainError(422,'DUPLICATE_TASK','A plan cannot contain the same task twice.');
              if(task.id) seenIds.add(task.id);
              if(task.resourceId&&!resources.some(resource=>resource.id===task.resourceId)) throw new DomainError(422,'INVALID_RESOURCE','The referenced resource is not in the library.');
            }
            const tasks=command.payload.tasks.map(task=>{
              const previous=old.tasks.find(existing=>existing.id===task.id);
              const unchanged=previous&&previous.title===task.title&&previous.detail===task.detail&&previous.resourceId===task.resourceId;
              // Task identity represents its meaning. Edited work must not inherit old completion.
              return {...task,id:unchanged?previous.id:randomUUID()};
            });
            const plan:Plan={...old,...command.payload,tasks,version:old.version+1,status:old.kind==='clinician_routine'?'pending_review':old.status==='completed'?'paused':old.status};entityId=plan.id;
            await client.query('UPDATE rk_plans SET version=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,plan.id,plan.version,json(plan)]);
            await client.query('INSERT INTO rk_plan_revisions(user_id,plan_id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,plan.version,json(plan)]);break;
          }
          case 'activity.log': {
            const plan=await get<Plan>(client,'rk_plans',userId,command.payload.planId);
            versionMatches(plan.version,command.payload.expectedPlanVersion);
            if(!plan.tasks.some(task=>task.id===command.payload.taskId)) throw new DomainError(422,'INVALID_TASK','This task does not belong to this plan.');
            if(plan.status!=='active') throw new DomainError(409,'PLAN_INACTIVE','Only active plan tasks can be logged.');
            const {expectedPlanVersion:_,...payload}=command.payload;
            const log:ActivityLog={id:randomUUID(),...payload,planVersion:plan.version,createdAt:stamp};entityId=log.id;
            await client.query('INSERT INTO rk_activity_logs(user_id,id,plan_id,task_id,data) VALUES($1,$2,$3,$4,$5)',[userId,log.id,log.planId,log.taskId,json(log)]);break;
          }
          case 'followup.schedule': {
            if(!user!.preferences.followupsEnabled) throw new DomainError(409,'FOLLOWUPS_DISABLED','Enable follow-ups before scheduling one.');
            const concern=await get<Concern>(client,'rk_concerns',userId,command.payload.concernId);versionMatches(concern.version,command.payload.expectedVersion);
            if(concern.status==='user_reports_resolved') throw new DomainError(409,'CONCERN_RESOLVED','Reopen this concern before scheduling a follow-up.');
            const requested=new Date(command.payload.dueAt);
            if(requested.getTime()<=Date.now()) throw new DomainError(422,'INVALID_DUE_TIME','A follow-up must be scheduled in the future.');
            const dueAt=nextAllowedTime(requested,user!.preferences).toISOString();
            await cancelScheduled(client,userId,concern.id);
            const followup:Followup={id:randomUUID(),concernId:concern.id,concernVersion:concern.version,dueAt,status:'scheduled',createdAt:stamp};entityId=followup.id;
            await client.query('INSERT INTO rk_followups(user_id,id,concern_id,concern_version,due_at,status,data) VALUES($1,$2,$3,$4,$5,$6,$7)',[userId,followup.id,concern.id,concern.version,dueAt,'scheduled',json(followup)]);break;
          }
          case 'followup.cancel': {
            const followup=await get<Followup>(client,'rk_followups',userId,command.entityId);entityId=followup.id;
            if(followup.status==='scheduled') await saveFollowup(client,userId,{...followup,status:'cancelled'});break;
          }
          case 'preferences.update': {
            const preferences={...user!.preferences,...command.payload};
            await client.query('UPDATE rk_users SET preferences=$2 WHERE id=$1',[userId,json(preferences)]);
            if(!preferences.followupsEnabled) await cancelScheduled(client,userId);break;
          }
          case 'profile.update': {
            const profile={...user!.profile,...command.payload};
            await client.query('UPDATE rk_users SET profile=$2 WHERE id=$1',[userId,json(profile)]);
            if(command.payload.side!==undefined&&command.payload.side!==user!.profile.side) await cancelScheduled(client,userId);break;
          }
          case 'notification.read': {
            const notification=await get<AppNotification>(client,'rk_notifications',userId,command.entityId);entityId=notification.id;
            await client.query('UPDATE rk_notifications SET data=$3 WHERE user_id=$1 AND id=$2',[userId,notification.id,json({...notification,read:true})]);break;
          }
          default: {const unhandled:never=command;throw new DomainError(422,'UNKNOWN_COMMAND',`Unsupported command: ${String(unhandled)}`);}
        }
        await audit(client,userId,command.type,origin,entityId??null,{operationId:command.operationId,payload:command.payload,...('expectedVersion' in command?{expectedVersion:command.expectedVersion}:{})},command.sourceMessageId??null);
        await bump(client,userId);
        const response:CommandResult={snapshot:await snapshot(client,userId),duplicate:false,...(entityId?{entityId}:{})};
        await client.query('INSERT INTO rk_operations(user_id,operation_id,fingerprint,response) VALUES($1,$2,$3,$4)',[userId,command.operationId,fingerprint,json(response)]);
        return response;
      });
    },
    async appendMessage(userId,message) {
      await transaction(userId,async client=>{if(await insertMessage(client,userId,message)) {await bump(client,userId);await audit(client,userId,'message.append','chat',message.id,{role:message.role});}});
    },
    async getChatTurn(userId,messageId) {
      if(!uuidPattern.test(messageId)) return null;
      return transaction(userId,async client=>{const result=await client.query<ChatRow>('SELECT response,status FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,messageId]);return result.rows[0]?.status==='completed'?result.rows[0].response:null;});
    },
    async beginChatTurn(userId,input) {
      const parsed=chatRequestSchema.safeParse(input);if(!parsed.success) throw new DomainError(422,'INVALID_MESSAGE','The chat request is invalid.');
      const request=parsed.data,fingerprint=hash(canonical(request));
      return transaction(userId,async client=>{
        const found=await client.query<ChatRow>('SELECT * FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,request.messageId]);
        const existing=found.rows[0];
        if(existing?.fingerprint!==undefined&&existing.fingerprint!==fingerprint) throw new DomainError(409,'MESSAGE_CONFLICT','This message ID was used for a different request.');
        if(existing?.status==='completed'&&existing.response) return {status:'completed',response:{...existing.response,replayed:true}};
        if(existing?.status==='running'&&existing.lease_expires_at.getTime()>Date.now()) return {status:'busy'};
        const another=await client.query('SELECT 1 FROM rk_chat_turns WHERE user_id=$1 AND message_id<>$2 AND status=\'running\' AND lease_expires_at>$3 LIMIT 1',[userId,request.messageId,nowIso()]);
        if(another.rowCount) return {status:'busy'};
        const leaseId=randomUUID();const expiresAt=new Date(Date.now()+120000).toISOString();
        if(existing) await client.query('UPDATE rk_chat_turns SET status=\'running\',lease_id=$3,lease_expires_at=$4,updated_at=now() WHERE user_id=$1 AND message_id=$2',[userId,request.messageId,leaseId,expiresAt]);
        else {
          const prior=await client.query<{data:Message}>('SELECT data FROM rk_messages WHERE user_id=$1 AND id=$2',[userId,request.messageId]);
          if(prior.rows[0]&&(prior.rows[0].data.role!=='user'||prior.rows[0].data.content!==request.content)) throw new DomainError(409,'MESSAGE_CONFLICT','This message ID was used for a different message.');
          if(!prior.rows[0]) await insertMessage(client,userId,{id:request.messageId,role:'user',content:request.content,createdAt:nowIso()});
          await client.query('INSERT INTO rk_chat_turns(user_id,message_id,fingerprint,status,lease_id,lease_expires_at) VALUES($1,$2,$3,\'running\',$4,$5)',[userId,request.messageId,fingerprint,leaseId,expiresAt]);
          await bump(client,userId);await audit(client,userId,'chat.begin','chat',request.messageId,{},request.messageId);
        }
        return {status:'claimed',snapshot:await snapshot(client,userId),leaseId};
      });
    },
    async finishChatTurn(userId,messageId,response,leaseId) {
      await transaction(userId,async client=>{
        const found=await client.query<ChatRow>('SELECT * FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,messageId]);
        const turn=found.rows[0];if(!turn) notFound('Chat turn');
        if(turn.status==='completed') return;
        if(!leaseId||turn.status!=='running'||turn.lease_id!==leaseId||turn.lease_expires_at.getTime()<=Date.now()) throw new DomainError(409,'CHAT_LEASE_LOST','This chat generation is no longer current.');
        if(response.message.role!=='assistant') throw new DomainError(422,'INVALID_MESSAGE','Chat completion requires an assistant message.');
        await insertMessage(client,userId,response.message);await bump(client,userId);
        await audit(client,userId,'chat.finish','chat',response.message.id,{provider:response.provider},messageId);
        const completed={...response,replayed:false,snapshot:await snapshot(client,userId)};
        await client.query('UPDATE rk_chat_turns SET status=\'completed\',response=$3,updated_at=now() WHERE user_id=$1 AND message_id=$2',[userId,messageId,json(completed)]);
      });
    },
    async failChatTurn(userId,messageId,leaseId) {
      if(!leaseId) throw new DomainError(409,'CHAT_LEASE_LOST','A lease is required to change a chat turn.');
      await transaction(userId,async client=>{await client.query('UPDATE rk_chat_turns SET status=\'failed\',updated_at=now() WHERE user_id=$1 AND message_id=$2 AND status=\'running\' AND lease_id=$3',[userId,messageId,leaseId]);});
    },
    async processDueFollowups(date=new Date()) {
      if(!Number.isFinite(date.getTime())) throw new DomainError(422,'INVALID_TIME','Invalid processing time.');
      const totals:FollowupProcessingResult={delivered:0,rescheduled:0,skipped:0};
      const candidates=await pool.query<{user_id:string}>('SELECT DISTINCT user_id FROM rk_followups WHERE status=\'scheduled\' AND due_at<=$1',[date.toISOString()]);
      for(const candidate of candidates.rows) {
        const result=await transaction(candidate.user_id,async(client,user)=>{
          const counts:FollowupProcessingResult={delivered:0,rescheduled:0,skipped:0};
          const due=await client.query<{data:Followup}>('SELECT data FROM rk_followups WHERE user_id=$1 AND status=\'scheduled\' AND due_at<=$2 ORDER BY due_at,id',[candidate.user_id,date.toISOString()]);
          for(const {data:followup} of due.rows) {
            const concern=await get<Concern>(client,'rk_concerns',candidate.user_id,followup.concernId);
            if(!user!.preferences.followupsEnabled||concern.version!==followup.concernVersion||concern.status==='user_reports_resolved') {
              await saveFollowup(client,candidate.user_id,{...followup,status:'skipped'});counts.skipped++;
              await audit(client,candidate.user_id,'followup.skipped','scheduler',followup.id,{concernId:concern.id,reason:'consent_or_current_concern_changed'});continue;
            }
            const allowed=nextAllowedTime(date,user!.preferences);
            if(allowed.getTime()>date.getTime()) {
              await saveFollowup(client,candidate.user_id,{...followup,dueAt:allowed.toISOString()});counts.rescheduled++;
              await audit(client,candidate.user_id,'followup.rescheduled','scheduler',followup.id,{dueAt:allowed.toISOString(),reason:'quiet_hours'});continue;
            }
            // Delivery changes no clinical state. A missing reply never resolves a concern.
            const notification:AppNotification={id:randomUUID(),concernId:concern.id,title:'A check-in is ready',body:'When you have a moment, open your recovery notes and share an update.',read:false,createdAt:date.toISOString()};
            await client.query('INSERT INTO rk_notifications(user_id,id,concern_id,data) VALUES($1,$2,$3,$4)',[candidate.user_id,notification.id,concern.id,json(notification)]);
            await saveFollowup(client,candidate.user_id,{...followup,status:'delivered'});counts.delivered++;
            await audit(client,candidate.user_id,'followup.delivered','scheduler',followup.id,{notificationId:notification.id,concernVersion:concern.version});
          }
          if(due.rowCount) await bump(client,candidate.user_id);return counts;
        });
        totals.delivered+=result.delivered;totals.rescheduled+=result.rescheduled;totals.skipped+=result.skipped;
      }
      return totals;
    },
    async close(){await pool.end();},
  };
  return store;
}
