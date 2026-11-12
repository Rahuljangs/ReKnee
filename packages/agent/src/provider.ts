export type ReasoningEffort = 'none' | 'low' | 'high' | 'max';
export type AgentErrorCode = 'CONFIGURATION' | 'PROVIDER_UNAVAILABLE' | 'RATE_LIMITED' | 'PROVIDER_TIMEOUT' | 'ABORTED' | 'INVALID_PROVIDER_RESPONSE' | 'OUTPUT_TRUNCATED';

const errorMessages: Record<AgentErrorCode, string> = {
  CONFIGURATION: 'The assistant provider is not configured correctly.',
  PROVIDER_UNAVAILABLE: 'The assistant service is temporarily unavailable. Your saved records are still available.',
  RATE_LIMITED: 'The assistant is busy. Please try again shortly.',
  PROVIDER_TIMEOUT: 'The assistant took too long to respond. Please try again.',
  ABORTED: 'The assistant request was cancelled.',
  INVALID_PROVIDER_RESPONSE: 'The assistant returned an incomplete response. Please try again.',
  OUTPUT_TRUNCATED: 'The assistant could not finish within its response limit. Please try a shorter request.',
};

/** Deliberately excludes upstream response bodies, credentials, prompts and causes. */
export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly retryAfterSeconds?: number;
  constructor(code: AgentErrorCode, retryAfterSeconds?: number) {
    super(errorMessages[code]);
    this.name = 'AgentError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface ProviderMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string; reasoning_content?: string }
export interface ToolDefinition { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface Usage { promptTokens: number; completionTokens: number; totalTokens: number }
export interface Completion { content: string; toolCalls: ToolCall[]; usage?: Usage; reasoningContent?: string }
export interface CompletionRequest { messages: ProviderMessage[]; tools: ToolDefinition[]; signal?: AbortSignal; onDelta?:(text:string)=>void;requiredTool?:string }
export interface Provider { complete(request: CompletionRequest): Promise<Completion> }
export interface HiveOptions { apiKey: string; model?: string; reasoningEffort?: ReasoningEffort; baseUrl?: string; fetch?: typeof globalThis.fetch; timeoutMs?: number; maxOutputTokens?: number; stream?: boolean; maxRequestsPerSecond?: number; maxQueueWaitMs?: number }

export const DEFAULT_HIVE_MODEL = 'deepseek-ai/deepseek-v4.1-flash-1017';
const MAX_RESPONSE_BYTES = 1_000_000;
let nextHiveStart = 0;

/** One process-wide start budget, shared by all user sessions and both model choices. */
async function reserveHiveSlot(signal: AbortSignal, requestsPerSecond: number, maxQueueWaitMs: number): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, nextHiveStart - now);
  if (wait > maxQueueWaitMs) throw new AgentError('RATE_LIMITED', Math.ceil(wait / 1000));
  nextHiveStart = Math.max(now, nextHiveStart) + 1000 / requestsPerSecond;
  if (signal.aborted) throw new AgentError('ABORTED');
  if (!wait) return;
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new AgentError('ABORTED')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, wait);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function usageFrom(raw: unknown): Usage | undefined {
  const value = object(raw);
  if (!value) return undefined;
  const number = (key: string) => typeof value[key] === 'number' && Number.isFinite(value[key]) ? Math.max(0, value[key] as number) : 0;
  return { promptTokens: number('prompt_tokens'), completionTokens: number('completion_tokens'), totalTokens: number('total_tokens') };
}

function readCall(raw: unknown, index: number): ToolCall {
  const call = object(raw);
  const fn = object(call?.function);
  if (!call || !fn || typeof call.id !== 'string' || !call.id || typeof fn.name !== 'string' || !fn.name || typeof fn.arguments !== 'string' || fn.arguments.length > 24_000 || index > 15) {
    throw new AgentError('INVALID_PROVIDER_RESPONSE');
  }
  return { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } };
}

function parseCompletion(raw: unknown): Completion {
  const data = object(raw);
  const choice = object(Array.isArray(data?.choices) ? data.choices[0] : undefined);
  const message = object(choice?.message);
  if (!message) throw new AgentError('INVALID_PROVIDER_RESPONSE');
  if (choice?.finish_reason === 'length') throw new AgentError('OUTPUT_TRUNCATED');
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.map(readCall) : [];
  const content = typeof message.content === 'string' ? message.content : '';
  if (!content.trim() && !toolCalls.length) throw new AgentError('INVALID_PROVIDER_RESPONSE');
  return { content, toolCalls, usage: usageFrom(data?.usage), reasoningContent: typeof message.reasoning_content === 'string' ? message.reasoning_content : undefined };
}

/** Assemble SSE tool fragments before dispatching any application action. */
export async function readHiveStream(body: ReadableStream<Uint8Array>, onDelta?:(text:string)=>void, signal?:AbortSignal): Promise<Completion> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', content = '', reasoningContent = '', bytes = 0, finished = false;
  let usage: Usage | undefined;
  const calls = new Map<number, ToolCall>();
  const abort=()=>{void reader.cancel().catch(()=>undefined);};
  signal?.addEventListener('abort',abort,{once:true});
  const consume = (event: string) => {
    const payload = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!payload) return;
    if (payload.trim() === '[DONE]') { finished = true; return; }
    let raw: unknown;
    try { raw = JSON.parse(payload); } catch { throw new AgentError('INVALID_PROVIDER_RESPONSE'); }
    const data = object(raw);
    if (!data || data.error) throw new AgentError('INVALID_PROVIDER_RESPONSE');
    usage = usageFrom(data.usage) ?? usage;
    const choice = object(Array.isArray(data.choices) ? data.choices[0] : undefined);
    if (!choice) return; // Hive sends a final usage-only chunk.
    if (choice.finish_reason === 'length') throw new AgentError('OUTPUT_TRUNCATED');
    const delta = object(choice.delta);
    if (!delta) return;
    if (typeof delta.content === 'string') { content += delta.content; if(delta.content)onDelta?.(delta.content); }
    // Retain only for the provider's in-flight tool loop; never surface or materialize as a health fact.
    if (typeof delta.reasoning_content === 'string') reasoningContent += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) for (const rawCall of delta.tool_calls) {
      const fragment = object(rawCall);
      const index = fragment?.index;
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) > 15) throw new AgentError('INVALID_PROVIDER_RESPONSE');
      const call = calls.get(index as number) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
      if (typeof fragment?.id === 'string' && fragment.id !== call.id) call.id += fragment.id;
      const fn = object(fragment?.function);
      if (typeof fn?.name === 'string' && fn.name !== call.function.name) call.function.name += fn.name;
      if (typeof fn?.arguments === 'string') call.function.arguments += fn.arguments;
      if (call.function.arguments.length > 24_000) throw new AgentError('INVALID_PROVIDER_RESPONSE');
      calls.set(index as number, call);
    }
  };
  try {
    while (!finished) {
      if(signal?.aborted)throw new AgentError('ABORTED');
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new AgentError('INVALID_PROVIDER_RESPONSE');
      buffer += decoder.decode(chunk.value, { stream: true });
      let match: RegExpMatchArray | null;
      while ((match = buffer.match(/\r?\n\r?\n/)) && match.index !== undefined) {
        const event = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        consume(event);
        if (finished) break;
      }
    }
    buffer += decoder.decode();
    if (!finished && buffer.trim()) consume(buffer);
    if (!finished) throw new AgentError('INVALID_PROVIDER_RESPONSE');
    const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, value], i) => readCall(value, i));
    if (!content.trim() && !toolCalls.length) throw new AgentError('INVALID_PROVIDER_RESPONSE');
    return { content, toolCalls, usage, reasoningContent: reasoningContent || undefined };
  } finally {
    signal?.removeEventListener('abort',abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function createHiveProvider(options: HiveOptions): Provider {
  const model = options.model ?? DEFAULT_HIVE_MODEL;
  const reasoningEffort = options.reasoningEffort ?? 'low';
  if (!options.apiKey?.trim() || (model === 'zai-org/glm-5.3-flash' && reasoningEffort === 'none')) throw new AgentError('CONFIGURATION');
  let endpoint: URL;
  try {
    const base = new URL(options.baseUrl ?? 'https://api-cdn.thehive.ai/api/v3');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error();
    endpoint = new URL(`${base.href.replace(/\/$/, '')}/chat/completions`);
  } catch { throw new AgentError('CONFIGURATION'); }
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = Math.min(60_000, Math.max(100, options.timeoutMs ?? 25_000));
  const maxOutputTokens = Math.min(4096, Math.max(128, options.maxOutputTokens ?? 2048));
  return {
    async complete(request) {
      if (request.signal?.aborted) throw new AgentError('ABORTED');
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const abort = () => controller.abort();
      request.signal?.addEventListener('abort', abort, { once: true });
      try {
        await reserveHiveSlot(controller.signal, Math.min(5, Math.max(1, options.maxRequestsPerSecond ?? 2)), Math.min(10_000, Math.max(0, options.maxQueueWaitMs ?? 5000)));
        const response = await fetcher(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Authorization': `Bearer ${options.apiKey}`, 'Content-Type': 'application/json', 'Accept': options.stream === false ? 'application/json' : 'text/event-stream' },
          body: JSON.stringify({
            model, messages: request.messages, stream: options.stream !== false,
            reasoning_effort: reasoningEffort, max_completion_tokens: maxOutputTokens,
            ...(request.tools.length ? { tools: request.tools, tool_choice: request.requiredTool?{type:'function',function:{name:request.requiredTool}}:'auto' } : {}),
          }),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          const retry = response.headers.get('retry-after');
          const seconds = retry && /^\d+$/.test(retry) ? Math.min(3600, Number(retry)) : retry ? Math.min(3600, Math.max(1, Math.ceil((Date.parse(retry) - Date.now()) / 1000))) : undefined;
          throw new AgentError(response.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE', seconds !== undefined && Number.isFinite(seconds) ? seconds : undefined);
        }
        if (response.headers.get('content-type')?.includes('text/event-stream')) {
          if (!response.body) throw new AgentError('INVALID_PROVIDER_RESPONSE');
          return await readHiveStream(response.body,request.onDelta,controller.signal);
        }
        const raw = await response.text();
        if (raw.length > MAX_RESPONSE_BYTES) throw new AgentError('INVALID_PROVIDER_RESPONSE');
        let data: unknown;
        try { data = JSON.parse(raw); } catch { throw new AgentError('INVALID_PROVIDER_RESPONSE'); }
        const completion=parseCompletion(data);
        // A non-stream provider returns one completed fragment; never fake token timing.
        if(completion.content)request.onDelta?.(completion.content);
        return completion;
      } catch (error) {
        if (request.signal?.aborted) throw new AgentError('ABORTED');
        if (timedOut) throw new AgentError('PROVIDER_TIMEOUT');
        if (error instanceof AgentError) throw error;
        throw new AgentError('PROVIDER_UNAVAILABLE');
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abort);
      }
    },
  };
}
