import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import type { ChatResponse, Command, CommandDraft, CommandResult, SessionResponse, Snapshot } from '@reeknee/contracts';
import { readValue, writeValue } from './storage';
import { createSessionFence, readSessionCache, type SessionCache } from './sessionScope';

type Session = Pick<SessionResponse, 'token' | 'expiresAt'> & { cacheId: string };
export type Queued = { id: string; status: 'pending' | 'conflict' | 'failed'; error?: string; retryable?: boolean; createdAt: string } & ({ kind: 'command'; command: Command } | { kind: 'chat'; content: string });
const configured = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '');
export const apiBase = configured ?? (Platform.OS === 'web' && typeof location !== 'undefined' ? (location.port === '8081' ? `${location.protocol}//${location.hostname}:3100` : location.origin) : 'http://localhost:3100');
class RequestError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }
async function request<T>(path: string, token?: string, body?: unknown, method?: string): Promise<T> {
  const abort = new AbortController(); const timeout = setTimeout(() => abort.abort(), path === '/v1/chat' ? 90000 : 18000);
  try {
    const response = await fetch(`${apiBase}${path}`, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: abort.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new RequestError(response.status, data?.error?.message ?? `Request failed (${response.status}).`, data?.error?.code);
    return data as T;
  } finally { clearTimeout(timeout); }
}
type Store = { provider: 'demo'|'hive'|null; snapshot: Snapshot | null; queue: Queued[]; loading: boolean; syncing: boolean; online: boolean; error: string | null; toast: string | null; start: (code?: string) => Promise<void>; refresh: () => Promise<void>; run: (command: CommandDraft) => Promise<void>; chat: (text: string) => Promise<void>; discard: (id: string) => Promise<void>; retry: () => Promise<void>; retryItem: (id:string) => Promise<void>; dismiss: () => void; reset: () => Promise<void>; exportData: () => Promise<Snapshot>; deleteAccount: () => Promise<void> };
const Context = createContext<Store | null>(null);
export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [provider,setProvider]=useState<'demo'|'hive'|null>(null); const [snapshot, setSnapshot] = useState<Snapshot | null>(null); const [queue, setQueue] = useState<Queued[]>([]);
  const [loading, setLoading] = useState(true); const [syncing, setSyncing] = useState(false); const [online, setOnline] = useState(true);
  const [error, setError] = useState<string | null>(null); const [toast, setToast] = useState<string | null>(null);
  const session = useRef<Session | null>(null); const queued = useRef<Queued[]>([]); const busy = useRef<number | null>(null); const revision = useRef(-1);
  const fence = useRef(createSessionFence()).current;
  const transitioning = useRef(false);
  const saveQueue = useCallback(async (next: Queued[], scope = fence.capture()) => {
    const owner = session.current;
    if (!fence.current(scope) || !owner) return false;
    // Publish immediately, then serialize every cache write across session boundaries.
    queued.current = next; setQueue(next);
    try { return await fence.enqueue(scope, () => writeValue('queue', { sessionId: owner.cacheId, value: next } satisfies SessionCache<Queued[]>)); }
    catch { if (fence.current(scope)) setError('This device could not save your change. Keep the app open and free some storage before retrying.'); throw new Error('Local storage failed'); }
  }, [fence]);
  const accept = useCallback(async (next: Snapshot, scope: number) => {
    const owner = session.current;
    if (!fence.current(scope) || !owner || next.revision < revision.current) return false;
    revision.current = next.revision; setSnapshot(next);
    return fence.enqueue(scope, () => writeValue('snapshot', { sessionId: owner.cacheId, value: next } satisfies SessionCache<Snapshot>));
  }, [fence]);
  const clearLocal = useCallback(async (scope: number) => {
    if (!fence.current(scope)) return;
    session.current = null; queued.current = []; revision.current = -1;
    setSnapshot(null); setQueue([]); setError(null); setToast(null);
    await fence.enqueue(scope, async () => { await Promise.all(['session', 'snapshot', 'queue'].map(key => writeValue(key, null))); });
  }, [fence]);
  const refresh = useCallback(async () => {
    const owner = session.current, scope = fence.capture();
    if (!owner || transitioning.current) return;
    try {
      const next = await request<Snapshot>('/v1/snapshot', owner.token);
      if (!fence.current(scope)) return;
      await accept(next, scope);
      if (fence.current(scope)) { setOnline(true); setError(null); }
    } catch (e) { if (fence.current(scope)) { setOnline(false); if (e instanceof RequestError) setError(e.message); } }
  }, [accept, fence]);
  const flush = useCallback(async () => {
    const owner = session.current, scope = fence.capture();
    if (busy.current !== null || !owner || transitioning.current) return; busy.current = scope; setSyncing(true);
    try {
      for (const item of [...queued.current]) {
        if (!fence.current(scope) || transitioning.current) break;
        if (item.status !== 'pending') continue;
        try {
          const result = item.kind === 'command'
            ? await request<CommandResult>('/v1/commands', owner.token, item.command)
            : await request<ChatResponse>('/v1/chat', owner.token, { messageId: item.id, content: item.content });
          if (!fence.current(scope)) break;
          if ('provider' in result) setProvider(result.provider);
          await accept(result.snapshot, scope);
          if (!fence.current(scope)) break;
          await saveQueue(queued.current.filter(q => q.id !== item.id), scope);
          if (fence.current(scope)) { setOnline(true); setError(null); }
        } catch (e) {
          if (!fence.current(scope)) break;
          if (item.kind === 'chat') {
            const retryable = !(e instanceof RequestError) || e.status >= 500 || [408,429].includes(e.status) || e.code === 'TURN_BUSY';
            const message = e instanceof RequestError ? e.message : 'The connection ended before a response arrived. Reconnect and retry this message when you’re ready.';
            await saveQueue(queued.current.map(q => q.id === item.id ? { ...q, status:'failed', retryable, error:message } : q), scope);
            if (!fence.current(scope)) break;
            setOnline(e instanceof RequestError); setError(message);
            // A chat retry can incur provider costs. Never repeat it on a timer: the user explicitly retries the same message ID.
            continue;
          }
          if (e instanceof RequestError && e.status >= 400 && e.status < 500 && ![408,429].includes(e.status)) {
            await saveQueue(queued.current.map(q => q.id === item.id ? { ...q, status: e.status === 409 ? 'conflict' : 'failed', error: e.message } : q), scope);
            if (!fence.current(scope)) break;
            setError(e.status === 409 ? 'Something changed since this edit. Review the latest version before trying again.' : e.message);
            if (e.status === 409) await refresh();
          } else { setOnline(false); setToast('Saved on this device. We’ll retry when you reconnect.'); break; }
        }
      }
    } finally { if (busy.current === scope) busy.current = null; if (fence.current(scope)) setSyncing(false); }
  }, [accept, saveQueue, refresh, fence]);
  useEffect(() => { let mounted = true; const scope = fence.capture(); void request<{provider:'demo'|'hive'}>('/health').then(h=>{if(mounted)setProvider(h.provider);}).catch(()=>{}); (async () => {
    try {
      const [saved, cached, pending] = await Promise.all([readValue<Session>('session'), readValue<SessionCache<Snapshot>>('snapshot'), readValue<SessionCache<Queued[]>>('queue')]);
      if (!mounted || !fence.current(scope)) return;
      if (saved) {
        const scoped = typeof saved.cacheId === 'string' && saved.cacheId.length > 0;
        const owner = { ...saved, cacheId: scoped ? saved.cacheId : Crypto.randomUUID() };
        session.current = owner;
        const cachedSnapshot = scoped ? readSessionCache(cached, owner.cacheId) : null;
        if (cachedSnapshot) { revision.current = cachedSnapshot.revision; setSnapshot(cachedSnapshot); }
        queued.current = scoped ? readSessionCache(pending, owner.cacheId) ?? [] : []; setQueue(queued.current);
        if (!scoped) {
          // Migrate legacy previews without assuming the old cache belongs to this token.
          await fence.enqueue(scope, async () => { await writeValue('session', owner); await writeValue('snapshot', null); await writeValue('queue', null); });
        }
        if (!mounted || !fence.current(scope)) return;
        await refresh();
        if (mounted && fence.current(scope)) void flush();
      }
    } catch (e) { if (mounted && fence.current(scope)) setError(e instanceof Error ? e.message : 'Could not open local storage.'); }
    finally { if (mounted && fence.current(scope)) setLoading(false); }
  })(); return () => { mounted = false; fence.advance(); }; }, [refresh, flush, fence]);
  useEffect(() => { const sub = AppState.addEventListener('change', value => { if (value === 'active') { void refresh(); void flush(); } }); const interval = setInterval(() => { if (queued.current.some(q => q.status === 'pending')) void flush(); }, 15000); return () => { sub.remove(); clearInterval(interval); }; }, [flush, refresh]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 5000); return () => clearTimeout(timer); }, [toast]);
  const start = async (accessCode?: string) => {
    if (transitioning.current || busy.current !== null) return;
    const scope = fence.advance(); transitioning.current = true; setLoading(true); setError(null);
    try {
      const result = await request<SessionResponse>('/v1/demo-session', undefined, accessCode ? { accessCode } : {});
      if (!fence.current(scope)) return;
      const owner: Session = { token: result.token, expiresAt: result.expiresAt, cacheId: Crypto.randomUUID() };
      // Clear the previous cache before persisting a different session token.
      await clearLocal(scope);
      if (!fence.current(scope)) return;
      session.current = owner;
      await fence.enqueue(scope, () => writeValue('session', owner));
      if (!fence.current(scope)) return;
      await saveQueue([], scope); await accept(result.snapshot, scope);
      if (fence.current(scope)) setOnline(true);
    } catch (e) { if (fence.current(scope)) setError(e instanceof Error ? e.message : 'Unable to start preview.'); }
    finally { if (fence.current(scope)) { transitioning.current = false; setLoading(false); } }
  };
  const requireSession = () => { if (!session.current || transitioning.current) throw new Error('Open a preview and wait for the session change to finish.'); return fence.capture(); };
  const run = async (draft: CommandDraft) => {
    const scope = requireSession(), operationId = Crypto.randomUUID();
    await saveQueue([...queued.current, { id: operationId, kind: 'command', command: { ...draft, operationId } as Command, status: 'pending', createdAt: new Date().toISOString() }], scope);
    if (fence.current(scope)) await flush();
  };
  const chat = async (content: string) => {
    const scope = requireSession(), id = Crypto.randomUUID();
    await saveQueue([...queued.current, { id, kind: 'chat', content, status: 'pending', createdAt: new Date().toISOString() }], scope);
    if (fence.current(scope)) await flush();
  };
  const reset = async () => {
    if (busy.current !== null || transitioning.current) throw new Error('Wait for the current sync or session change to finish.');
    const owner = session.current, scope = fence.advance(); transitioning.current = true;
    try {
      if (owner) { try { await request('/v1/logout', owner.token, {}); } catch(e) { if (!(e instanceof RequestError && e.status === 401)) throw e; } }
      if (fence.current(scope)) await clearLocal(scope);
    } catch (e) { if (fence.current(scope)) throw e;
    } finally { if (fence.current(scope)) transitioning.current = false; }
  };
  const exportData = async () => {
    const scope = requireSession(), owner = session.current!;
    try {
      const result = await request<Snapshot>('/v1/export', owner.token);
      if (!fence.current(scope)) throw new Error('The session changed before the export finished. Please export from the current session.');
      return result;
    } catch (e) {
      if (!fence.current(scope)) throw new Error('The session changed before the export finished. Please export from the current session.');
      throw e;
    }
  };
  const deleteAccount = async () => {
    if (busy.current !== null || transitioning.current) throw new Error('Wait for the current sync or session change to finish.');
    const owner = session.current; if (!owner) return;
    const scope = fence.advance(); transitioning.current = true;
    try { await request('/v1/account', owner.token, { confirm: 'DELETE' }, 'DELETE'); if (fence.current(scope)) await clearLocal(scope); }
    catch (e) { if (fence.current(scope)) throw e; }
    finally { if (fence.current(scope)) transitioning.current = false; }
  };
  const retryItem = async(id:string) => { const scope = requireSession(); await saveQueue(queued.current.map(q=>q.id===id&&q.retryable?{...q,status:'pending',error:undefined}:q), scope); if (fence.current(scope)) await flush(); };
  const discard = async(id:string) => { const scope = requireSession(); await saveQueue(queued.current.filter(q => q.id !== id), scope); };
  return <Context.Provider value={{ provider, snapshot, queue, loading, syncing, online, error, toast, start, refresh, run, chat, discard, retry: flush, retryItem, dismiss: () => { setError(null); setToast(null); }, reset, exportData, deleteAccount }}>{children}</Context.Provider>;
}
export function useStore() { const store = useContext(Context); if (!store) throw new Error('StoreProvider missing'); return store; }
