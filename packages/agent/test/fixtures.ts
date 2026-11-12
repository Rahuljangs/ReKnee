import { randomUUID } from 'node:crypto';
import type { AgentInput, AgentTools, CommandDraft, Snapshot } from '@reeknee/contracts';

export function makeSnapshot(): Snapshot {
  return {
    revision: 1, serverTime: '2026-11-12T12:00:00.000Z',
    profile: { name: 'Demo Person', side: 'unspecified', surgeryDate: null, procedure: 'ACL reconstruction', graftType: null, restrictions: ['Follow your treating team’s protocol.'], demo: true },
    preferences: { language: 'en', responseStyle: 'brief', encouragement: 'gentle', followupsEnabled: true, timezone: 'Asia/Kolkata', quietStart: 22, quietEnd: 8 },
    concerns: [], observations: [], plans: [], logs: [], followups: [], notifications: [], memories: [], messages: [],
    conversations:[],defaultConversationId:'00000000-0000-4000-8000-000000000001',reminders:[],checkins:[],progress:{timezone:'Asia/Kolkata',today:'2026-11-12',days:[],currentStreak:0,longestStreak:0,totalCompleted:0,activeDays:0},
    resources: [
      { id: 'acl-overview', title: 'ACL recovery overview', publisher: 'Example Clinic', url: 'https://example.org/acl', summary: 'General ACL recovery education and questions about graft rehabilitation.', topic: 'ACL recovery graft', type: 'article', reviewStatus: 'reference_only', publishedLabel: 'Reference' },
      { id: 'recovery-guide', title: 'Understanding rehabilitation', publisher: 'Example Hospital', url: 'https://example.org/recovery', summary: 'Discuss your individual knee recovery protocol with the treating team.', topic: 'ACL rehabilitation', type: 'guideline', reviewStatus: 'reference_only', publishedLabel: 'Reference' },
    ],
  };
}

export function memoryStore(starting = makeSnapshot()) {
  const state = structuredClone(starting);
  const commands: CommandDraft[] = [];
  const tools: AgentTools = {
    getSnapshot: async () => structuredClone(state),
    execute: async draft => {
      commands.push(structuredClone(draft));
      let entityId: string | undefined;
      if (draft.type === 'concern.create') {
        entityId = randomUUID();
        state.concerns.push({ ...draft.payload, id: entityId, status: 'open', version: 1, sourceMessageId: randomUUID(), createdAt: state.serverTime, updatedAt: state.serverTime });
      } else if (draft.type === 'concern.update') {
        const concern = state.concerns.find(item => item.id === draft.entityId);
        if (!concern) throw Object.assign(new Error('private database details'), { code: 'NOT_FOUND' });
        if (concern.version !== draft.expectedVersion) throw Object.assign(new Error('private stale version details'), { code: 'VERSION_CONFLICT' });
        Object.assign(concern, draft.payload, { version: concern.version + 1, updatedAt: state.serverTime });
        entityId = concern.id;
      } else if (draft.type === 'plan.create') {
        entityId = randomUUID();
        state.plans.push({ ...draft.payload, id: entityId, status: 'active', version: 1, tasks: draft.payload.tasks.map(task => ({ ...task, id: randomUUID() })), createdAt: state.serverTime });
      } else if (draft.type === 'followup.schedule') {
        entityId = randomUUID();
        state.followups.push({ id: entityId, concernId: draft.payload.concernId, concernVersion: draft.payload.expectedVersion, dueAt: draft.payload.dueAt, status: 'scheduled', createdAt: state.serverTime });
      } else if (draft.type === 'followup.cancel') {
        const followup = state.followups.find(item => item.id === draft.entityId);
        if (followup) followup.status = 'cancelled';
      } else if (draft.type === 'preferences.update') Object.assign(state.preferences, draft.payload);
      else if(draft.type==='reminder.create'){
        entityId=randomUUID();state.reminders.push({...draft.payload,id:entityId,version:1,provenance:'user_defined',nextDueAt:null,createdAt:state.serverTime,updatedAt:state.serverTime});
      }else if(draft.type==='reminder.update'){
        const existing=state.reminders.find(item=>item.id===draft.entityId);if(existing)Object.assign(existing,draft.payload,{version:existing.version+1});entityId=existing?.id;
      }else if(draft.type==='plan.revise'){
        const existing=state.plans.find(item=>item.id===draft.entityId);if(existing)Object.assign(existing,draft.payload,{tasks:draft.payload.tasks.map(item=>({...item,id:item.id??randomUUID()})),version:existing.version+1});entityId=existing?.id;
      }else if(draft.type==='message.bookmark'){
        const message=state.messages.find(item=>item.id===draft.entityId);if(message)message.bookmarked=draft.payload.bookmarked;
      }else if(draft.type==='checkin.log'){
        entityId=randomUUID();state.checkins.push({...draft.payload,id:entityId,timezone:state.preferences.timezone,createdAt:state.serverTime,updatedAt:state.serverTime});
      }
      state.revision++;
      return { snapshot: structuredClone(state), duplicate: false, entityId };
    },
  };
  const input = (content: string): AgentInput => ({ messageId: randomUUID(), content, snapshot: structuredClone(state) });
  return { state, commands, tools, input };
}
