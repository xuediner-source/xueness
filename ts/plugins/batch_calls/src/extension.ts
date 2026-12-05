import type { AgentContext, AgentEvent, AgentExtension, ModelRequest } from "@xueness/agent";
import { BATCH_CALLS_COMPACTION_REMINDER, BATCH_CALLS_POLICY } from "./policy.ts";

type Compaction = { key: string; aliases: string[] };
type PreparedReminder = { cycle: string; compactions: Set<string> };
type SessionState = { seen: Set<string>; pending: Map<string, Compaction>; prepared: PreparedReminder | null };
type RetainedCompactions = { seen: Set<string>; pending: Map<string, Compaction>; updatedAt: number };

const MAX_ACTIVE_STATES = 512;
const MAX_RETAINED_SESSIONS = 256;
const MAX_SEEN_PER_SESSION = 64;
const RETAINED_TTL_MS = 30 * 60 * 1000;

const states = new Map<string, SessionState>();
const retained = new Map<string, RetainedCompactions>();

function pruneRetained(now: number): void {
  for (const [key, entry] of retained) {
    if (now - entry.updatedAt >= RETAINED_TTL_MS) retained.delete(key);
    else break;
  }
  while (retained.size > MAX_RETAINED_SESSIONS) {
    const oldest = retained.keys().next().value;
    if (oldest === undefined) break;
    retained.delete(oldest);
  }
}

function sessionId(context: AgentContext): string | null {
  const id = context.session.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function stateFor(context: AgentContext): SessionState | null {
  const id = sessionId(context);
  if (!id) return null;
  let state = states.get(id);
  if (state) {
    states.delete(id);
    states.set(id, state);
    return state;
  }
  const now = Date.now();
  pruneRetained(now);
  const prior = retained.get(id);
  if (prior) {
    retained.delete(id);
    state = { seen: prior.seen, pending: prior.pending, prepared: null };
  } else {
    state = { seen: new Set(), pending: new Map(), prepared: null };
  }
  states.set(id, state);
  while (states.size > MAX_ACTIVE_STATES) {
    const oldest = states.keys().next().value;
    if (oldest === undefined) break;
    states.delete(oldest);
  }
  return state;
}

function requestCycle(context: AgentContext): string {
  const turn = typeof context.session.active_turn_id === "string" ? context.session.active_turn_id : "";
  const steps = typeof context.session.steps === "number" && Number.isSafeInteger(context.session.steps) ? String(context.session.steps) : "unknown";
  return `${turn}:${steps}`;
}

function appendOnce(request: ModelRequest, instruction: string): ModelRequest {
  const current = request.hostInstructions ?? [];
  return current.includes(instruction) ? request : { ...request, hostInstructions: [...current, instruction] };
}

function eventCompaction(event: AgentEvent): Compaction | null {
  if (event.type !== "context/compaction_completed" || event.error !== undefined || event.success === false) return null;
  const ids = compactionAliases(event);
  if (!ids.length) return null;
  return { key: ids[0]!, aliases: ids };
}

function compactionAliases(record: Record<string, unknown>): string[] {
  return ["operationId", "checkpointId"].flatMap((field) => {
    const value = record[field];
    return typeof value === "string" && value.trim() ? [`${field}:${value.trim()}`] : [];
  });
}

function persistedCompaction(records: unknown): Compaction | null {
  if (!Array.isArray(records)) return null;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const candidate: unknown = records[index];
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) continue;
    const record = candidate as Record<string, unknown>;
    if (record.advisory === true || (record.kind !== "zcode" && record.kind !== "semantic")) continue;
    const ids = compactionAliases(record);
    if (ids.length) return { key: ids[0]!, aliases: ids };
  }
  return null;
}

function enqueueCompaction(state: SessionState, compaction: Compaction): void {
  const alreadySeen = compaction.aliases.some((alias) => state.seen.has(alias));
  for (const alias of compaction.aliases) {
    state.seen.add(alias);
    while (state.seen.size > MAX_SEEN_PER_SESSION) {
      const oldest = state.seen.values().next().value;
      if (oldest === undefined) break;
      state.seen.delete(oldest);
    }
  }
  if (!alreadySeen) state.pending.set(compaction.key, compaction);
}

function prepareReminder(state: SessionState, cycle: string): void {
  if (!state.pending.size) return;
  if (!state.prepared || state.prepared.cycle !== cycle) state.prepared = { cycle, compactions: new Set() };
  for (const key of state.pending.keys()) state.prepared.compactions.add(key);
}

export const batchCallsExtension: AgentExtension = {
  id: "batch_calls",
  capabilities: ["batch_calls.policy", "batch_calls.compaction"],
  prepareRequest(context, request) {
    if (!context.enabled("batch_calls")) return request;
    const cycle = requestCycle(context);
    let prepared = appendOnce(request, BATCH_CALLS_POLICY);
    const state = stateFor(context);
    if (state) {
      const persisted = persistedCompaction(context.session.compactions);
      if (persisted) enqueueCompaction(state, persisted);
      prepareReminder(state, cycle);
      if (state.prepared?.cycle === cycle && state.prepared.compactions.size) {
        prepared = appendOnce(prepared, BATCH_CALLS_COMPACTION_REMINDER);
      }
    }
    return prepared;
  },
  recordEvent(context, event) {
    if (!context.enabled("batch_calls")) return;
    const compaction = eventCompaction(event);
    if (!compaction) return;
    const state = stateFor(context);
    if (!state) return;
    enqueueCompaction(state, compaction);
  },
  modelRequestStarted(context) {
    if (!context.enabled("batch_calls")) return;
    const state = stateFor(context);
    if (!state?.prepared || state.prepared.cycle !== requestCycle(context)) return;
    for (const key of state.prepared.compactions) state.pending.delete(key);
    state.prepared = null;
  },
  close(context) {
    const id = sessionId(context);
    if (!id) return;
    const state = states.get(id);
    states.delete(id);
    if (!state || !context.enabled("batch_calls")) return;
    // Preserve compaction seen/pending state only in a bounded TTL cache for sessions that actually compacted.
    if (state.seen.size > 0 || state.pending.size > 0) {
      const now = Date.now();
      retained.delete(id);
      retained.set(id, { seen: state.seen, pending: state.pending, updatedAt: now });
      pruneRetained(now);
    }
  },
};
