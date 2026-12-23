import { useEffect, useRef, useState } from 'react';

type Operation = { op: 'set' | 'delete' | 'append'; path: (string | number)[]; value?: unknown };
type Projection = { revision: number; snapshot: unknown };

function cloneContainer<T extends object>(value: T, cloned: WeakSet<object>): T {
  if (cloned.has(value)) return value;
  const copy = (Array.isArray(value) ? value.slice() : { ...value }) as T;
  cloned.add(copy);
  return copy;
}

/** A patch is only applied to its matching snapshot; every reconnect rebases.
 * Copy-on-write path cloning preserves object identity for untouched subtrees
 * and clones each touched container at most once per batch. */
export function applyConversationPatch(
  previous: Projection,
  patch: { baseRevision: number; revision: number; operations: Operation[] },
  cloned: WeakSet<object> = new WeakSet(),
): Projection {
  if (patch.baseRevision !== previous.revision || !Number.isSafeInteger(patch.revision) || patch.revision < previous.revision
    || !Array.isArray(patch.operations) || patch.operations.length > 100000) throw new Error('Conversation revision mismatch');
  let snapshot: unknown = previous.snapshot;
  for (const operation of patch.operations) {
    if (!operation || !Array.isArray(operation.path) || operation.path.length > 32
      || operation.path.some(key => typeof key !== 'string' && typeof key !== 'number' || ['__proto__', 'constructor', 'prototype'].includes(String(key)))) {
      throw new Error('Invalid conversation patch');
    }
    if (operation.path.length === 0) {
      if (operation.op !== 'set') throw new Error('Invalid root patch');
      snapshot = structuredClone(operation.value);
      if (snapshot && typeof snapshot === 'object') cloned.add(snapshot);
      continue;
    }
    if (!snapshot || typeof snapshot !== 'object') throw new Error('Invalid patch parent');
    snapshot = cloneContainer(snapshot as Record<string | number, unknown>, cloned);
    let parent = snapshot as Record<string | number, unknown>;
    for (let index = 0; index < operation.path.length - 1; index++) {
      const seg = operation.path[index]!;
      if (!parent || typeof parent !== 'object' || !(seg in parent)) throw new Error('Invalid patch path');
      const child = parent[seg];
      if (!child || typeof child !== 'object') throw new Error('Invalid patch parent');
      const nextChild = cloneContainer(child as Record<string | number, unknown>, cloned);
      parent[seg] = nextChild;
      parent = nextChild;
    }
    const key = operation.path.at(-1)!;
    if (!parent || typeof parent !== 'object') throw new Error('Invalid patch parent');
    // A list closes the gap, as the service's own replay does: windows of the newest entries drop their oldest this way.
    if (operation.op === 'delete') { if (Array.isArray(parent)) parent.splice(Number(key), 1); else delete parent[key]; }
    else if (operation.op === 'set') parent[key] = structuredClone(operation.value);
    else if (operation.op === 'append') {
      const target = parent[key];
      if (typeof target === 'string' && typeof operation.value === 'string') parent[key] = target + operation.value;
      else if (Array.isArray(target) && Array.isArray(operation.value)) {
        const nextArr = cloneContainer(target, cloned);
        nextArr.push(...structuredClone(operation.value));
        parent[key] = nextArr;
      } else throw new Error('Invalid patch append');
    } else throw new Error('Invalid patch operation');
  }
  return { revision: patch.revision, snapshot };
}

type Source = {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
  onerror: ((this: EventSource, event: Event) => unknown) | null;
};
const SSE_RECONNECT_INITIAL_MS = 500;
const SSE_RECONNECT_MAX_MS = 10000;

export function startConversationUpdates(sessionId: string, accept: (snapshot: unknown) => void, connected: (value: boolean) => void,
  createSource: (url: string) => Source = url => new EventSource(url, { withCredentials: true })): () => void {
  const url = `/api/sessions/${encodeURIComponent(sessionId)}/updates`;
  let stopped = false;
  let projection: Projection | undefined;
  let source: Source | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = SSE_RECONNECT_INITIAL_MS;

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer !== null) return;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, SSE_RECONNECT_MAX_MS);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) open();
    }, delay);
  };

  const open = () => {
    if (stopped) return;
    const current = createSource(url);
    source = current;
    const receive = (type: 'snapshot' | 'patch') => (event: MessageEvent<string>) => {
      if (stopped || source !== current) return;
      try {
        const data = JSON.parse((event as MessageEvent<string>).data);
        if (type === 'snapshot') {
          if (!Number.isSafeInteger(data.revision) || data.revision < 0 || !data.snapshot) throw new Error('Invalid conversation snapshot');
          projection = data;
        } else {
          if (!projection) throw new Error('Snapshot required');
          projection = applyConversationPatch(projection, data);
        }
        backoffMs = SSE_RECONNECT_INITIAL_MS;
        accept(projection!.snapshot);
        connected(true);
      } catch {
        projection = undefined;
        connected(false);
        current.close();
        if (source === current) source = null;
        scheduleReconnect();
      }
    };
    current.addEventListener('conversation.snapshot', receive('snapshot'));
    current.addEventListener('conversation.patch', receive('patch'));
    current.onerror = () => { if (!stopped && source === current) { projection = undefined; connected(false); } };
  };

  open();
  return () => {
    stopped = true;
    if (reconnectTimer !== null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    source?.close();
    source = null;
  };
}

/** Disabling sessions/unmount closes the stream; polling is the recovery fallback. */
export function useConversationUpdates(sessionId: string | null, enabled: boolean, accept: (snapshot: unknown) => void): boolean {
  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  const [connection, setConnection] = useState<string | null>(null);
  useEffect(() => {
    setConnection(null);
    if (!sessionId || !enabled || typeof EventSource === 'undefined') return;
    return startConversationUpdates(sessionId, value => acceptRef.current(value),
      connected => setConnection(connected ? sessionId : null));
  }, [sessionId, enabled]);
  return enabled && connection === sessionId;
}
