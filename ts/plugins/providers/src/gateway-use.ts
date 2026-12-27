/**
 * What goes through a gateway (Magpie, Colab) right now. Conversations, sub-agents, swarm members and the small requests in
 * between all get their provider in one place, so counting there sees every one of them, whoever asked.
 */
import type { ChatProvider } from "@xueness/providers";

export interface GatewayState {
  id: string; state: string; version: string | null; error: string | null; startedAt: number | null;
  /** `system`: the person's own program, not started here. */
  source: string | null;
  /** Requests under way, and their models. */
  active: number; models: string[];
  /** Since this service started. */
  requests: number; lastAt: number | null;
}
type Calls = { active: Map<symbol, string>; requests: number; lastAt: number | null };
type Row = Record<string, unknown>;
const text = (value: unknown, max = 200): string | null => typeof value === "string" && value.trim() ? value.replace(/\p{C}/gu, " ").trim().slice(0, max) : null;

export class GatewayUse {
  readonly #calls = new Map<string, Calls>();
  readonly #watched = new WeakSet<object>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  /** The same provider, whose requests are counted from now on. */
  watch<T extends ChatProvider>(id: string, provider: T): T {
    if (this.#watched.has(provider)) return provider;
    this.#watched.add(provider);
    const calls = this.#of(id), methods = provider as unknown as Record<"complete" | "stream", (...args: unknown[]) => Promise<unknown>>;
    for (const name of ["complete", "stream"] as const) {
      const ask = methods[name].bind(provider);
      methods[name] = async (...args) => {
        const key = Symbol(name);
        calls.active.set(key, provider.model); calls.requests += 1; calls.lastAt = this.#now();
        try { return await ask(...args); } finally { calls.active.delete(key); calls.lastAt = this.#now(); }
      };
    }
    return provider;
  }

  #of(id: string): Calls {
    let calls = this.#calls.get(id);
    if (!calls) this.#calls.set(id, calls = { active: new Map(), requests: 0, lastAt: null });
    return calls;
  }

  of(id: string): Pick<GatewayState, "active" | "models" | "requests" | "lastAt"> {
    const calls = this.#calls.get(id);
    return { active: calls?.active.size ?? 0, models: [...new Set(calls?.active.values() ?? [])].slice(0, 8), requests: calls?.requests ?? 0, lastAt: calls?.lastAt ?? null };
  }
}

/** Asks each gateway how it is at most every few seconds; one that does not answer in time keeps its last word. */
export function gatewayStates(use: GatewayUse, probes: Readonly<Record<string, () => Promise<Row | null>>>, { every = 3000, wait = 1500, now = Date.now }: { every?: number; wait?: number; now?: () => number } = {}): () => Promise<GatewayState[]> {
  const known = new Map<string, { at: number; row: Row | null; asking: Promise<void> | null }>();
  return async () => (await Promise.all(Object.entries(probes).map(async ([id, probe]): Promise<GatewayState[]> => {
    const entry = known.get(id) ?? { at: 0, row: null, asking: null };
    known.set(id, entry);
    if (now() - entry.at >= every) entry.asking ??= probe().then((row) => { entry.row = row; }, () => { entry.row = null; }).finally(() => { entry.at = now(); entry.asking = null; });
    if (entry.asking) { let timer: ReturnType<typeof setTimeout> | undefined; await Promise.race([entry.asking, new Promise<void>((done) => { timer = setTimeout(done, wait); })]); clearTimeout(timer); }
    const { row } = entry;
    if (!row) return [];
    const started = Date.parse(String(row.startedAt ?? ""));
    return [{ id, state: text(row.state, 20) ?? "stopped", version: text(row.version, 40), error: text(row.error, 300), source: text(row.source, 20), startedAt: Number.isFinite(started) ? started : null, ...use.of(id) }];
  }))).flat();
}
