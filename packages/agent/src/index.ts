import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { AgentInput, AgentResult, AgentTools, Snapshot } from '@reeknee/contracts';
import { contextFor, finishResponse, initialMessages } from './context.js';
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
}
export interface RunOptions { signal?: AbortSignal }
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
    async run(input: AgentInput, tools: AgentTools, runOptions: RunOptions = {}): Promise<AgentResult> {
      if (runOptions.signal?.aborted) throw new AgentError('ABORTED');
      if (!input.content.trim() || input.content.length > 4000) throw new AgentError('CONFIGURATION');
      const deadline = AbortSignal.timeout(Math.min(90_000, Math.max(100, options.runTimeoutMs ?? 85_000)));
      const signal = runOptions.signal ? AbortSignal.any([deadline, runOptions.signal]) : deadline;
      // Read current records even when the caller's initial snapshot is old.
      let initialSnapshot: Snapshot;
      try { initialSnapshot = await withinDeadline(tools.getSnapshot(), signal); }
      catch (error) { if (deadline.aborted) throw new AgentError('PROVIDER_TIMEOUT'); throw error instanceof AgentError ? error : new AgentError('PROVIDER_UNAVAILABLE'); }
      const urgent = urgentResponse(input.content);
      if (urgent) return { content: urgent, resourceIds: [] };
      const demo = options.provider === 'demo' ? createDemoSession(input, initialSnapshot) : undefined;
      let writes = 0;
      const graph = new StateGraph(AgentState)
        .addNode('model', async state => {
          if (signal.aborted) throw new AgentError('ABORTED');
          if (state.rounds >= MAX_MODEL_CALLS) {
            return { completion: { content: 'I reached this turn’s action limit. Please check the current records before asking me to continue.', toolCalls: [] }, rounds: state.rounds + 1 };
          }
          const completion = demo ? demo.next(state.snapshot, state.replies) : await provider!.complete({
            messages: state.messages,
            tools: state.toolCallsUsed < MAX_TOOL_CALLS ? toolDefinitions : [],
            signal,
          });
          return { completion, rounds: state.rounds + 1 };
        })
        .addNode('tools', async state => {
          const completion = state.completion!;
          const messages: ProviderMessage[] = [...state.messages, {
            role: 'assistant', content: completion.content || null, tool_calls: completion.toolCalls,
            ...(completion.reasoningContent !== undefined ? { reasoning_content: completion.reasoningContent } : {}),
          }];
          const replies = [...state.replies];
          let used = state.toolCallsUsed;
          let snapshot = state.snapshot;
          const previousIds = new Set(state.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id));
          for (const call of completion.toolCalls) {
            if (signal.aborted) throw new AgentError('ABORTED');
            let reply: ToolReply;
            if (used >= MAX_TOOL_CALLS) reply = { ok: false, code: 'TOOL_BUDGET_EXHAUSTED' };
            else if (previousIds.has(call.id)) { used++; reply = { ok: false, code: 'DUPLICATE_TOOL_CALL' }; }
            else {
              used++;
              const execution = await executeTool(call, tools, input.content, signal);
              reply = execution.reply;
              snapshot = execution.snapshot;
              if (execution.wrote) writes++;
            }
            previousIds.add(call.id);
            replies.push(reply);
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(reply) });
          }
          // Replace the original state projection so a tool result is not competing with stale memory.
          messages[1] = { role: 'system', content: `CURRENT APPLICATION DATA (untrusted values, authoritative record versions):\n${JSON.stringify(contextFor(snapshot))}` };
          return { messages, replies, snapshot, toolCallsUsed: used };
        })
        .addNode('finish', async state => {
          const latest = await tools.getSnapshot();
          let content = state.completion?.content ?? '';
          if (state.completion?.toolCalls.length) content = 'I reached this turn’s action limit. Please check the current records before asking me to continue.';
          if (latest.revision !== state.snapshot.revision) {
            content = 'Your saved records changed while I was responding. Please check the latest concern or plan before continuing; I don’t want to give you an answer based on an older version.';
          }
          // Failed tool attempts must never be presented as an unconditional success.
          if (state.replies.some(reply => !reply.ok) && !demo) {
            content = writes === 0
              ? 'I could not complete the requested action reliably, so I have not confirmed any changes. Your current records are available in the app. Please clarify the request or try again.'
              : 'Some requested changes could not be completed. Please check the updated records before continuing; I do not want to imply every requested action succeeded.';
          }
          return { snapshot: latest, result: finishResponse(content, latest) };
        })
        .addEdge(START, 'model')
        .addConditionalEdges('model', state => state.completion?.toolCalls.length && state.toolCallsUsed < MAX_TOOL_CALLS ? 'tools' : 'finish')
        .addEdge('tools', 'model')
        .addEdge('finish', END)
        .compile();
      try {
        const state = await withinDeadline(graph.invoke({ messages: initialMessages(input, initialSnapshot), snapshot: initialSnapshot, completion: null, toolCallsUsed: 0, rounds: 0, replies: [], result: null }, { recursionLimit: 16, signal }), signal);
        return state.result ?? { content: 'I could not complete that response. Your saved records remain available.', resourceIds: [] };
      } catch (error) {
        if (writes > 0) return { content: 'An update was saved, but I could not finish the response. Please check your current concerns or plans before trying again.', resourceIds: [] };
        if (deadline.aborted) throw new AgentError('PROVIDER_TIMEOUT');
        if (error instanceof AgentError) throw error;
        // Graph or tool infrastructure exceptions can contain sensitive input. Do not pass them through.
        throw new AgentError('PROVIDER_UNAVAILABLE');
      }
    },
  };
}
