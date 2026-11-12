import { z } from 'zod';

export type Side = 'left' | 'right' | 'unspecified';
export type ConcernStatus = 'open' | 'monitoring' | 'awaiting_update' | 'user_reports_resolved';
export interface Concern { id: string; title: string; details: string; side: Side; bodyRegion: string; status: ConcernStatus; version: number; sourceMessageId: string | null; createdAt: string; updatedAt: string }
export interface Observation { id: string; concernId: string; text: string; side: Side; sourceMessageId: string | null; origin: 'chat' | 'ui'; createdAt: string }
export interface PlanTask { id: string; title: string; detail: string; resourceId?: string }
export interface Plan { id: string; title: string; kind: 'learning' | 'clinician_routine'; status: 'active' | 'paused' | 'completed' | 'pending_review'; version: number; sourceLabel: string; tasks: PlanTask[]; createdAt: string }
export interface ActivityLog { id: string; planId: string; planVersion: number; taskId: string; completed: boolean; note: string; createdAt: string }
export interface Followup { id: string; concernId: string; concernVersion: number; dueAt: string; status: 'scheduled' | 'cancelled' | 'delivered' | 'skipped'; createdAt: string }
export interface AppNotification { id: string; concernId: string; title: string; body: string; read: boolean; createdAt: string }
export interface MemoryFact { key: string; text: string; sourceIds: string[]; updatedAt: string; kind: 'profile' | 'concern' | 'plan' | 'preference' }
export interface Message { id: string; role: 'user' | 'assistant'; content: string; createdAt: string; resourceIds?: string[] }
export interface Resource { id: string; title: string; publisher: string; url: string; summary: string; topic: string; type: 'article' | 'guideline' | 'video'; reviewStatus: 'reference_only'; publishedLabel: string }
export interface Preferences { language: 'en' | 'hi' | 'hinglish'; responseStyle: 'brief' | 'detailed'; encouragement: 'gentle' | 'direct'; followupsEnabled: boolean; timezone: string; quietStart: number; quietEnd: number }
export interface Profile { name: string; side: Side; surgeryDate: string | null; procedure: string; graftType: string | null; restrictions: string[]; demo: true }
export interface Snapshot { revision: number; serverTime: string; profile: Profile; preferences: Preferences; concerns: Concern[]; observations: Observation[]; plans: Plan[]; logs: ActivityLog[]; followups: Followup[]; notifications: AppNotification[]; memories: MemoryFact[]; messages: Message[]; resources: Resource[] }

const short = z.string().trim().min(1).max(200);
const detail = z.string().trim().max(3000);
const side = z.enum(['left','right','unspecified']);
const base = { operationId: z.string().uuid(), sourceMessageId: z.string().uuid().optional() };
export const commandSchema = z.discriminatedUnion('type', [
 z.object({...base, type:z.literal('concern.create'), payload:z.object({title:short,details:detail,side,bodyRegion:short.default('knee')})}),
 z.object({...base, type:z.literal('concern.update'), entityId:z.string().uuid(),expectedVersion:z.number().int().positive(), payload:z.object({title:short.optional(),details:detail.optional(),side:side.optional(),status:z.enum(['open','monitoring','awaiting_update','user_reports_resolved']).optional()}).refine(v=>Object.keys(v).length>0)}),
 z.object({...base, type:z.literal('plan.create'), payload:z.object({title:short,kind:z.enum(['learning','clinician_routine']),sourceLabel:short,tasks:z.array(z.object({title:short,detail,resourceId:z.string().max(100).optional()})).min(1).max(12)})}),
 z.object({...base, type:z.literal('plan.status'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({status:z.enum(['active','paused','completed'])})}),
 z.object({...base, type:z.literal('plan.revise'),entityId:z.string().uuid(),expectedVersion:z.number().int().positive(),payload:z.object({title:short,sourceLabel:short,tasks:z.array(z.object({id:z.string().uuid().optional(),title:short,detail,resourceId:z.string().max(100).optional()})).min(1).max(12)})}),
 z.object({...base, type:z.literal('activity.log'),payload:z.object({planId:z.string().uuid(),expectedPlanVersion:z.number().int().positive(),taskId:z.string().uuid(),completed:z.boolean(),note:detail.default('')})}),
 z.object({...base, type:z.literal('followup.schedule'),payload:z.object({concernId:z.string().uuid(),expectedVersion:z.number().int().positive(),dueAt:z.iso.datetime()})}),
 z.object({...base, type:z.literal('followup.cancel'),entityId:z.string().uuid(),payload:z.object({})}),
 z.object({...base, type:z.literal('preferences.update'),payload:z.object({language:z.enum(['en','hi','hinglish']).optional(),responseStyle:z.enum(['brief','detailed']).optional(),encouragement:z.enum(['gentle','direct']).optional(),followupsEnabled:z.boolean().optional(),timezone:z.string().max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true}catch{return false}}).optional(),quietStart:z.number().int().min(0).max(23).optional(),quietEnd:z.number().int().min(0).max(23).optional()})}),
 z.object({...base, type:z.literal('profile.update'),payload:z.object({name:short.optional(),side:side.optional(),surgeryDate:z.iso.date().nullable().optional(),procedure:short.optional(),graftType:short.nullable().optional(),restrictions:z.array(short).max(20).optional()})}),
 z.object({...base, type:z.literal('notification.read'),entityId:z.string().uuid(),payload:z.object({})})
]);
export type Command = z.infer<typeof commandSchema>;
export type CommandDraft = Command extends infer C ? C extends Command ? Omit<C,'operationId'|'sourceMessageId'> : never : never;
export interface CommandResult { snapshot: Snapshot; duplicate: boolean; entityId?: string }
export interface SessionResponse { token:string; expiresAt:string; snapshot:Snapshot }
export const chatRequestSchema=z.object({messageId:z.string().uuid(),content:z.string().trim().min(1).max(4000)});
export interface ChatRequest { messageId:string; content:string }
export interface ChatResponse { message:Message; snapshot:Snapshot; provider:'demo'|'hive'; replayed:boolean }
export interface ApiError { error:{code:string;message:string} }
export interface AgentResult { content:string; resourceIds:string[] }
export interface AgentInput { messageId:string; content:string; snapshot:Snapshot }
export interface AgentTools { getSnapshot:()=>Promise<Snapshot>; execute:(draft:CommandDraft)=>Promise<CommandResult> }
