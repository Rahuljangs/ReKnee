import { z } from 'zod';
export const timezoneSchema=z.string().trim().min(1).max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true}catch{return false}});

export type Side = 'left' | 'right' | 'unspecified';
export type ConcernStatus = 'open' | 'monitoring' | 'awaiting_update' | 'user_reports_resolved';
export interface Concern { id: string; title: string; details: string; side: Side; bodyRegion: string; status: ConcernStatus; version: number; sourceMessageId: string | null; createdAt: string; updatedAt: string }
export interface Observation { id: string; concernId: string; text: string; side: Side; sourceMessageId: string | null; origin: 'chat' | 'ui'; createdAt: string }
export interface PlanTask { id: string; title: string; detail: string; resourceId?: string }
export type PlanCategory = 'exercise' | 'nutrition' | 'supplement' | 'general';
export interface Plan { id: string; title: string; kind: 'learning' | 'personal' | 'clinician_routine'; category?:PlanCategory; provenance?:'user_defined'|'reference'|'unverified_clinical'; status: 'active' | 'paused' | 'completed' | 'pending_review'; version: number; sourceLabel: string; tasks: PlanTask[]; createdAt: string }
export interface ActivityLog { id: string; planId: string; planVersion: number; taskId: string; completed: boolean; note: string; createdAt: string }
export interface Followup { id: string; concernId: string; concernVersion: number; dueAt: string; status: 'scheduled' | 'cancelled' | 'delivered' | 'skipped'; createdAt: string }
export interface AppNotification { id: string; concernId?: string; reminderId?:string; kind?:'concern'|'reminder'; title: string; body: string; read: boolean; createdAt: string }
export interface MemoryFact { key: string; text: string; sourceIds: string[]; updatedAt: string; kind: 'profile' | 'concern' | 'plan' | 'preference' | 'reminder' }
export interface SourceCitation {id:string;title:string;url:string;publisher:string;snippet:string;evidenceType:'scholarly'|'clinical'|'general'|'community';retrievedAt?:string;supportedClaims?:string[]}
/** Server-authored receipt, created only from a committed command result. Never model-invented. */
export interface SavedAction {type:'plan'|'reminder'|'concern'|'checkin'|'bookmark';id:string;title:string;operation:'created'|'updated'|'completed'|'cancelled';version?:number;targetType?:'message'|'conversation'}
export interface Message { id: string; role: 'user' | 'assistant'; content: string; createdAt: string; resourceIds?: string[]; conversationId?:string; bookmarked?:boolean; sources?:SourceCitation[]; suggestions?:string[];actions?:SavedAction[] }
export interface Conversation {id:string;title:string;version:number;archived:boolean;bookmarked:boolean;isDefault:boolean;createdAt:string;updatedAt:string}
export interface Reminder {id:string;title:string;detail:string;version:number;localTimes:string[];weekdays:number[];timezone:string;startDate:string;enabled:boolean;planId?:string;taskId?:string;provenance:'user_defined';nextDueAt:string|null;nextOccurrenceKey?:string|null;createdAt:string;updatedAt:string}
export interface Checkin {id:string;targetType:'plan'|'task'|'reminder';targetId:string;localDate:string;slot?:string;timezone:string;completed:boolean;note:string;createdAt:string;updatedAt:string}
export interface ProgressDay {date:string;completed:number;total:number}
export interface ProgressSummary {timezone:string;today:string;days:ProgressDay[];currentStreak:number;longestStreak:number;totalCompleted:number;activeDays:number}
export interface Resource { id: string; title: string; publisher: string; url: string; summary: string; topic: string; type: 'article' | 'guideline' | 'video'; reviewStatus: 'reference_only'; publishedLabel: string }
export interface Preferences { language: 'en' | 'hi' | 'hinglish'; responseStyle: 'brief' | 'detailed'; encouragement: 'gentle' | 'direct'; followupsEnabled: boolean; timezone: string; quietStart: number; quietEnd: number }
export interface Profile { name: string; side: Side; surgeryDate: string | null; procedure: string; graftType: string | null; restrictions: string[]; demo: boolean;onboardingCompleted?:boolean }
export interface AccountBootstrapResponse {snapshot:Snapshot;existing:boolean;migratedPreview?:boolean}
export const accountBootstrapSchema=z.union([z.object({timezone:timezoneSchema.optional()}).strict(),z.object({legacyPreviewToken:z.string().min(32).max(256),confirmLegacyImport:z.literal(true)}).strict()]);
export type AuthProvider='clerk'|'firebase';
export const assistantReportSchema=z.object({reason:z.enum(['unsafe','incorrect','offensive','privacy','other']),details:z.string().trim().max(1000).optional()}).strict();
export type AssistantReportInput=z.infer<typeof assistantReportSchema>;
export interface AssistantReportReceipt {id:string;messageId:string;status:'pending'|'reviewed';createdAt:string;existing:boolean}
export interface AssistantReportMetadata {id:string;messageId:string;reason:AssistantReportInput['reason'];status:'pending'|'reviewed';createdAt:string;reviewedAt:string|null}
export interface AssistantReportReview extends AssistantReportMetadata {details:string;message:Message;reviewDecision:string|null;reviewNote:string|null}
export const AI_CONSENT_VERSION='2026-11-13' as const;
export interface AiProcessingConsent {version:string;accepted:boolean;updatedAt:string}
export const aiConsentSchema=z.object({version:z.literal(AI_CONSENT_VERSION),accepted:z.boolean()}).strict();
export type AiConsentInput=z.infer<typeof aiConsentSchema>;
export function hasCurrentAiConsent(consent:AiProcessingConsent|null|undefined):boolean{return consent?.accepted===true&&consent.version===AI_CONSENT_VERSION;}
export interface DeviceReminderSchedule {revision:number;generatedAt:string;validUntil:string;occurrences:Array<{id:string;reminderId:string;reminderVersion:number;occurrenceKey:string;fireAt:string;title:string;body:string}>}
export interface Snapshot { aiConsent?:AiProcessingConsent|null; revision: number; serverTime: string; profile: Profile; preferences: Preferences; concerns: Concern[]; observations: Observation[]; plans: Plan[]; logs: ActivityLog[]; followups: Followup[]; notifications: AppNotification[]; memories: MemoryFact[]; messages: Message[]; resources: Resource[];conversations:Conversation[];defaultConversationId:string;reminders:Reminder[];checkins:Checkin[];progress:ProgressSummary }

const short = z.string().trim().min(1).max(200);
const detail = z.string().trim().max(3000);
const side = z.enum(['left','right','unspecified']);
const base = { operationId: z.string().uuid(), sourceMessageId: z.string().uuid().optional() };
const timezone=timezoneSchema;
const category=z.enum(['exercise','nutrition','supplement','general']);
const localTime=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const reminderPayload=z.object({title:short,detail:detail.default(''),localTimes:z.array(localTime).min(1).max(8),weekdays:z.array(z.number().int().min(0).max(6)).min(1).max(7),timezone,startDate:z.iso.date(),enabled:z.boolean(),planId:z.string().uuid().optional(),taskId:z.string().uuid().optional()});
export const commandSchema = z.discriminatedUnion('type', [
 z.object({...base, type:z.literal('concern.create'), payload:z.object({title:short,details:detail,side,bodyRegion:short.default('knee')})}),
 z.object({...base, type:z.literal('concern.update'), entityId:z.string().uuid(),expectedVersion:z.number().int().positive(), payload:z.object({title:short.optional(),details:detail.optional(),side:side.optional(),status:z.enum(['open','monitoring','awaiting_update','user_reports_resolved']).optional()}).refine(v=>Object.keys(v).length>0)}),
 z.object({...base, type:z.literal('plan.create'), payload:z.object({title:short,kind:z.enum(['learning','personal','clinician_routine']),category:category.optional(),sourceLabel:short,tasks:z.array(z.object({title:short,detail,resourceId:z.string().max(100).optional()})).min(1).max(30)})}),
 z.object({...base, type:z.literal('plan.status'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({status:z.enum(['active','paused','completed'])})}),
 z.object({...base, type:z.literal('plan.revise'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({title:short,sourceLabel:short,category:category.optional(),tasks:z.array(z.object({id:z.string().uuid().optional(),title:short,detail,resourceId:z.string().max(100).optional()})).min(1).max(30)})}),
 z.object({...base, type:z.literal('activity.log'),payload:z.object({planId:z.string().uuid(),expectedPlanVersion:z.number().int().positive(),taskId:z.string().uuid(),completed:z.boolean(),note:detail.default('')})}),
 z.object({...base, type:z.literal('followup.schedule'),payload:z.object({concernId:z.string().uuid(),expectedVersion:z.number().int().positive(),dueAt:z.iso.datetime()})}),
 z.object({...base, type:z.literal('followup.cancel'),entityId:z.string().uuid(),payload:z.object({})}),
 z.object({...base, type:z.literal('preferences.update'),payload:z.object({language:z.enum(['en','hi','hinglish']).optional(),responseStyle:z.enum(['brief','detailed']).optional(),encouragement:z.enum(['gentle','direct']).optional(),followupsEnabled:z.boolean().optional(),timezone:z.string().max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true}catch{return false}}).optional(),quietStart:z.number().int().min(0).max(23).optional(),quietEnd:z.number().int().min(0).max(23).optional()})}),
 z.object({...base, type:z.literal('profile.update'),payload:z.object({name:z.string().trim().max(200).optional(),side:side.optional(),surgeryDate:z.iso.date().nullable().optional(),procedure:z.string().trim().max(200).optional(),graftType:short.nullable().optional(),restrictions:z.array(short).max(20).optional(),onboardingCompleted:z.boolean().optional(),onboardingTimezone:timezone.optional()}).refine(v=>v.onboardingTimezone===undefined||v.onboardingCompleted===true)}),
 z.object({...base, type:z.literal('notification.read'),entityId:z.string().uuid(),payload:z.object({})}),
 z.object({...base,type:z.literal('reminder.create'),payload:reminderPayload}),
 z.object({...base,type:z.literal('reminder.update'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:reminderPayload}),
 z.object({...base,type:z.literal('reminder.toggle'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({enabled:z.boolean()})}),
 z.object({...base,type:z.literal('checkin.log'),payload:z.object({targetType:z.enum(['plan','task','reminder']),targetId:z.string().uuid(),localDate:z.iso.date(),slot:localTime.optional(),completed:z.boolean(),note:detail.default('')})}),
 z.object({...base,type:z.literal('conversation.create'),payload:z.object({title:short.default('New chat')})}),
 z.object({...base,type:z.literal('conversation.rename'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({title:short})}),
 z.object({...base,type:z.literal('conversation.archive'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({archived:z.boolean()})}),
 z.object({...base,type:z.literal('conversation.bookmark'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({bookmarked:z.boolean()})}),
 z.object({...base,type:z.literal('message.bookmark'),entityId:z.string().uuid(),payload:z.object({bookmarked:z.boolean()})})
]);
export type Command = z.infer<typeof commandSchema>;
export type CommandDraft = Command extends infer C ? C extends Command ? Omit<C,'operationId'|'sourceMessageId'> : never : never;
export interface CommandResult { snapshot: Snapshot; duplicate: boolean; entityId?: string }
export interface SessionResponse { token:string; expiresAt:string; snapshot:Snapshot }
export const chatRequestSchema=z.object({messageId:z.string().uuid(),content:z.string().trim().min(1).max(4000),conversationId:z.string().uuid().optional()});
export interface ChatRequest { messageId:string; content:string;conversationId?:string }
export interface ChatResponse { message:Message; snapshot:Snapshot; provider:'demo'|'hive'; replayed:boolean }
export interface ApiError { error:{code:string;message:string} }
export interface AgentResult { content:string; resourceIds:string[];sources?:SourceCitation[];suggestions?:string[] }
export interface AgentInput { messageId:string; content:string; snapshot:Snapshot;conversationId?:string }
export interface AgentTools { getSnapshot:()=>Promise<Snapshot>; execute:(draft:CommandDraft)=>Promise<CommandResult>;getCommunity?:(input:{channel?:CommunityChannel;postId?:string})=>Promise<CommunityFeed|CommunityThread> }

export const COMMUNITY_CHANNELS=['general','recovery','exercise','nutrition','milestones','questions'] as const;
export type CommunityChannel=typeof COMMUNITY_CHANNELS[number];
export type CommunityReaction='support'|'celebrate'|'helpful';
export interface CommunityMember {id:string;alias:string;joined:boolean}
export interface CommunityPost {id:string;author:CommunityMember;channelId:CommunityChannel;title:string;body:string;version:number;mine:boolean;createdAt:string;updatedAt:string;commentCount:number;reactions:Record<CommunityReaction,number>;myReaction:CommunityReaction|null}
export interface CommunityComment {id:string;postId:string;author:CommunityMember;body:string;mine:boolean;createdAt:string}
export interface CommunityFeed {member:CommunityMember;posts:CommunityPost[];blockedMemberIds:string[];channels:readonly CommunityChannel[]}
export interface CommunityThread {post:CommunityPost;comments:CommunityComment[]}
export interface CommunityExport {member:CommunityMember;posts:CommunityPost[];comments:CommunityComment[];blockedMemberIds:string[]}
export interface PendingCommunityItem {id:string;targetType:'post'|'comment';postId?:string;title?:string;body:string;author:CommunityMember;createdAt:string;reports:{reason:string;createdAt:string}[]}
const communityBase={operationId:z.string().uuid()};
export const communityCommandSchema=z.discriminatedUnion('type',[
 z.object({...communityBase,type:z.literal('member.join'),payload:z.object({alias:z.string().trim().min(2).max(40),acceptRules:z.literal(true)})}),
 z.object({...communityBase,type:z.literal('post.create'),payload:z.object({channelId:z.enum(COMMUNITY_CHANNELS),title:short,body:detail.min(1)})}),
 z.object({...communityBase,type:z.literal('post.edit'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({channelId:z.enum(COMMUNITY_CHANNELS),title:short,body:detail.min(1)})}),
 z.object({...communityBase,type:z.literal('post.delete'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({})}),
 z.object({...communityBase,type:z.literal('comment.create'),payload:z.object({postId:z.string().uuid(),body:detail.min(1)})}),
 z.object({...communityBase,type:z.literal('comment.delete'),entityId:z.string().uuid(),payload:z.object({})}),
 z.object({...communityBase,type:z.literal('reaction.set'),entityId:z.string().uuid(),payload:z.object({reaction:z.enum(['support','celebrate','helpful']).nullable()})}),
 z.object({...communityBase,type:z.literal('report.create'),payload:z.object({targetType:z.enum(['post','comment']),targetId:z.string().uuid(),reason:short})}),
 z.object({...communityBase,type:z.literal('member.block'),payload:z.object({memberId:z.string().uuid(),blocked:z.boolean()})})
]);
export type CommunityCommand=z.infer<typeof communityCommandSchema>;
export interface CommunityResult {duplicate:boolean;entityId?:string;feed:CommunityFeed}
