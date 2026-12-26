/**
 * A run lasts minutes, and a browser opens at most six connections to one address. When every run kept the connection that
 * started it, a handful of them left none for anything else: conversations did not open and views stayed empty.
 * The service now says that a run is under way, and one request of the page waits for all of its runs.
 */
import type { SessionPollSchedule } from './SessionPolling';
import { browserVisibility, subscribeBrowserVisibility } from './SessionPolling';
import { requestGet, requestPost } from './sessionHttp';
import { couldHaveBeenAccepted } from './submissionTransport';

const PATH = '/api/sessions/commands/settled', WAIT_MS = 15_000, HIDDEN_PAUSE_MS = 3_000, RETRY_MS = [500, 1000, 2000, 5000];
type Waiter = { resolve(ack: unknown): void; reject(error: unknown): void };
type Options = {
  get?: (path: string, signal?: AbortSignal) => Promise<unknown>;
  isVisible?: () => boolean;
  subscribeVisibility?: (listener: () => void) => () => void;
  schedule?: SessionPollSchedule;
};
export type RunSettlement = { wait(sessionId: string, commandId: string, signal?: AbortSignal): Promise<unknown>; /** Runs waited for now. */ size(): number };

const settledRows = (value: unknown): { sessionId: string; commandId: string; result: unknown }[] => {
  const rows = (value as { settled?: unknown } | null)?.settled;
  return Array.isArray(rows) ? rows.filter(row => typeof row?.sessionId === 'string' && typeof row?.commandId === 'string') : [];
};

export function createRunSettlement({ get = requestGet, isVisible = browserVisibility, subscribeVisibility = subscribeBrowserVisibility,
  schedule = { setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay), clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) } }: Options = {}): RunSettlement {
  const waiting = new Map<string, Set<Waiter>>();
  let flight: AbortController | null = null, running = false, wakePause: (() => void) | null = null, release: (() => void) | null = null;
  const pause = (ms: number) => new Promise<void>(resolve => {
    const timer = schedule.setTimeout(done, ms);
    function done() { schedule.clearTimeout(timer); wakePause = null; resolve(); }
    wakePause = done;
  });
  /** The list or the window changed: the request on its way names the wrong commands or waits too long. */
  const again = () => { wakePause?.(); flight?.abort(); };
  const loop = async () => {
    running = true;
    release = subscribeVisibility(again);
    let failures = 0;
    try {
      while (waiting.size) {
        const names = [...waiting.keys()].slice(0, 32), wait = isVisible() ? WAIT_MS : 0, current = flight = new AbortController();
        try {
          const query = new URLSearchParams({ wait: String(wait) });
          for (const name of names) query.append('command', name);
          const rows = settledRows(await get(`${PATH}?${query}`, current.signal));
          failures = 0;
          for (const { sessionId, commandId, result } of rows) {
            const name = `${sessionId}.${commandId}`, waiters = waiting.get(name);
            waiting.delete(name);
            // An answer nobody has kept is an unconfirmed command; its owner asks again and then says so.
            for (const waiter of waiters ?? []) if (result === 'unknown') waiter.reject(new TypeError('the outcome of this command is not known')); else waiter.resolve(result);
          }
          if (!rows.length && !wait) await pause(HIDDEN_PAUSE_MS);
        } catch (error) {
          if (current.signal.aborted) continue;
          // The service was away or restarted: it knows afterwards how each run ended. A refusal will not change.
          if (!couldHaveBeenAccepted(error)) { for (const waiters of waiting.values()) for (const waiter of waiters) waiter.reject(error); waiting.clear(); break; }
          await pause(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
        } finally { if (flight === current) flight = null; }
      }
    } finally { running = false; release?.(); release = null; }
  };
  return {
    size: () => waiting.size,
    wait: (sessionId, commandId, signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const name = `${sessionId}.${commandId}`, waiter: Waiter = { resolve: ack => { off(); resolve(ack); }, reject: error => { off(); reject(error); } };
      const leave = () => { const set = waiting.get(name); set?.delete(waiter); if (set && !set.size) waiting.delete(name); off(); reject(signal!.reason); if (!waiting.size) again(); };
      const off = () => signal?.removeEventListener('abort', leave);
      signal?.addEventListener('abort', leave, { once: true });
      const known = waiting.get(name);
      if (known) known.add(waiter); else waiting.set(name, new Set([waiter]));
      if (running) { if (!known) again(); } else void loop();
    }),
  };
}

let shared: RunSettlement | null = null;
/** Sends a session command. A run that is under way gives its connection back and is waited for with the others. */
export async function postSessionCommand(path: string, body: unknown, signal?: AbortSignal, beforeSend?: () => boolean, settlement: () => RunSettlement = () => shared ??= createRunSettlement(), post: typeof requestPost = requestPost): Promise<unknown> {
  const { type, commandId } = (body ?? {}) as { type?: unknown; commandId?: unknown }, sessionId = /^\/api\/sessions\/([0-9a-f]{32})\/commands$/u.exec(path)?.[1];
  if (type !== 'run' || !sessionId || typeof commandId !== 'string') return post(path, body, signal, beforeSend);
  const answer = await post<{ status?: unknown; commandId?: unknown } | null>(`${path}?detach=1`, body, signal, beforeSend);
  return answer?.status === 'running' && answer.commandId === commandId ? settlement().wait(sessionId, commandId, signal) : answer;
}
