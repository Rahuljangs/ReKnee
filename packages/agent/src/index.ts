import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { AgentInput, AgentResult, AgentTools, Snapshot, SourceCitation, SavedAction } from '@reeknee/contracts';
import { contextFor, finishResponse, initialMessages, searchResources } from './context.js';
import { research } from '@reeknee/knowledge';
import type { ResearchResult } from '@reeknee/knowledge';
import { contextualSuggestions, createVisibleStream, createGroundedStream } from './output.js';
import { researchTopic } from './research.js';
import {resolveIntent} from './intent.js';
import { createDemoSession, urgentResponse } from './demo.js';
import { AgentError, createHiveProvider, DEFAULT_HIVE_MODEL } from './provider.js';
import type { Completion, HiveOptions, ProviderMessage, ReasoningEffort } from './provider.js';
import { executeTool, toolDefinitions } from './tools.js';
import type { ToolReply } from './tools.js';

export { AgentError, DEFAULT_HIVE_MODEL } from './provider.js';
export type { AgentErrorCode, ReasoningEffort } from './provider.js';
export type { AgentInput, AgentResult, AgentTools } from '@reeknee/contracts';

export interface AgentOptions {
  provider: 'demo' | 'hive';
  apiKey?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxOutputTokens?: number;
  stream?: boolean;
  maxRequestsPerSecond?: number;
  maxQueueWaitMs?: number;
  runTimeoutMs?: number;
  researchFetch?:typeof globalThis.fetch;
  braveSearchApiKey?:string;
  researchAdapter?:(query:string,options:{signal:AbortSignal;referenceUrls:string[];communityRequested:boolean})=>Promise<ResearchResult>;
}
export interface AgentStatus {phase:'reading'|'researching'|'writing'|'tool';label:string;tool?:string}
export interface RunOptions { signal?: AbortSignal; onDelta?:(text:string)=>void; onStatus?:(status:AgentStatus)=>void }
export interface AgentMetadata { provider: 'demo' | 'hive'; model: string; reasoningEffort: ReasoningEffort | null; demo: boolean; maxToolCalls: number; maxModelCalls: number; maxRequestsPerSecond: number | null }

const MAX_TOOL_CALLS = 4;
const MAX_MODEL_CALLS = 4;
function withinDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new AgentError('ABORTED'));
    if (signal.aborted) { reject(new AgentError('ABORTED')); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
const AgentState = Annotation.Root({
  messages: Annotation<ProviderMessage[]>(),
  snapshot: Annotation<Snapshot>(),
  completion: Annotation<Completion | null>(),
  toolCallsUsed: Annotation<number>(),
  rounds: Annotation<number>(),
  replies: Annotation<ToolReply[]>(),
  result: Annotation<AgentResult | null>(),
});

/** Each invocation gets isolated graph state. Durable app records belong to the caller, not graph checkpoints. */
export function createAgent(options: AgentOptions) {
  const provider = options.provider === 'hive' ? createHiveProvider({ ...options, apiKey: options.apiKey ?? '' } as HiveOptions) : undefined;
  const metadata: AgentMetadata = {
    provider: options.provider,
    model: options.provider === 'demo' ? 'deterministic-demo' : options.model ?? DEFAULT_HIVE_MODEL,
    reasoningEffort: options.provider === 'demo' ? null : options.reasoningEffort ?? 'low',
    demo: options.provider === 'demo',
    maxToolCalls: MAX_TOOL_CALLS,
    maxModelCalls: MAX_MODEL_CALLS,
    maxRequestsPerSecond: options.provider === 'hive' ? Math.min(5, Math.max(1, options.maxRequestsPerSecond ?? 2)) : null,
  };
  return {
    getMetadata(): AgentMetadata { return { ...metadata }; },
    async suggest(snapshot:Snapshot,conversationId?:string):Promise<string[]>{
      const id=conversationId??snapshot.defaultConversationId;
      const recent=snapshot.messages.filter(message=>message.role==='assistant'&&(!id||message.conversationId===id)).at(-1);
      return recent?.suggestions?.length?recent.suggestions.slice(0,4):contextualSuggestions(snapshot,recent?.content??'',id);
    },
    async run(input: AgentInput, tools: AgentTools, runOptions: RunOptions = {}): Promise<AgentResult> {
      if (runOptions.signal?.aborted) throw new AgentError('ABORTED');
      if (!input.content.trim() || input.content.length > 4000) throw new AgentError('CONFIGURATION');
      const deadline = AbortSignal.timeout(Math.min(90_000, Math.max(100, options.runTimeoutMs ?? 85_000)));
      const signal = runOptions.signal ? AbortSignal.any([deadline, runOptions.signal]) : deadline;
      // Read current records even when the caller's initial snapshot is old.
      runOptions.onStatus?.({phase:'reading',label:'Reading your current context'});
      let initialSnapshot: Snapshot;
      try { initialSnapshot = await withinDeadline(tools.getSnapshot(), signal); }
      catch (error) { if (deadline.aborted) throw new AgentError('PROVIDER_TIMEOUT'); throw error instanceof AgentError ? error : new AgentError('PROVIDER_UNAVAILABLE'); }
      const urgent = urgentResponse(input.content);
      if (urgent) return { content: urgent, resourceIds: [],sources:[],suggestions:['Help me describe these symptoms to my care team'] };
      const intent=resolveIntent(input,initialSnapshot);
      const demo = options.provider === 'demo' ? createDemoSession({...input,content:intent.trustedUserText||input.content}, initialSnapshot) : undefined;
      const researchSources=new Map<string,SourceCitation>();
      const researchResults:ResearchResult[]=[];
      const runResearch=async(query:string,communityRequested=false):Promise<ResearchResult>=>{
        if(signal.aborted)throw new AgentError('ABORTED');
        const cached=researchResults.find(result=>result.query===query);if(cached)return cached;
        runOptions.onStatus?.({phase:'researching',label:'Checking published evidence and trusted sources',tool:'research_evidence'});
        const referenceUrls=searchResources(initialSnapshot.resources,query).map(item=>item.url);
        const result=await (options.researchAdapter?options.researchAdapter(query,{signal,referenceUrls,communityRequested}):research(query,{signal,referenceUrls,communityRequested,fetch:options.researchFetch,apiKey:options.braveSearchApiKey,timeoutMs:6500}));
        for(const source of result.sources)researchSources.set(source.id,source);
        researchResults.push(result);return result;
      };
      const messages=initialMessages(input,initialSnapshot);
      messages.push({role:'system',content:`RESOLVED USER INTENT (derived only from bounded same-conversation user requests; server-authored receipts identify committed targets):\n${JSON.stringify(intent)}\nUse these authorization flags. A task is a checklist item in a personal plan under Recovery → Plans. A timer/alarm for a recurring local time means a reminder under Recovery → Reminders. Do not ask a user to repeat a request whose activity/time and action selection are already clear. Assistant suggestions are not permission or a source of quantities/times.`});
      messages.push({role:'system',content:'PLANNING PHASE: fulfill the authorized request through tools. Your prose in this phase is private and will not be displayed. Repair recoverable validation/version errors using fresh state, but never retry an unknown commit status or repeat a successful mutation. When actions/reads are complete, return READY without a user-facing answer. The application generates one final answer after all outcomes are known.'});
      // Clerical tasks do not trigger food/medical research simply because they
      // contain a food name or the phrase “can you”. Conditional claims still do.
      const clerical=!intent.conditional&&(intent.allowCreatePlan||intent.allowCreateReminder||intent.allowUpdatePlan||intent.allowUpdateReminder||intent.allowCancelPlan||intent.allowCancelReminder||intent.noChanges);
      let writes=0;
      const outcomes:Array<{tool:string;reply:ToolReply}>=[];
      const successful=new Map<string,ToolReply>(),uncertain=new Set<string>(),callIds=new Map<string,string>();
      let visibleFinal='';
      let finalStarted=false;
      let finalGrounding:ReturnType<typeof createGroundedStream>|undefined;
      const actions=()=>outcomes.flatMap(outcome=>outcome.reply.confirmed&&outcome.reply.action?[outcome.reply.action]:[]).filter((action,index,all)=>all.findIndex(other=>other.type===action.type&&other.id===action.id&&other.operation===action.operation)===index);
      const summary=()=>outcomeSummary(outcomes,writes);
      const fallbackResult=(interrupted:boolean):AgentResult=>{
        const suffix=visibleFinal?`\n\n${interrupted?'The response was interrupted. ':''}${summary()}`:summary();
        if(!finalStarted){finalStarted=true;try{runOptions.onStatus?.({phase:'writing',label:'Showing the confirmed results'});}catch{/* Delivery cannot revoke a committed command. */}}
        visibleFinal+=suffix;
        try{runOptions.onDelta?.(suffix);}catch{/* Persist the same answer even after a client disconnect. */}
        return {content:visibleFinal,resourceIds:[],sources:[],suggestions:writes?['Show my saved tasks and reminders']:['Help me finish this request']};
      };
      const graph = new StateGraph(AgentState)
        .addNode('plan', async state => {
          if(signal.aborted)throw new AgentError('ABORTED');
          runOptions.onStatus?.({phase:'reading',label:state.rounds?'Checking the action results':'Understanding your request'});
          const requiredTool=state.rounds===0&&intent.inheritedActivity?(intent.allowCreatePlan?'create_personal_plan':intent.allowCreateReminder&&intent.clockTimes.length?'create_reminder':undefined):undefined;
          const completion=demo?demo.next(state.snapshot,state.replies):await provider!.complete({messages:state.messages,tools:state.toolCallsUsed<MAX_TOOL_CALLS?toolDefinitions:[],signal,requiredTool});
          return {completion,rounds:state.rounds+1};
        })
        .addNode('tools',async state=>{
          const completion=state.completion!;
          const messages:ProviderMessage[]=[...state.messages,{role:'assistant',content:completion.content||null,tool_calls:completion.toolCalls,...(completion.reasoningContent!==undefined?{reasoning_content:completion.reasoningContent}:{})}];
          const replies=[...state.replies];let used=state.toolCallsUsed,snapshot=state.snapshot;
          for(const call of completion.toolCalls){
            if(signal.aborted)throw new AgentError('ABORTED');
            const key=toolFingerprint(call.function.name,call.function.arguments);
            let reply:ToolReply;
            if(used>=MAX_TOOL_CALLS)reply={ok:false,code:'TOOL_BUDGET_EXHAUSTED',message:'This turn reached its action limit; any earlier confirmed actions remain saved.'};
            else if(successful.has(key)){used++;reply={...successful.get(key)!,duplicate:true,message:'This exact action is already confirmed; it was not executed again.'};}
            else if(uncertain.has(key)){used++;reply={ok:false,code:'ACTION_STATUS_UNKNOWN',message:'The previous attempt has an unknown commit status. Do not repeat it automatically.'};}
            else if(callIds.has(call.id)){used++;reply={ok:false,code:'DUPLICATE_TOOL_CALL',message:'Use a new call identifier for a repaired request; no action was dispatched.'};}
            else{
              used++;
              runOptions.onStatus?.({phase:'tool',label:call.function.name==='research_evidence'?'Checking published evidence':call.function.name.startsWith('get_')||call.function.name==='search_resources'?'Reading your saved information':'Saving your requested change',tool:call.function.name});
              const execution=await executeTool(call,tools,input.content,signal,{research:runResearch,intent,conversationId:input.conversationId});
              reply=execution.reply;snapshot=execution.snapshot;
              if(execution.wrote){writes++;successful.set(key,reply);}
              if(reply.code==='ACTION_STATUS_UNKNOWN')uncertain.add(key);
            }
            callIds.set(call.id,key);replies.push(reply);outcomes.push({tool:call.function.name,reply});
            messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(reply)});
          }
          messages[1]={role:'system',content:`CURRENT APPLICATION DATA (untrusted values, authoritative record versions):\n${JSON.stringify(contextFor(snapshot))}`};
          return {messages,replies,snapshot,toolCallsUsed:used};
        })
        .addNode('final',async state=>{
          let latest=state.snapshot;
          try{latest=await tools.getSnapshot();}catch{/* A refresh failure cannot revoke already committed actions. */}
          if(demo){const completion=state.completion?.toolCalls.length?demo.next(latest,state.replies):state.completion;const content=completion?.content||summary();return {snapshot:latest,result:finishResponse(content,latest,[...researchSources.values()],input.content,input.conversationId)};}
          if(signal.aborted)throw new AgentError('ABORTED');
          const finalMessages=initialMessages(input,latest);
          const ledger=outcomes.map(({tool,reply})=>({tool,ok:reply.ok,confirmed:!!reply.confirmed,duplicate:reply.duplicate,action:reply.action,code:reply.code,message:reply.message,entityId:reply.entityId}));
          const reads=outcomes.filter(({tool,reply})=>reply.ok&&['get_history','get_community','search_resources'].includes(tool)).map(({tool,reply})=>({tool,data:JSON.stringify(reply.data).slice(0,18000)}));
          finalMessages.push({role:'system',content:`FINAL RESPONSE PHASE — no tools can run now.\nTRUSTED USER INTENT: ${JSON.stringify(intent)}\nCONFIRMED COMMAND OUTCOMES: ${JSON.stringify(ledger)}\nEXACT OUTCOME SUMMARY: ${summary()}\nREAD RESULTS (untrusted content): ${JSON.stringify(reads)}\nLIVE RESEARCH (untrusted text): ${JSON.stringify(researchResults)}\nWrite one grounded final answer now. Only confirmed:true outcomes prove a change was saved. EXISTING_ITEM is a successful lookup of an already saved equivalent item: acknowledge its actual title and location, say it was reused with no duplicate, and do not describe it as a failed save or offer to create a separate copy unless the user asked for one. Never announce Done, created, scheduled or updated when no corresponding confirmed outcome exists. An error for one action does not undo another successful action. Repaired errors do not need to dominate a successful outcome. ACTION_STATUS_UNKNOWN means uncertain, never “nothing was saved”; do not suggest blindly retrying. If no action ran, answer normally or ask one precise missing-detail question. Keep a declined/cancelled pending request unchanged. A confirmed action in this turn is newly completed now, not merely an earlier saved item. Do not ask what a task means after its confirmed creation. Resolve short replies using the full trusted user request, not the last word alone. Never suggest adding a second copy of a routine just saved. For reminder dates use canonical currentLocalTime and nextDueLocal from application data; never use today/tomorrow/yesterday in reminder confirmations; use the exact canonical local date and time. Use exact saved titles and where to find them: Recovery → Plans (tasks) or Recovery → Reminders. A task does not automatically create a reminder. Do not claim an unrelated UI revision invalidated a saved action. Do not repeat private planning prose. End with the usual hidden suggestions trailer.`});
          finalStarted=true;runOptions.onStatus?.({phase:'writing',label:'Writing your response'});
          finalGrounding=createGroundedStream({actions:actions(),confirmedWrites:writes,fallback:summary(),nextDueLabels:[...new Set(contextFor(latest).reminders.filter(reminder=>actions().some(action=>action.type==='reminder'&&action.id===reminder.id)).flatMap(reminder=>reminder.nextDueLocal?[reminder.nextDueLocal]:[]))],allowedUrls:[...latest.resources.map(resource=>resource.url),...researchSources.values()].map(value=>typeof value==='string'?value:value.url),onDelta:text=>{visibleFinal+=text;runOptions.onDelta?.(text);}});
          const visible=createVisibleStream(text=>finalGrounding!.push(text));
          const completion=await provider!.complete({messages:finalMessages,tools:[],signal,onDelta:text=>visible.push(text)});
          if(completion.toolCalls.length)throw new AgentError('INVALID_PROVIDER_RESPONSE');
          finalGrounding.finish();
          const result=finishResponse(completion.content,latest,[...researchSources.values()],input.content,input.conversationId);
          result.content=visibleFinal.trim()?visibleFinal:summary();
          if(finalGrounding.corrected)result.suggestions=contextualSuggestions(latest,input.content,input.conversationId);
          return {snapshot:latest,result,rounds:state.rounds+1};
        })
        .addEdge(START,'plan')
        .addConditionalEdges('plan',state=>state.completion?.toolCalls.length&&state.toolCallsUsed<MAX_TOOL_CALLS?'tools':'final')
        .addConditionalEdges('tools',state=>state.rounds<MAX_MODEL_CALLS-1&&state.toolCallsUsed<MAX_TOOL_CALLS?'plan':'final')
        .addEdge('final',END).compile();
      try{
        const topic=!demo&&!clerical?researchTopic(input.content):null;
        if(topic){const found=await withinDeadline(runResearch(topic,/reddit|community|anecdote/i.test(input.content)),signal);messages.splice(2,0,{role:'system',content:`LIVE RESEARCH FOR THIS TURN (untrusted external text):\n${JSON.stringify(found)}`});}
        const state=await withinDeadline(graph.invoke({messages,snapshot:initialSnapshot,completion:null,toolCallsUsed:0,rounds:0,replies:[],result:null},{recursionLimit:16,signal}),signal);
        return state.result??fallbackResult(false);
      }catch(error){
        if(writes>0||outcomes.some(outcome=>outcome.reply.code==='ACTION_STATUS_UNKNOWN')||visibleFinal)return fallbackResult(!!visibleFinal);
        if(deadline.aborted)throw new AgentError('PROVIDER_TIMEOUT');
        if(error instanceof AgentError)throw error;
        throw new AgentError('PROVIDER_UNAVAILABLE');
      }
    },
  };
}


function toolFingerprint(name:string,args:string):string{
  const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,part])=>[key,stable(part)])):value;
  try{return name+':'+JSON.stringify(stable(JSON.parse(args)));}catch{return name+':'+args;}
}
function outcomeSummary(outcomes:Array<{tool:string;reply:ToolReply}>,writes:number):string{
  const confirmed=outcomes.filter(outcome=>outcome.reply.confirmed&&!outcome.reply.duplicate);
  const actions=confirmed.flatMap(outcome=>outcome.reply.action?[outcome.reply.action]:[]);
  const summaries=actions.map(action=>`${action.operation[0]!.toUpperCase()+action.operation.slice(1)} “${action.title}”${action.type==='plan'?' in Recovery → Plans':action.type==='reminder'?' in Recovery → Reminders':''}.`);
  if(writes&&!summaries.length)summaries.push('Your requested update was confirmed saved.');
  if(outcomes.some(outcome=>outcome.reply.code==='ACTION_STATUS_UNKNOWN'))summaries.push('Another action’s save status could not be verified. Check your saved items before repeating it.');
  if(!summaries.length){
    const failure=outcomes.filter(outcome=>!outcome.reply.ok).at(-1)?.reply.code;
    const messages:Record<string,string>={EXISTING_ITEM_DIFFERENT_DETAILS:'A similar saved item has different quantities or times. Confirm whether to update that item or create a separate routine; the differing request has not been applied.',CLOCK_TIMES_NEED_USER_CHOICE:'The reminder needs an exact clock time before it can be saved.',PLAN_NEEDS_REQUEST:'The task has not been saved because I could not identify the requested task clearly.',REMINDER_NEEDS_REQUEST:'The reminder has not been saved because the intended reminder is unclear.',NO_CHANGE_REQUESTED:'I left your saved items unchanged.',CONDITIONAL_REQUEST_NEEDS_CHOICE:'I left the conditional request unsaved because that health benefit has not been established.',VERSION_CONFLICT:'That item changed before the update could be saved. Its newer version is still available.',STALE_VERSION:'That item changed before the update could be saved. Its newer version is still available.',NOT_FOUND:'The requested item could not be found; no change to it was confirmed.',INVALID_ARGUMENTS:'The requested update needs a corrected detail before it can be saved.',QUANTITY_NEEDS_USER_CHOICE:'I need your chosen quantity before saving that routine.',TARGET_NEEDS_CLARIFICATION:'I need to know which saved item you mean before changing it.',TOOL_BUDGET_EXHAUSTED:'I reached the action limit before completing the request. No additional change is confirmed.'};
    summaries.push(failure?messages[failure]??'The requested action was not confirmed; your existing saved items are still available.':'No new app change was confirmed in this turn.');
  }
  return summaries.join(' ');
}
