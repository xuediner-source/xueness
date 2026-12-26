import { get } from '../../xuenessApi';

type Schedule = { setTimeout(callback: () => void, delay: number): unknown; clearTimeout(handle: unknown): void };
export type ElicitationSubscription = (() => void) & { refresh: () => void };

const PACE_MS = 1200, IDLE_PACE_MS = 6000;
/** The MCP plugin owns this read-only subscription. It asks in short requests: one that waits on the server would keep one
 * of the six connections a browser opens to the service. A connector can only ask during a run, so without one it asks rarely. */
export function subscribeElicitation({ sessionId, accept, active = () => true,
  request = (path: string, signal: AbortSignal) => get<unknown>(path, signal),
  visible = () => document.visibilityState !== 'hidden',
  subscribeVisibility = (listener: () => void) => {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
  schedule = { setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) },
}: {
  sessionId: string;
  accept: (body: unknown) => void;
  /** Whether a run is going on in this session. */
  active?: () => boolean;
  request?: (path: string, signal: AbortSignal) => Promise<unknown>;
  visible?: () => boolean;
  subscribeVisibility?: (listener: () => void) => () => void;
  schedule?: Schedule;
}): ElicitationSubscription {
  let stopped = false;
  let timer: unknown;
  let controller: AbortController | null = null;
  let failures = 0;
  const clearTimer = () => {
    if (timer !== undefined) schedule.clearTimeout(timer);
    timer = undefined;
  };
  const poll = async () => {
    if (stopped || controller || !visible()) return;
    const current = new AbortController();
    controller = current;
    let deadline: unknown;
    let onAbort: () => void = () => undefined;
    try {
      const body = await new Promise<unknown>((resolve, reject) => {
        onAbort = () => reject(new Error('Elicitation read aborted'));
        current.signal.addEventListener('abort', onAbort, { once: true });
        deadline = schedule.setTimeout(() => current.abort(), 30000);
        Promise.resolve(request(`/api/sessions/${encodeURIComponent(sessionId)}/elicitation?wait=0`, current.signal))
          .then(resolve, reject);
      });
      if (!stopped && controller === current && !current.signal.aborted) {
        failures = 0;
        accept(body);
      }
    } catch {
      // Keep an unanswered form and its draft through a transient outage.
      // Only a confirmed response may remove or replace the pending request.
      if (!stopped && controller === current) failures += 1;
    } finally {
      schedule.clearTimeout(deadline);
      current.signal.removeEventListener('abort', onAbort);
      if (controller === current) {
        controller = null;
        if (!stopped && visible()) {
          clearTimer();
          timer = schedule.setTimeout(() => { timer = undefined; void poll(); },
            Math.max(active() ? 0 : IDLE_PACE_MS, Math.min(10000, PACE_MS * 2 ** Math.min(failures, 4))));
        }
      }
    }
  };
  const onVisibility = () => {
    clearTimer();
    if (!visible()) {
      const previous = controller;
      controller = null;
      previous?.abort();
    } else void poll();
  };
  const unsubscribe = subscribeVisibility(onVisibility);
  void poll();
  const refresh = () => {
    if (stopped) return;
    clearTimer();
    const previous = controller;
    controller = null;
    previous?.abort();
    if (visible()) void poll();
  };
  const stop = () => {
    stopped = true;
    clearTimer();
    unsubscribe();
    controller?.abort();
    controller = null;
  };
  return Object.assign(stop, { refresh });
}
