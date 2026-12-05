/**
 * Reactive plugin switch bus with optional polling fallback.
 *
 * Hosts emit on persisted switch mutations (`POST /api/plugins/:id`), optional
 * package updates, or runtime changes so listeners react immediately instead of
 * waiting for a polling interval. An optional polling helper covers external
 * out-of-process writes to `plugin-state.json` and is torn down by `dispose()`.
 */
import type { Scope } from "./scope.ts";

export type PluginSwitchReason = "toggle" | "optional" | "poll" | "runtime";

export interface PluginSwitchEvent {
  /** Changed plugin id when known; omitted or null for bulk, profile, or polled updates. */
  readonly pluginId?: string | null;
  /** True when triggered over a remote transport (e.g. phone door) so listeners may defer door teardown. */
  readonly remote?: boolean;
  /** What initiated this notification. */
  readonly reason: PluginSwitchReason;
}

export type PluginSwitchListener = (event: PluginSwitchEvent) => void | Promise<void>;

export interface PluginSwitchBusOptions {
  /** Receives listener failures (sync throws or rejected promises); one failure never blocks other listeners. */
  readonly onError?: (error: unknown, event: PluginSwitchEvent) => void;
}

export interface PluginSwitchPollOptions {
  /** Poll interval in milliseconds (default 1000). */
  readonly intervalMs?: number;
  /** Optional fingerprint probe; when set, emits only when the returned value changes (or throws). */
  readonly probe?: () => unknown;
  /** Call `unref()` on the timer so polling never keeps the process alive (default true). */
  readonly unref?: boolean;
}

const PROBE_ERROR = Symbol("plugin-switch-probe-error");

export class PluginSwitchBus {
  readonly #entries = new Set<{ listener: PluginSwitchListener }>();
  readonly #polls = new Set<() => void>();
  readonly #onError: (error: unknown, event: PluginSwitchEvent) => void;
  #disposed = false;

  constructor(options: PluginSwitchBusOptions = {}) {
    this.#onError = options.onError ?? (() => {});
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** Subscribe to switch notifications; returns an idempotent unsubscribe handle. */
  subscribe(listener: PluginSwitchListener, scope?: Scope): () => void {
    if (this.#disposed) return () => {};
    const entry = { listener };
    let removed = false;
    const off = (): void => {
      if (removed) return;
      removed = true;
      this.#entries.delete(entry);
    };
    const release = scope ? scope.add(off) : null;
    this.#entries.add(entry);
    return release ? () => void release() : off;
  }

  /** Notify all current subscribers in parallel, isolating per-listener errors. */
  async emit(event?: Partial<PluginSwitchEvent>): Promise<void> {
    if (this.#disposed || this.#entries.size === 0) return;
    const payload: PluginSwitchEvent = {
      reason: event?.reason ?? "runtime",
      ...(event?.pluginId !== undefined ? { pluginId: event.pluginId } : {}),
      ...(event?.remote !== undefined ? { remote: event.remote } : {}),
    };
    await Promise.all([...this.#entries].map(async (entry) => {
      try {
        await entry.listener(payload);
      } catch (error) {
        this.#onError(error, payload);
      }
    }));
  }

  /**
   * Start a periodic fallback poller for out-of-process state changes.
   * Returns an idempotent stop function; also cleared automatically on `dispose()`.
   */
  startPolling(options: PluginSwitchPollOptions = {}): () => void {
    if (this.#disposed) return () => {};
    const intervalMs = options.intervalMs ?? 1000;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError("PluginSwitchBus poll intervalMs must be a positive finite number");
    }
    const probe = options.probe;
    let last: unknown;
    if (probe) {
      try { last = probe(); } catch { last = PROBE_ERROR; }
    }
    let stopped = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (stopped || this.#disposed || inFlight) return;
      if (probe) {
        let next: unknown;
        try { next = probe(); } catch { next = PROBE_ERROR; }
        if (Object.is(next, last)) return;
        last = next;
      }
      inFlight = true;
      void this.emit({ reason: "poll" }).finally(() => { inFlight = false; });
    }, intervalMs);
    if (options.unref !== false) timer.unref();
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      this.#polls.delete(stop);
    };
    this.#polls.add(stop);
    return stop;
  }

  /** Stop all pollers and drop all subscribers. Idempotent. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const stop of [...this.#polls]) stop();
    this.#polls.clear();
    this.#entries.clear();
  }
}

export function createPluginSwitchBus(options?: PluginSwitchBusOptions): PluginSwitchBus {
  return new PluginSwitchBus(options);
}
