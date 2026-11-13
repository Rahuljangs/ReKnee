export interface SessionCache<T> { sessionId: string; value: T }

/** Cache ownership survives reloads; legacy/unscoped values are deliberately not accepted. */
export function readSessionCache<T>(cached: SessionCache<T> | null, sessionId: string): T | null {
  return cached && cached.sessionId === sessionId ? cached.value : null;
}

/**
 * Invalidates asynchronous work at a session boundary. All disk writes share one
 * queue: an already-started old write finishes before a new session's clear/save,
 * while an old write that has not started is skipped entirely.
 */
export function createSessionFence() {
  let generation = 0;
  let writes: Promise<unknown> = Promise.resolve();
  return {
    capture: () => generation,
    advance: () => ++generation,
    current: (scope: number) => scope === generation,
    enqueue(scope: number, work: () => Promise<void>): Promise<boolean> {
      const task = writes.catch(() => undefined).then(async () => {
        if (scope !== generation) return false;
        await work();
        return scope === generation;
      });
      writes = task;
      return task;
    },
    /** A captured account's cleanup must finish even if Firebase revokes its session mid-request. */
    cleanup(work: () => Promise<void>): Promise<void> {
      const task = writes.catch(() => undefined).then(work);
      writes = task;
      return task;
    },
  };
}
