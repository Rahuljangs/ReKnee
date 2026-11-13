import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { commandSchema, chatRequestSchema, aiConsentSchema, hasCurrentAiConsent, timezoneSchema } from '@reeknee/contracts';
import type { ActivityLog, AppNotification, ChatRequest, ChatResponse, Command, CommandResult, Concern, Followup, MemoryFact, Message, Observation, Plan, Preferences, Profile, SessionResponse, Snapshot,Conversation,Reminder,Checkin,CommunityChannel,CommunityCommand,CommunityFeed,CommunityThread,CommunityResult,CommunityExport,PendingCommunityItem } from '@reeknee/contracts';
import { initialMigration,identityMigration,identityClaimRecoveryMigration,providerIdentityMigration,assistantReportMigration,identityNamespaceMigration,aiConsentMigration,chatBudgetMigration,deletionLedgerMigration } from './migration.ts';
import { defaultPreferences, demoProfile, blankProfile, resources } from './seed.ts';
import {DomainError} from './errors.ts';
import {buildProgress,localDate,nextReminderOccurrence} from './recurrence.ts';
import {createCommunityService} from './community.ts';
import {createReportService} from './reports.ts';
import {nextAllowedTime} from './quietHours.ts';
import {reserveChatBudget,type ChatBudgetLimits} from './chatBudget.ts';
export type {ChatBudgetLimits} from './chatBudget.ts';
export {nextAllowedTime} from './quietHours.ts';
export {buildDeviceReminderSchedule} from './deviceSchedule.ts';
import {savedAction,describeCommittedChange} from './receipts.ts';
import type {SavedAction,CommandDraft,AuthProvider,AssistantReportInput,AssistantReportReceipt,AssistantReportMetadata,AssistantReportReview,AiProcessingConsent,AiConsentInput} from '@reeknee/contracts';
export {savedAction,describeCommittedChange} from './receipts.ts';
export {DomainError} from './errors.ts';
export {nextReminderOccurrence,localTimeInstant,buildProgress} from './recurrence.ts';
export type ChatTurnClaim = {status:'claimed';snapshot:Snapshot;leaseId:string}|{status:'completed';response:ChatResponse}|{status:'busy'};
export interface FollowupProcessingResult { delivered:number;rescheduled:number;skipped:number }
export interface AccountRecord {userId:string;snapshot:Snapshot;existing:boolean;migratedPreview?:boolean}
export interface Store {
  pool:Pool;
  migrate():Promise<void>;
  setAiConsent(userId:string,input:AiConsentInput):Promise<Snapshot>;
  requireAiConsent(userId:string):Promise<void>;
  createDemoSession():Promise<SessionResponse>;
  bindIdentityIssuer(provider:AuthProvider,issuer:string):Promise<void>;
  getOrCreateAccount(provider:AuthProvider,subject:string,initialTimezone?:string):Promise<AccountRecord>;
  claimPreviewAccount(provider:AuthProvider,subject:string,legacyPreviewToken:string):Promise<AccountRecord>;
  resolveAccount(provider:AuthProvider,subject:string):Promise<string|null>;
  deleteProviderAccount(provider:AuthProvider,subject:string):Promise<void>;
  markAccountDeletionComplete(provider:AuthProvider,subject:string):Promise<void>;
  listPendingAccountDeletions(provider:AuthProvider,limit?:number):Promise<Array<{subject:string;requestedAt:string}>>;
  reportAssistantMessage(userId:string,messageId:string,input:AssistantReportInput):Promise<AssistantReportReceipt>;
  listAssistantReports(limit?:number):Promise<AssistantReportMetadata[]>;
  getAssistantReportForReview(id:string):Promise<AssistantReportReview>;
  reviewAssistantReport(id:string,decision:'acknowledged'|'action_taken'|'dismissed',note:string):Promise<void>;
  getOrCreateClerkUser(subject:string):Promise<AccountRecord>;
  claimPreviewForClerk(subject:string,legacyPreviewToken:string):Promise<AccountRecord>;
  resolveClerkUser(subject:string):Promise<string|null>;
  deleteClerkAccount(subject:string):Promise<void>;
  markClerkAccountDeletionComplete(subject:string):Promise<void>;
  listPendingClerkAccountDeletions(limit?:number):Promise<Array<{subject:string;requestedAt:string}>>;
  resolveSession(token:string):Promise<string|null>;
  revokeSession(token:string):Promise<void>;
  deleteAccount(userId:string):Promise<void>;
  getSnapshot(userId:string):Promise<Snapshot>;
  execute(userId:string,command:Command,origin?:'ui'|'chat',leaseId?:string):Promise<CommandResult>;
  appendMessage(userId:string,message:Message):Promise<void>;
  getChatTurn(userId:string,messageId:string):Promise<ChatResponse|null>;
  getCommittedChatActions(userId:string,messageId:string):Promise<{actions:SavedAction[];changes:string[]}>;
  beginChatTurn(userId:string,request:ChatRequest,requireAiConsent?:boolean,budgetLimits?:ChatBudgetLimits):Promise<ChatTurnClaim>;
  finishChatTurn(userId:string,messageId:string,response:ChatResponse,leaseId?:string):Promise<ChatResponse>;
  failChatTurn(userId:string,messageId:string,leaseId?:string):Promise<void>;
  processDueFollowups(now?:Date):Promise<FollowupProcessingResult>;
  processDueReminders(now?:Date):Promise<FollowupProcessingResult>;
  getCommunityFeed(userId:string,channelId?:CommunityChannel,limit?:number):Promise<CommunityFeed>;
  getCommunityThread(userId:string,postId:string):Promise<CommunityThread>;
  executeCommunity(userId:string,command:CommunityCommand):Promise<CommunityResult>;
  exportCommunity(userId:string):Promise<CommunityExport>;
  listPendingCommunity(limit?:number):Promise<PendingCommunityItem[]>;
  moderateCommunity(targetType:'post'|'comment',targetId:string,decision:'approve'|'remove',reason:string):Promise<void>;
  close():Promise<void>;
}
type UserRow = {ai_consent?:AiProcessingConsent|null;id:string;revision:number;profile:Profile;preferences:Preferences};
type IdentityRow={provider:AuthProvider;subject:string;user_id:string|null;status:'active'|'deleted';provider_delete_pending:boolean;deleted_at:Date|null;claimed_preview_token_hash:string|null};
type ChatRow = {ai_budget_day:string|null;generation_attempts:number;fingerprint:string;status:'running'|'completed'|'failed';lease_id:string;lease_expires_at:Date;response:ChatResponse|null};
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
function validateProvider(provider:AuthProvider):void{if(!['clerk','firebase'].includes(provider))throw new DomainError(422,'INVALID_IDENTITY','The authentication provider is invalid.');}
function validateSubject(subject:string):void{if(typeof subject!=='string'||subject.length<1||subject.length>255||subject.trim()!==subject||/[\s\u0000-\u001f\u007f]/.test(subject))throw new DomainError(422,'INVALID_IDENTITY','The authenticated identity is invalid.');}
function deletedAccount():never{throw new DomainError(410,'ACCOUNT_DELETED','This account has been deleted.');}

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
        const result=await client.query<UserRow>('SELECT id, revision, profile, preferences, ai_consent FROM rk_users WHERE id=$1 FOR UPDATE',[userId]);
        user=result.rows[0]; if(!user) notFound('User');
      }
      const value=await fn(client,user);
      await client.query('COMMIT'); return value;
    } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
  }
  async function bump(client:PoolClient,userId:string) {await client.query('UPDATE rk_users SET revision=revision+1 WHERE id=$1',[userId]);}
  async function lockIdentity(client:PoolClient,provider:AuthProvider,subject:string):Promise<IdentityRow|undefined>{
    // Serializes provisioning, claims and deletion even when the mapping does not yet exist.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`reeknee:${provider}:${subject}`]);
    return (await client.query<IdentityRow>('SELECT subject,user_id,status,provider_delete_pending,deleted_at,claimed_preview_token_hash FROM rk_account_identities WHERE subject=$1 AND provider=$2 FOR UPDATE',[subject,provider])).rows[0];
  }
  async function lockUser(client:PoolClient,userId:string):Promise<UserRow>{
    const user=(await client.query<UserRow>('SELECT id,revision,profile,preferences,ai_consent FROM rk_users WHERE id=$1 FOR UPDATE',[userId])).rows[0];if(!user)notFound('User');return user;
  }
  async function eraseUser(client:PoolClient,userId:string):Promise<void>{
    await client.query(`DELETE FROM rk_community_reports r WHERE (r.target_type='post' AND r.target_id IN(SELECT p.id FROM rk_community_posts p JOIN rk_community_members m ON m.id=p.member_id WHERE m.user_id=$1)) OR (r.target_type='comment' AND r.target_id IN(SELECT c.id FROM rk_community_comments c JOIN rk_community_members m ON m.id=c.member_id WHERE m.user_id=$1 OR c.post_id IN(SELECT p.id FROM rk_community_posts p JOIN rk_community_members owner ON owner.id=p.member_id WHERE owner.user_id=$1)))`,[userId]);
    await client.query('INSERT INTO rk_deletion_ledger(user_id) VALUES($1) ON CONFLICT DO NOTHING',[userId]);
    await client.query('DELETE FROM rk_users WHERE id=$1',[userId]);
  }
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
    const result=await client.query<UserRow>('SELECT id,revision,profile,preferences,ai_consent FROM rk_users WHERE id=$1',[userId]);
    const user=result.rows[0]; if(!user) notFound('User');
    const concerns=await list<Concern>(client,'rk_concerns',userId);
    const observations=await list<Observation>(client,'rk_observations',userId);
    const plans=await list<Plan>(client,'rk_plans',userId);
    const logs=await list<ActivityLog>(client,'rk_activity_logs',userId);
    const followups=await list<Followup>(client,'rk_followups',userId);
    const notifications=await list<AppNotification>(client,'rk_notifications',userId);
    const messages=await list<Message>(client,'rk_messages',userId);
    const conversations=await list<Conversation>(client,'rk_conversations',userId);
    const reminderRows=await client.query<{data:Reminder;next_occurrence_key:string|null}>("SELECT data,next_occurrence_key FROM rk_reminders WHERE user_id=$1 ORDER BY data->>'createdAt',id",[userId]);
    const reminders=reminderRows.rows.map(row=>({...row.data,nextOccurrenceKey:row.next_occurrence_key}));
    const checkins=await list<Checkin>(client,'rk_checkins',userId);
    const defaultConversationId=conversations.find(item=>item.isDefault)!.id;
    const provenance=await client.query<{id:string;action:string;created_at:Date}>("SELECT id,action,created_at FROM rk_audit WHERE user_id=$1 AND action IN ('profile.update','preferences.update','demo.seed','auth.provision','auth.preview_claim') ORDER BY created_at,id",[userId]);
    const sourcesFor=(action:string)=>provenance.rows.filter(row=>row.action===action||['demo.seed','auth.provision','auth.preview_claim'].includes(row.action));
    const profileSources=sourcesFor('profile.update'); const preferenceSources=sourcesFor('preferences.update');
    const memories:MemoryFact[]=[
      {key:'profile',kind:'profile',text:`${user.profile.name}; ${user.profile.side} side; ${user.profile.procedure}. Graft: ${user.profile.graftType??'unknown'}. Surgery date: ${user.profile.surgeryDate??'unknown'}. Reported restrictions: ${user.profile.restrictions.length?user.profile.restrictions.join('; '):'none recorded — not confirmation of unrestricted activity'}.`,sourceIds:profileSources.map(source=>source.id),updatedAt:profileSources.at(-1)?.created_at.toISOString()??nowIso()},
      {key:'preferences',kind:'preference',text:`${user.preferences.language}; ${user.preferences.responseStyle}; ${user.preferences.encouragement} encouragement. Follow-ups ${user.preferences.followupsEnabled?'enabled':'disabled'}; ${user.preferences.timezone}; quiet hours ${user.preferences.quietStart}:00–${user.preferences.quietEnd}:00.`,sourceIds:preferenceSources.map(source=>source.id),updatedAt:preferenceSources.at(-1)?.created_at.toISOString()??nowIso()},
      ...concerns.map((concern):MemoryFact=>({key:`concern:${concern.id}`,kind:'concern',text:`User-reported ${concern.title} (${concern.side}, ${concern.bodyRegion}): ${concern.details}. Status: ${concern.status}; revision ${concern.version}. A resolved report is not clinical clearance.`,sourceIds:[concern.id,...(concern.sourceMessageId?[concern.sourceMessageId]:[]),...observations.filter(item=>item.concernId===concern.id).map(item=>item.id)],updatedAt:concern.updatedAt})),
      ...plans.map((plan):MemoryFact=>({key:`plan:${plan.id}`,kind:'plan',text:`${plan.title}; ${plan.kind}; ${plan.status}; revision ${plan.version}. Source: ${plan.sourceLabel}. Latest task reports: ${plan.tasks.map(task=>{const log=logs.filter(item=>item.planId===plan.id&&item.taskId===task.id).at(-1);return `${task.title}: ${log?(log.completed?'reported completed':'reported incomplete'):'not logged'}`;}).join('; ')}.`,sourceIds:[plan.id,...logs.filter(item=>item.planId===plan.id).map(item=>item.id)],updatedAt:logs.filter(item=>item.planId===plan.id).at(-1)?.createdAt??plan.createdAt})),
      ...reminders.map((reminder):MemoryFact=>({key:`reminder:${reminder.id}`,kind:'reminder',text:`User-defined reminder: ${reminder.title}; ${reminder.detail}; ${reminder.enabled?'enabled':'disabled'} at ${reminder.localTimes.join(', ')} (${reminder.timezone}), weekdays ${reminder.weekdays.join(',')}. This records the user's intention, not a clinical recommendation.`,sourceIds:[reminder.id,...checkins.filter(item=>item.targetType==='reminder'&&item.targetId===reminder.id).map(item=>item.id)],updatedAt:reminder.updatedAt})),
    ];
    return {aiConsent:user.ai_consent??null,revision:user.revision,serverTime:nowIso(),profile:user.profile,preferences:user.preferences,concerns,observations,plans,logs,followups,notifications,memories,messages,resources,conversations,defaultConversationId,reminders,checkins,progress:buildProgress(checkins,user.preferences.timezone)};
  }
  async function defaultConversation(client:PoolClient,userId:string):Promise<Conversation>{
    const result=await client.query<{data:Conversation}>('SELECT data FROM rk_conversations WHERE user_id=$1 AND is_default',[userId]);
    if(result.rows[0])return result.rows[0].data;
    const stamp=nowIso(),conversation:Conversation={id:randomUUID(),title:'Recovery chat',version:1,archived:false,bookmarked:false,isDefault:true,createdAt:stamp,updatedAt:stamp};
    await client.query('INSERT INTO rk_conversations(user_id,id,is_default,version,data) VALUES($1,$2,true,1,$3)',[userId,conversation.id,json(conversation)]);return conversation;
  }
  async function saveCheckin(client:PoolClient,userId:string,input:Omit<Checkin,'id'|'createdAt'|'updatedAt'>):Promise<Checkin>{
    const existing=(await client.query<{data:Checkin}>('SELECT data FROM rk_checkins WHERE user_id=$1 AND target_type=$2 AND target_id=$3 AND local_date=$4 AND slot=$5',[userId,input.targetType,input.targetId,input.localDate,input.slot??''])).rows[0]?.data;
    const stamp=nowIso(),checkin:Checkin={...input,id:existing?.id??randomUUID(),createdAt:existing?.createdAt??stamp,updatedAt:stamp};
    await client.query('INSERT INTO rk_checkins(user_id,id,target_type,target_id,local_date,slot,data) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(user_id,target_type,target_id,local_date,slot) DO UPDATE SET data=EXCLUDED.data',[userId,checkin.id,input.targetType,input.targetId,input.localDate,input.slot??'',json(checkin)]);return checkin;
  }
  async function validReminderLinks(client:PoolClient,userId:string,reminder:{planId?:string;taskId?:string}){
    if(reminder.taskId&&!reminder.planId)throw new DomainError(422,'INVALID_TASK','A task-linked reminder also needs its plan.');
    if(reminder.planId){const plan=await get<Plan>(client,'rk_plans',userId,reminder.planId);if(reminder.taskId&&!plan.tasks.some(task=>task.id===reminder.taskId))throw new DomainError(422,'INVALID_TASK','This task does not belong to the linked plan.');if(plan.kind==='clinician_routine')throw new DomainError(403,'CLINICIAN_REVIEW_REQUIRED','Unverified clinical routines cannot generate activity reminders.');}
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
    const conversationId=message.conversationId??(await defaultConversation(client,userId)).id;
    const conversation=await get<Conversation>(client,'rk_conversations',userId,conversationId);
    message={...message,conversationId,bookmarked:message.bookmarked??false};
    const existing=await client.query<{data:Message}>('SELECT data FROM rk_messages WHERE user_id=$1 AND id=$2',[userId,message.id]);
    if(existing.rows[0]) {
      if(canonical(existing.rows[0].data)!==canonical(message)) throw new DomainError(409,'MESSAGE_CONFLICT','This message ID already has different content.');
      return false;
    }
    await client.query('INSERT INTO rk_messages(user_id,id,role,data,created_at,conversation_id) VALUES($1,$2,$3,$4,$5,$6)',[userId,message.id,message.role,json(message),message.createdAt,conversationId]);
    const substantive=message.role==='user'&&!/^(?:hi|hello|hey|hiya|namaste|good (?:morning|evening|afternoon))[\s!.?]*$/i.test(message.content.trim());
    const title=conversation.title==='New chat'&&substantive?Array.from(message.content.trim().split('\n')[0]!).slice(0,80).join(''):conversation.title;
    const updated={...conversation,title,version:conversation.version+(title!==conversation.title?1:0),updatedAt:nowIso()};
    await client.query('UPDATE rk_conversations SET version=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,conversationId,updated.version,json(updated)]);
    return true;
  }

  const store:Store={
    pool,
    ...createCommunityService(pool,(userId,fn)=>transaction(userId,client=>fn(client))),
    ...createReportService(pool,(userId,fn)=>transaction(userId,client=>fn(client))),
    async migrate() {
      const client=await pool.connect();
      try {
        await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(1784520231)');
        const exists=(await client.query<{name:string|null}>("SELECT to_regclass('rk_schema_migrations')::text AS name")).rows[0]?.name;
        const versions=exists?(await client.query<{version:number}>('SELECT version FROM rk_schema_migrations')).rows.map(row=>row.version):[];
        // API and worker both start here. Repeating ALTER/CREATE on a current
        // schema can deadlock with live requests even when every clause is IF NOT EXISTS.
        if(![1,2,3,4,5].every(version=>versions.includes(version)))await client.query(initialMigration);
        if(!versions.includes(6))await client.query(identityMigration);
        if(!versions.includes(7))await client.query(identityClaimRecoveryMigration);
        if(!versions.includes(8))await client.query(providerIdentityMigration);
        if(!versions.includes(9))await client.query(assistantReportMigration);
        if(!versions.includes(10))await client.query(identityNamespaceMigration);
        if(!versions.includes(11))await client.query(aiConsentMigration);
        if(!versions.includes(12))await client.query(chatBudgetMigration);
        if(!versions.includes(13))await client.query(deletionLedgerMigration);
        await client.query('COMMIT');
      }
      catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    },
    async setAiConsent(userId,input){
      const parsed=aiConsentSchema.safeParse(input);if(!parsed.success)throw new DomainError(422,'INVALID_CONSENT','Review the current AI processing notice before choosing.');
      return transaction(userId,async(client,user)=>{
        if(user!.ai_consent?.version===parsed.data.version&&user!.ai_consent.accepted===parsed.data.accepted)return snapshot(client,userId);
        const consent:AiProcessingConsent={...parsed.data,updatedAt:nowIso()};
        await client.query('UPDATE rk_users SET ai_consent=$2,revision=revision+1 WHERE id=$1',[userId,json(consent)]);
        if(!consent.accepted)await client.query("UPDATE rk_chat_turns SET status='failed',lease_expires_at=now(),updated_at=now() WHERE user_id=$1 AND status='running'",[userId]);
        await audit(client,userId,'consent.ai','ui',null,consent);return snapshot(client,userId);
      });
    },
    async requireAiConsent(userId){
      const row=(await pool.query<{ai_consent:AiProcessingConsent|null}>('SELECT ai_consent FROM rk_users WHERE id=$1',[userId])).rows[0];if(!row)notFound('User');
      if(!hasCurrentAiConsent(row.ai_consent))throw new DomainError(403,'AI_CONSENT_REQUIRED','Review and accept AI data processing before chatting. Your saved records remain available.');
    },
    async createDemoSession() {
      return transaction(undefined,async client=>{
        const userId=randomUUID(),token=randomBytes(32).toString('base64url');
        const expiresAt=new Date(Date.now()+30*24*60*60*1000).toISOString();
        await client.query('INSERT INTO rk_users(id,profile,preferences) VALUES($1,$2,$3)',[userId,json(demoProfile),json(defaultPreferences)]);
        await defaultConversation(client,userId);
        await client.query('INSERT INTO rk_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[hash(token),userId,expiresAt]);
        const plan:Plan={id:randomUUID(),title:'Get to know your recovery',kind:'learning',status:'active',version:1,sourceLabel:'Educational demo; resources are reference only, not a prescribed rehabilitation plan',tasks:[{id:randomUUID(),title:'Learn what an ACL does',detail:'Read the patient overview and save any questions for your own care team.',resourceId:'aaos-acl-patient-summary'},{id:randomUUID(),title:'Collect your own instructions',detail:'Have your surgeon or physiotherapist confirm your procedure, restrictions, and current rehabilitation plan.'},{id:randomUUID(),title:'Learn how progression is assessed',detail:'Use this clinical reference to prepare questions; it does not authorize exercise progression.',resourceId:'aspetar-aclr-guideline'}],createdAt:nowIso()};
        await client.query('INSERT INTO rk_plans(user_id,id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);
        await client.query('INSERT INTO rk_plan_revisions(user_id,plan_id,version,data) VALUES($1,$2,$3,$4)',[userId,plan.id,1,json(plan)]);
        await audit(client,userId,'demo.seed','system',plan.id,{synthetic:true,profile:demoProfile,preferences:defaultPreferences});
        return {token,expiresAt,snapshot:await snapshot(client,userId)};
      });
    },
    async bindIdentityIssuer(provider,issuer){
      validateProvider(provider);let parsed:URL;try{parsed=new URL(issuer);}catch{throw new DomainError(422,'INVALID_ISSUER','An exact HTTPS identity issuer is required.');}
      if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash||issuer.length>500)throw new DomainError(422,'INVALID_ISSUER','An exact HTTPS identity issuer is required.');
      await transaction(undefined,async client=>{
        await client.query('INSERT INTO rk_identity_namespaces(provider,issuer) VALUES($1,$2) ON CONFLICT DO NOTHING',[provider,issuer]);
        const existing=(await client.query<{issuer:string}>('SELECT issuer FROM rk_identity_namespaces WHERE provider=$1',[provider])).rows[0]!;
        if(existing.issuer!==issuer)throw new DomainError(503,'IDENTITY_PROJECT_MISMATCH','The authentication project does not match this data store.');
      });
    },
    async getOrCreateAccount(provider,subject,initialTimezone){
      validateProvider(provider);validateSubject(subject);
      const zone=timezoneSchema.safeParse(initialTimezone??'UTC');
      if(!zone.success)throw new DomainError(422,'INVALID_TIMEZONE','Choose a valid time zone.');
      return transaction(undefined,async client=>{
        const identity=await lockIdentity(client,provider,subject);
        if(identity?.status==='deleted')deletedAccount();
        if(identity?.user_id){await lockUser(client,identity.user_id);return {userId:identity.user_id,snapshot:await snapshot(client,identity.user_id),existing:true};}
        const userId=randomUUID(),profile={...blankProfile,restrictions:[]},preferences={...defaultPreferences,timezone:zone.data};
        await client.query('INSERT INTO rk_users(id,profile,preferences) VALUES($1,$2,$3)',[userId,json(profile),json(preferences)]);
        await client.query('INSERT INTO rk_account_identities(subject,user_id,provider) VALUES($1,$2,$3)',[subject,userId,provider]);
        await defaultConversation(client,userId);
        await audit(client,userId,'auth.provision','system',null,{provider,profile,preferences});
        return {userId,snapshot:await snapshot(client,userId),existing:false};
      });
    },
    async claimPreviewAccount(provider,subject,legacyPreviewToken){
      validateProvider(provider);validateSubject(subject);
      if(typeof legacyPreviewToken!=='string'||legacyPreviewToken.length<32||legacyPreviewToken.length>256||/\s/.test(legacyPreviewToken))throw new DomainError(401,'INVALID_PREVIEW_SESSION','That preview session is unavailable or expired.');
      return transaction(undefined,async client=>{
        const identity=await lockIdentity(client,provider,subject);
        if(identity?.status==='deleted')deletedAccount();
        const tokenHash=hash(legacyPreviewToken);
        if(identity?.user_id&&identity.claimed_preview_token_hash===tokenHash){
          await lockUser(client,identity.user_id);
          return {userId:identity.user_id,snapshot:await snapshot(client,identity.user_id),existing:true,migratedPreview:true};
        }
        if(identity)throw new DomainError(409,'IMPORT_ALREADY_LINKED','This sign-in already has an account. Preview data was not imported.');
        const session=(await client.query<{user_id:string}>('SELECT user_id FROM rk_sessions WHERE token_hash=$1 AND expires_at>now()',[tokenHash])).rows[0];
        if(!session)throw new DomainError(401,'INVALID_PREVIEW_SESSION','That preview session is unavailable or expired.');
        // User-before-session lock order matches session revocation. Recheck after
        // waiting so a revoked/claimed token cannot succeed from a stale read.
        const user=await lockUser(client,session.user_id);
        const current=await client.query('SELECT 1 FROM rk_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE',[tokenHash,user.id]);
        if(!current.rowCount||!user.profile.demo)throw new DomainError(401,'INVALID_PREVIEW_SESSION','That preview session is unavailable or expired.');
        const linked=await client.query('SELECT 1 FROM rk_account_identities WHERE user_id=$1',[user.id]);
        if(linked.rowCount)throw new DomainError(409,'PREVIEW_ALREADY_CLAIMED','That preview account has already been claimed.');
        const edits=await client.query<{data:{payload?:Record<string,unknown>}}>("SELECT data FROM rk_audit WHERE user_id=$1 AND action='profile.update'",[user.id]);
        const editedKeys=new Set(edits.rows.flatMap(row=>Object.keys(row.data.payload??{})));
        const fields=['name','side','surgeryDate','procedure','graftType','restrictions'] as const;
        const preserved=Object.fromEntries(fields.filter(field=>editedKeys.has(field)).map(field=>[field,user.profile[field]]));
        const profile:Profile={...blankProfile,...preserved,demo:false,onboardingCompleted:false};
        await client.query('INSERT INTO rk_account_identities(subject,user_id,claimed_preview_token_hash,provider) VALUES($1,$2,$3,$4)',[subject,user.id,tokenHash,provider]);
        await client.query('UPDATE rk_users SET profile=$2,ai_consent=NULL,revision=revision+1 WHERE id=$1',[user.id,json(profile)]);
        await client.query('DELETE FROM rk_sessions WHERE user_id=$1',[user.id]);
        // Fence any generation started under the former preview capability.
        await client.query("UPDATE rk_chat_turns SET status='failed',lease_expires_at=now(),updated_at=now() WHERE user_id=$1 AND status='running'",[user.id]);
        await audit(client,user.id,'auth.preview_claim','system',null,{provider,subject,previousProfile:user.profile,profile,preservedProfileFields:fields.filter(field=>editedKeys.has(field)),previewSessionsRevoked:true});
        return {userId:user.id,snapshot:await snapshot(client,user.id),existing:false,migratedPreview:true};
      });
    },
    async resolveAccount(provider,subject){
      validateProvider(provider);validateSubject(subject);
      const identity=(await pool.query<IdentityRow>('SELECT subject,user_id,status,provider_delete_pending,deleted_at FROM rk_account_identities WHERE subject=$1 AND provider=$2',[subject,provider])).rows[0];
      if(identity?.status==='deleted')deletedAccount();
      return identity?.user_id??null;
    },
    async deleteProviderAccount(provider,subject){
      validateProvider(provider);validateSubject(subject);
      await transaction(undefined,async client=>{
        const identity=await lockIdentity(client,provider,subject);
        if(identity?.status==='deleted')return;
        if(identity?.user_id)await lockUser(client,identity.user_id);
        if(identity)await client.query("UPDATE rk_account_identities SET status='deleted',user_id=NULL,deleted_at=now(),provider_delete_pending=true,claimed_preview_token_hash=NULL WHERE subject=$1 AND provider=$2",[subject,provider]);
        else await client.query("INSERT INTO rk_account_identities(subject,user_id,status,deleted_at,provider_delete_pending,provider) VALUES($1,NULL,'deleted',now(),true,$2)",[subject,provider]);
        if(identity?.user_id)await eraseUser(client,identity.user_id);
      });
    },
    async markAccountDeletionComplete(provider,subject){
      validateProvider(provider);validateSubject(subject);
      await transaction(undefined,async client=>{
        const identity=await lockIdentity(client,provider,subject);if(!identity)notFound('Identity');
        if(identity.status!=='deleted')throw new DomainError(409,'ACCOUNT_ACTIVE','Delete the local account before completing provider deletion.');
        await client.query('UPDATE rk_account_identities SET provider_delete_pending=false,provider_deleted_at=COALESCE(provider_deleted_at,now()) WHERE subject=$1 AND provider=$2',[subject,provider]);
      });
    },
    async listPendingAccountDeletions(provider,limit=20){
      validateProvider(provider);if(!Number.isInteger(limit)||limit<1||limit>100)throw new DomainError(422,'INVALID_LIMIT','The deletion batch size is invalid.');
      const rows=await pool.query<{subject:string;deleted_at:Date}>('SELECT subject,deleted_at FROM rk_account_identities WHERE provider_delete_pending AND status=\'deleted\' AND provider=$2 ORDER BY deleted_at,subject LIMIT $1',[limit,provider]);
      return rows.rows.map(row=>({subject:row.subject,requestedAt:row.deleted_at.toISOString()}));
    },
    getOrCreateClerkUser(subject){return store.getOrCreateAccount('clerk',subject);},
    claimPreviewForClerk(subject,token){return store.claimPreviewAccount('clerk',subject,token);},
    resolveClerkUser(subject){return store.resolveAccount('clerk',subject);},
    deleteClerkAccount(subject){return store.deleteProviderAccount('clerk',subject);},
    markClerkAccountDeletionComplete(subject){return store.markAccountDeletionComplete('clerk',subject);},
    listPendingClerkAccountDeletions(limit){return store.listPendingAccountDeletions('clerk',limit);},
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
      const identity=(await pool.query<{provider:AuthProvider;subject:string}>('SELECT provider,subject FROM rk_account_identities WHERE user_id=$1',[userId])).rows[0];
      if(identity){await store.deleteProviderAccount(identity.provider,identity.subject);return;}
      await transaction(userId,async client=>{
        if((await client.query('SELECT 1 FROM rk_account_identities WHERE user_id=$1',[userId])).rowCount)throw new DomainError(409,'IDENTITY_CHANGED','This preview was claimed while deletion was starting. Sign in to manage the linked account.');
        await eraseUser(client,userId);
      });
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
            const plan:Plan={id:randomUUID(),...command.payload,provenance:command.payload.kind==='personal'?'user_defined':command.payload.kind==='learning'?'reference':'unverified_clinical',tasks:command.payload.tasks.map(task=>({...task,id:randomUUID()})),version:1,status:command.payload.kind==='clinician_routine'?'pending_review':'active',createdAt:stamp};entityId=plan.id;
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
            await client.query('INSERT INTO rk_activity_logs(user_id,id,plan_id,task_id,data) VALUES($1,$2,$3,$4,$5)',[userId,log.id,log.planId,log.taskId,json(log)]);
            await saveCheckin(client,userId,{targetType:'task',targetId:log.taskId,localDate:localDate(new Date(),user!.preferences.timezone),timezone:user!.preferences.timezone,completed:log.completed,note:log.note});break;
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
            const {onboardingTimezone,...profileChanges}=command.payload;
            if(onboardingTimezone!==undefined){
              if(origin!=='ui'||user!.profile.onboardingCompleted)throw new DomainError(409,'ONBOARDING_COMPLETE','Use Preferences to change the time zone after setup.');
              const preferences={...user!.preferences,timezone:onboardingTimezone};
              await client.query('UPDATE rk_users SET preferences=$2 WHERE id=$1',[userId,json(preferences)]);
              await audit(client,userId,'preferences.update',origin,null,{payload:{timezone:onboardingTimezone},onboarding:true});
            }
            const profile={...user!.profile,...profileChanges};
            await client.query('UPDATE rk_users SET profile=$2 WHERE id=$1',[userId,json(profile)]);
            if(command.payload.side!==undefined&&command.payload.side!==user!.profile.side) await cancelScheduled(client,userId);break;
          }
          case 'notification.read': {
            const notification=await get<AppNotification>(client,'rk_notifications',userId,command.entityId);entityId=notification.id;
            await client.query('UPDATE rk_notifications SET data=$3 WHERE user_id=$1 AND id=$2',[userId,notification.id,json({...notification,read:true})]);break;
          }
          case 'reminder.create':case 'reminder.update':case 'reminder.toggle':{
            const old=command.type==='reminder.create'?undefined:await get<Reminder>(client,'rk_reminders',userId,command.entityId);
            if(old&&'expectedVersion' in command)versionMatches(old.version,command.expectedVersion);
            const draft=command.type==='reminder.toggle'?{...old!,enabled:command.payload.enabled}:command.payload;
            await validReminderLinks(client,userId,draft);
            const reminder:Reminder={...draft,id:old?.id??randomUUID(),version:(old?.version??0)+1,localTimes:[...new Set(draft.localTimes)].sort(),weekdays:[...new Set(draft.weekdays)].sort(),provenance:'user_defined',nextDueAt:null,createdAt:old?.createdAt??stamp,updatedAt:stamp};
            const occurrence=nextReminderOccurrence(reminder,new Date());reminder.nextDueAt=occurrence?.dueAt??null;entityId=reminder.id;
            await client.query('INSERT INTO rk_reminders(user_id,id,version,next_due_at,next_occurrence_key,data) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,id) DO UPDATE SET version=EXCLUDED.version,next_due_at=EXCLUDED.next_due_at,next_occurrence_key=EXCLUDED.next_occurrence_key,data=EXCLUDED.data',[userId,reminder.id,reminder.version,reminder.nextDueAt,occurrence?.key??null,json(reminder)]);break;
          }
          case 'checkin.log':{
            const payload=command.payload;
            let checkinTimezone=user!.preferences.timezone;
            if(payload.targetType==='plan'){const plan=await get<Plan>(client,'rk_plans',userId,payload.targetId);if(plan.kind==='clinician_routine')throw new DomainError(403,'CLINICIAN_REVIEW_REQUIRED','Unverified clinical routines cannot be logged as active care.');}
            if(payload.targetType==='reminder'){const reminder=await get<Reminder>(client,'rk_reminders',userId,payload.targetId);checkinTimezone=reminder.timezone;if(payload.slot&&!reminder.localTimes.includes(payload.slot))throw new DomainError(422,'INVALID_SLOT','Choose a time configured for this reminder.');}
            if(payload.localDate>localDate(new Date(),checkinTimezone))throw new DomainError(422,'FUTURE_CHECKIN','A future activity cannot be marked as completed.');
            if(payload.targetType==='task'){
              const plans=await list<Plan>(client,'rk_plans',userId);const plan=plans.find(item=>item.tasks.some(task=>task.id===payload.targetId));if(!plan)notFound('Task');if(plan.kind==='clinician_routine')throw new DomainError(403,'CLINICIAN_REVIEW_REQUIRED','Unverified clinical routines cannot be logged as active care.');
              const log:ActivityLog={id:randomUUID(),planId:plan.id,planVersion:plan.version,taskId:payload.targetId,completed:payload.completed,note:payload.note,createdAt:stamp};await client.query('INSERT INTO rk_activity_logs(user_id,id,plan_id,task_id,data) VALUES($1,$2,$3,$4,$5)',[userId,log.id,plan.id,log.taskId,json(log)]);
            }
            entityId=(await saveCheckin(client,userId,{...payload,timezone:checkinTimezone})).id;break;
          }
          case 'conversation.create':{
            const conversation:Conversation={id:randomUUID(),title:command.payload.title,version:1,archived:false,bookmarked:false,isDefault:false,createdAt:stamp,updatedAt:stamp};entityId=conversation.id;
            await client.query('INSERT INTO rk_conversations(user_id,id,is_default,version,data) VALUES($1,$2,false,1,$3)',[userId,conversation.id,json(conversation)]);break;
          }
          case 'conversation.rename':case 'conversation.archive':case 'conversation.bookmark':{
            const old=await get<Conversation>(client,'rk_conversations',userId,command.entityId);versionMatches(old.version,command.expectedVersion);const conversation={...old,...command.payload,version:old.version+1,updatedAt:stamp};entityId=old.id;
            await client.query('UPDATE rk_conversations SET version=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,old.id,conversation.version,json(conversation)]);break;
          }
          case 'message.bookmark':{
            const message=await get<Message>(client,'rk_messages',userId,command.entityId);entityId=message.id;await client.query('UPDATE rk_messages SET data=$3 WHERE user_id=$1 AND id=$2',[userId,message.id,json({...message,bookmarked:command.payload.bookmarked})]);break;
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
      return transaction(userId,async client=>{const result=await client.query<ChatRow>('SELECT response,status FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,messageId]);const response=result.rows[0]?.status==='completed'?result.rows[0].response:null;return response?{...response,message:await get<Message>(client,'rk_messages',userId,response.message.id),snapshot:await snapshot(client,userId)}:null;});
    },
    async getCommittedChatActions(userId,messageId) {
      return transaction(userId,async client=>{
        // Audit and command records commit in the same transaction as each mutation.
        // Only this user's exact source message can recover a partial turn.
        const rows=await client.query<{action:CommandDraft['type'];entity_id:string|null;data:{payload:Record<string,unknown>}}>(
          "SELECT action,entity_id,data FROM rk_audit WHERE user_id=$1 AND source_message_id=$2 AND origin='chat' AND data ? 'operationId' ORDER BY created_at,id",[userId,messageId]);
        if(!rows.rowCount)return {actions:[],changes:[]};
        const current=await snapshot(client,userId),actions:SavedAction[]=[],changes:string[]=[];
        for(const row of rows.rows){
          const command={type:row.action,payload:row.data.payload},result={snapshot:current,duplicate:true,entityId:row.entity_id??undefined};
          const receipt=savedAction(command,result);if(receipt)actions.push(receipt);
          changes.push(describeCommittedChange(command,result));
        }
        return {actions,changes};
      });
    },
    async beginChatTurn(userId,input,requireAiConsent=false,budgetLimits) {
      const parsed=chatRequestSchema.safeParse(input);if(!parsed.success) throw new DomainError(422,'INVALID_MESSAGE','The chat request is invalid.');
      const request=parsed.data;
      return transaction(userId,async(client,user)=>{
        if(requireAiConsent&&!hasCurrentAiConsent(user!.ai_consent))throw new DomainError(403,'AI_CONSENT_REQUIRED','Review and accept AI data processing before chatting. Your saved records remain available.');
        const conversationId=request.conversationId??(await defaultConversation(client,userId)).id;
        const conversation=await get<Conversation>(client,'rk_conversations',userId,conversationId);
        const fingerprint=hash(canonical({...request,conversationId}));
        const found=await client.query<ChatRow>('SELECT *,ai_budget_day::text AS ai_budget_day FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,request.messageId]);
        const existing=found.rows[0];
        if(existing){const source=await get<Message>(client,'rk_messages',userId,request.messageId);if(source.content!==request.content||source.conversationId!==conversationId)throw new DomainError(409,'MESSAGE_CONFLICT','This message ID was used for a different request.');}
        if(existing?.status==='completed'&&existing.response) return {status:'completed',response:{...existing.response,message:await get<Message>(client,'rk_messages',userId,existing.response.message.id),snapshot:await snapshot(client,userId),replayed:true}};
        if(conversation.archived)throw new DomainError(409,'CONVERSATION_ARCHIVED','Unarchive this conversation or start a new chat.');
        if(existing?.status==='running'&&existing.lease_expires_at.getTime()>Date.now()) return {status:'busy'};
        const another=await client.query('SELECT 1 FROM rk_chat_turns WHERE user_id=$1 AND message_id<>$2 AND status=\'running\' AND lease_expires_at>$3 LIMIT 1',[userId,request.messageId,nowIso()]);
        if(another.rowCount) return {status:'busy'};
        const recovery=existing?(await client.query("SELECT 1 FROM rk_audit WHERE user_id=$1 AND source_message_id=$2 AND origin='chat' AND data ? 'operationId' LIMIT 1",[userId,request.messageId])).rowCount:0;
        const budget=budgetLimits&&!recovery?await reserveChatBudget(client,userId,existing,budgetLimits):null;
        const budgetDay=budget?.day??existing?.ai_budget_day??null,attempts=budget?.attempts??existing?.generation_attempts??0;
        const leaseId=randomUUID();const expiresAt=new Date(Date.now()+120000).toISOString();
        if(existing) await client.query('UPDATE rk_chat_turns SET status=\'running\',lease_id=$3,lease_expires_at=$4,ai_budget_day=$5,generation_attempts=$6,updated_at=now() WHERE user_id=$1 AND message_id=$2',[userId,request.messageId,leaseId,expiresAt,budgetDay,attempts]);
        else {
          const prior=await client.query<{data:Message}>('SELECT data FROM rk_messages WHERE user_id=$1 AND id=$2',[userId,request.messageId]);
          if(prior.rows[0]&&(prior.rows[0].data.role!=='user'||prior.rows[0].data.content!==request.content||prior.rows[0].data.conversationId!==conversationId)) throw new DomainError(409,'MESSAGE_CONFLICT','This message ID was used for a different message.');
          if(!prior.rows[0]) await insertMessage(client,userId,{id:request.messageId,role:'user',content:request.content,createdAt:nowIso(),conversationId});
          await client.query('INSERT INTO rk_chat_turns(user_id,message_id,fingerprint,status,lease_id,lease_expires_at,ai_budget_day,generation_attempts) VALUES($1,$2,$3,\'running\',$4,$5,$6,$7)',[userId,request.messageId,fingerprint,leaseId,expiresAt,budgetDay,attempts]);
          await bump(client,userId);await audit(client,userId,'chat.begin','chat',request.messageId,{},request.messageId);
        }
        return {status:'claimed',snapshot:await snapshot(client,userId),leaseId};
      });
    },
    async finishChatTurn(userId,messageId,response,leaseId) {
      return transaction(userId,async client=>{
        const found=await client.query<ChatRow>('SELECT *,ai_budget_day::text AS ai_budget_day FROM rk_chat_turns WHERE user_id=$1 AND message_id=$2',[userId,messageId]);
        const turn=found.rows[0];if(!turn) notFound('Chat turn');
        if(turn.status==='completed'&&turn.response) return {...turn.response,message:await get<Message>(client,'rk_messages',userId,turn.response.message.id),snapshot:await snapshot(client,userId)};
        if(!leaseId||turn.status!=='running'||turn.lease_id!==leaseId||turn.lease_expires_at.getTime()<=Date.now()) throw new DomainError(409,'CHAT_LEASE_LOST','This chat generation is no longer current.');
        if(response.message.role!=='assistant') throw new DomainError(422,'INVALID_MESSAGE','Chat completion requires an assistant message.');
        const source=await get<Message>(client,'rk_messages',userId,messageId);
        const message={...response.message,conversationId:source.conversationId,bookmarked:false};
        await insertMessage(client,userId,message);await bump(client,userId);
        await audit(client,userId,'chat.finish','chat',response.message.id,{provider:response.provider},messageId);
        const completed={...response,message,replayed:false,snapshot:await snapshot(client,userId)};
        await client.query('UPDATE rk_chat_turns SET status=\'completed\',response=$3,updated_at=now() WHERE user_id=$1 AND message_id=$2',[userId,messageId,json(completed)]);
        return completed;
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
    async processDueReminders(date=new Date()) {
      if(!Number.isFinite(date.getTime()))throw new DomainError(422,'INVALID_TIME','Invalid processing time.');
      const totals:FollowupProcessingResult={delivered:0,rescheduled:0,skipped:0};
      const candidates=await pool.query<{user_id:string}>('SELECT DISTINCT user_id FROM rk_reminders WHERE next_due_at<=$1',[date.toISOString()]);
      for(const {user_id:userId} of candidates.rows){
        const counts=await transaction(userId,async(client,user)=>{
          const result:FollowupProcessingResult={delivered:0,rescheduled:0,skipped:0};
          const rows=await client.query<{data:Reminder;next_occurrence_key:string}>('SELECT data,next_occurrence_key FROM rk_reminders WHERE user_id=$1 AND next_due_at<=$2 ORDER BY next_due_at,id',[userId,date.toISOString()]);
          for(const row of rows.rows){
            const reminder=row.data,occurrenceKey=row.next_occurrence_key;
            let skip=!reminder.enabled||date.getTime()-Date.parse(reminder.nextDueAt!)>86400000;
            if(reminder.planId){const plan=await get<Plan>(client,'rk_plans',userId,reminder.planId);skip=skip||plan.status!=='active'||(!!reminder.taskId&&!plan.tasks.some(task=>task.id===reminder.taskId));}
            const [dueDate,slot]=occurrenceKey.split('/');
            const alreadyDone=await client.query(`SELECT 1 FROM rk_checkins WHERE user_id=$1 AND local_date=$2 AND (slot='' OR slot=$3) AND (data->>'completed')::boolean AND ((target_type='reminder' AND target_id=$4) OR (target_type='task' AND target_id=$5::uuid)) LIMIT 1`,[userId,dueDate,slot,reminder.id,reminder.taskId??null]);skip=skip||!!alreadyDone.rowCount;
            if(!skip){
              const allowed=nextAllowedTime(date,user!.preferences);
              if(allowed.getTime()>date.getTime()){
                reminder.nextDueAt=allowed.toISOString();await client.query('UPDATE rk_reminders SET next_due_at=$3,data=$4 WHERE user_id=$1 AND id=$2',[userId,reminder.id,reminder.nextDueAt,json(reminder)]);result.rescheduled++;continue;
              }
              const notificationId=randomUUID();
              const inserted=await client.query('INSERT INTO rk_reminder_deliveries(user_id,reminder_id,reminder_version,occurrence_key,notification_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING notification_id',[userId,reminder.id,reminder.version,occurrenceKey,notificationId]);
              if(inserted.rowCount){
                const notification:AppNotification={id:notificationId,reminderId:reminder.id,kind:'reminder',title:reminder.title,body:reminder.detail||'Your personal reminder is ready. Record an update when it works for you.',read:false,createdAt:date.toISOString()};
                await client.query('INSERT INTO rk_notifications(user_id,id,concern_id,data) VALUES($1,$2,NULL,$3)',[userId,notification.id,json(notification)]);result.delivered++;await audit(client,userId,'reminder.delivered','scheduler',reminder.id,{occurrenceKey,version:reminder.version,notificationId});
              }else result.skipped++;
            }else {result.skipped++;await audit(client,userId,'reminder.skipped','scheduler',reminder.id,{occurrenceKey,reason:'inactive_completed_or_stale'});}
            const next=nextReminderOccurrence(reminder,date);reminder.nextDueAt=next?.dueAt??null;
            await client.query('UPDATE rk_reminders SET next_due_at=$3,next_occurrence_key=$4,data=$5 WHERE user_id=$1 AND id=$2',[userId,reminder.id,reminder.nextDueAt,next?.key??null,json(reminder)]);
          }
          if(rows.rowCount)await bump(client,userId);return result;
        });totals.delivered+=counts.delivered;totals.skipped+=counts.skipped;totals.rescheduled+=counts.rescheduled;
      }
      return totals;
    },
    async close(){await pool.end();},
  };
  return store;
}
