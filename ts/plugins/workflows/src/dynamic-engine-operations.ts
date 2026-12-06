import { createHash } from "node:crypto";
import { pyEncodeUtf8, pyJsonDumps, PyValueError, validateSchema, type JsonSchema } from "@xueness/contracts";
import type {
  DynamicActor, DynamicAskResult, DynamicNode, DynamicScriptHost, DynamicTrajectoryFilter,
  DynamicWorkflowDriver, DynamicWorkflowRun,
} from "./dynamic-types.ts";
import { DynamicWorkflowStore } from "./dynamic-store.ts";
import { abortError, DynamicOperationScheduler } from "./dynamic-engine-scheduler.ts";

type HoldStatus = "awaiting_user" | "paused";
export class DynamicWorkflowHold extends Error {
  readonly status: HoldStatus;
  readonly nodeId: string;
  readonly question?: string;
  constructor(status: HoldStatus, nodeId: string, question?: string) {
    super(question ?? (status === "paused" ? "dynamic workflow actor is paused" : "dynamic workflow is awaiting user input"));
    this.name = "DynamicWorkflowHold";
    this.status = status;
    this.nodeId = nodeId;
    if (question !== undefined) this.question = question;
  }
}

const IMPORTED_NODE = "importedCache";
const EVENT_FLUSH_MS = 150;
const EVENT_FLUSH_BATCH = 32;
type PendingEvent = { type: "log"; message: string; at: string } | { type: "phase"; phase: string; at: string };
interface NodeMeta { phase?: string; label?: string; model?: string }
interface NodeTicket extends NodeMeta {
  nodeId: string; siteId: string; ordinal: number; kind: DynamicNode["kind"]; inputHash: string;
  actorId?: string; actorSeq?: number; cached: boolean; value?: unknown; hold?: DynamicWorkflowHold;
}

const nowIso = (): string => new Date().toISOString();
const errorText = (error: unknown): string => (error instanceof Error ? error.message.slice(0, 1000) || error.name : String(error).slice(0, 1000));
const samePersona = (left: DynamicActor["persona"], right: DynamicActor["persona"]): boolean =>
  left.system === right.system && left.role === right.role && left.model === right.model;

function clipLabel(value: string, max = 100): string {
  const clean = value.replace(/\s+/g, " ").trim(), chars = Array.from(clean);
  return chars.length <= max ? clean : chars.slice(0, max - 1).join("") + "…";
}

function trajectoryLabel(filter?: DynamicTrajectoryFilter): string {
  if (!filter) return "recent 40";
  const parts: string[] = [];
  if (filter.types?.length) parts.push(filter.types.join(","));
  if (filter.tools?.length) parts.push(`tools:${filter.tools.join(",")}`);
  if (filter.status) parts.push(filter.status);
  if (filter.minIndex !== undefined || filter.maxIndex !== undefined) parts.push(`[${filter.minIndex ?? 0}..${filter.maxIndex ?? "∞"}]`);
  if (filter.last !== undefined) parts.push(`last ${filter.last}`);
  return clipLabel(parts.join(" · ") || "recent 40");
}

function reportLabel(item: unknown): string {
  if (typeof item === "string" && item.trim()) return clipLabel(item);
  if (item && typeof item === "object" && !Array.isArray(item)) {
    const row = item as Record<string, unknown>;
    for (const key of ["title", "name", "label", "summary"]) if (typeof row[key] === "string" && (row[key] as string).trim()) return clipLabel(row[key] as string);
  }
  return "report";
}

function cloneJson(value: unknown): unknown {
  let encoded: string | undefined;
  try { encoded = JSON.stringify(value); } catch { throw new PyValueError("dynamic workflow values must be JSON serializable"); }
  if (encoded === undefined) throw new PyValueError("dynamic workflow values must be JSON serializable");
  try { return JSON.parse(encoded) as unknown; } catch { throw new PyValueError("dynamic workflow values must be JSON serializable"); }
}

function inputHash(value: unknown): string {
  const body = pyJsonDumps(cloneJson(value), { sortKeys: true, ensureAscii: false, separators: [",", ":"] });
  return createHash("sha256").update(pyEncodeUtf8(body)).digest("hex");
}

function personaOf(value: string | DynamicActor["persona"] | undefined): DynamicActor["persona"] {
  if (value === undefined) return {};
  if (typeof value === "string") return { system: value };
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      (value.system !== undefined && typeof value.system !== "string") ||
      (value.role !== undefined && typeof value.role !== "string") ||
      (value.model !== undefined && typeof value.model !== "string")) {
    throw new PyValueError("actor persona must contain valid string system/role/model fields");
  }
  if (Object.keys(value).some((key) => !["system", "role", "model"].includes(key))) {
    throw new PyValueError("actor persona must contain only system/role/model fields");
  }
  return { ...(value.system === undefined ? {} : { system: value.system }), ...(value.role === undefined ? {} : { role: value.role }), ...(value.model === undefined ? {} : { model: value.model }) };
}

export class DynamicEngineOperations implements DynamicScriptHost {
  readonly store: DynamicWorkflowStore;
  readonly id: string;
  readonly driver: DynamicWorkflowDriver;
  readonly scheduler: DynamicOperationScheduler;
  readonly signal: AbortSignal;
  #ordinals = new Map<string, number>();
  #actorAsks = new Map<string, number>();
  #pending: PendingEvent[] = [];
  #flushTimer: ReturnType<typeof setTimeout> | null = null;
  #lastRun: DynamicWorkflowRun | null;
  #currentPhase: string | undefined;

  constructor(store: DynamicWorkflowStore, id: string, driver: DynamicWorkflowDriver, scheduler: DynamicOperationScheduler, signal: AbortSignal, initialRun?: DynamicWorkflowRun) {
    this.store = store; this.id = id; this.driver = driver; this.scheduler = scheduler; this.signal = signal;
    this.#lastRun = initialRun ?? null;
    this.#currentPhase = initialRun?.phase;
  }

  #run(): DynamicWorkflowRun {
    if (this.#lastRun === null) {
      this.#lastRun = this.store.load(this.id);
      if (this.#currentPhase === undefined) this.#currentPhase = this.#lastRun.phase;
    }
    return this.#lastRun;
  }

  /** Fold buffered log/phase events and actor ask counters into a run update. */
  applyPending(run: DynamicWorkflowRun): void {
    for (const item of this.#pending.splice(0)) {
      if (item.type === "phase") { run.phase = item.phase; DynamicWorkflowStore.event(run, "phase", { phase: item.phase, at: item.at }); }
      else DynamicWorkflowStore.event(run, "log", { message: item.message, at: item.at });
    }
    for (const [aid, count] of this.#actorAsks) {
      const target = run.actors[aid];
      if (target && count > target.asks) target.asks = count;
    }
  }

  #commit(change: (run: DynamicWorkflowRun) => void): DynamicWorkflowRun {
    this.dispose();
    const updated = this.store.update(this.id, (run) => { this.applyPending(run); change(run); });
    this.#lastRun = updated;
    this.#currentPhase = updated.phase;
    return updated;
  }

  #scheduleFlush(): void {
    if (this.#pending.length >= EVENT_FLUSH_BATCH) { this.flush(); return; }
    if (this.#flushTimer !== null) return;
    this.#flushTimer = setTimeout(() => { this.#flushTimer = null; this.flush(); }, EVENT_FLUSH_MS);
    this.#flushTimer.unref();
  }

  flush(): void { this.dispose(); if (this.#pending.length) try { this.#commit(() => {}); } catch { /* settled later */ } }
  dispose(): void { if (this.#flushTimer !== null) { clearTimeout(this.#flushTimer); this.#flushTimer = null; } }

  #nextOrdinal(siteId: string): number {
    const ordinal = (this.#ordinals.get(siteId) ?? 0) + 1;
    this.#ordinals.set(siteId, ordinal);
    return ordinal;
  }

  createActor(siteId: string, givenName?: string, givenPersona?: string | DynamicActor["persona"]): DynamicActor {
    const ordinal = this.#nextOrdinal(siteId);
    const actorId = `${siteId}@${ordinal}`;
    const persona = personaOf(givenPersona);
    const roleHint = persona.role?.trim().slice(0, 80);
    const name = givenName ?? (roleHint ? `${roleHint} (${actorId})` : actorId);
    if (typeof name !== "string" || !name.trim() || name.length > 120) throw new PyValueError("actor name must be 1..120 characters");
    const next = this.#commit((run) => {
      const duplicate = Object.values(run.actors).find((actor) => actor.name === name && actor.id !== actorId);
      if (duplicate) throw new PyValueError(`actor name '${name}' is already used`);
      const old = run.actors[actorId];
      if (old && (old.name !== name || !samePersona(old.persona, persona))) {
        if (!run.importedFrom) throw new PyValueError('actor identity changed during recovery');
        old.name = name;
        old.persona = persona;
        delete old.sessionId;
        old.asks = 0;
        for (const [nodeId, node] of Object.entries(run.nodes)) if (node.actorId === actorId) delete run.nodes[nodeId];
        DynamicWorkflowStore.event(run, "actor_reset", { actorId });
      } else if (old) {
        old.name = name;
      } else {
        run.actors[actorId] = { id: actorId, name, persona, asks: 0 };
        DynamicWorkflowStore.event(run, "actor_created", { actorId });
      }
    });
    const actor = next.actors[actorId];
    if (!actor) throw new PyValueError("dynamic actor could not be persisted");
    return { id: actor.id, name: actor.name, persona: { ...actor.persona } };
  }

  ask(siteId: string, actor: DynamicActor, instructions: string, schema?: JsonSchema): Promise<unknown> {
    const ordinal = this.#nextOrdinal(siteId);
    const actorId = actor.id;
    const storedActor = this.#run().actors[actorId];
    if (!storedActor || storedActor.name !== actor.name || !samePersona(storedActor.persona, actor.persona)) {
      throw new PyValueError("ask references an unknown or changed actor");
    }
    const actorSeq = (this.#actorAsks.get(actorId) ?? 0) + 1;
    this.#actorAsks.set(actorId, actorSeq);
    storedActor.asks = actorSeq;
    const actualSchema = schema === undefined ? undefined : cloneJson(schema) as JsonSchema;
    const requestInput = {
      actor: { id: actorId, name: storedActor.name, persona: storedActor.persona }, instructions,
      ...(actualSchema === undefined ? {} : { schema: actualSchema }),
    };
    const label = clipLabel(instructions) || clipLabel(storedActor.persona.role ?? storedActor.name ?? actorId);
    const meta: NodeMeta = {
      ...(label ? { label } : {}),
      ...(storedActor.persona.model !== undefined ? { model: storedActor.persona.model } : {}),
    };
    const ticket = this.#ticket(siteId, ordinal, "ask", requestInput, actorId, actorSeq, meta);
    if (ticket.hold) return Promise.reject(ticket.hold);
    if (ticket.cached) return Promise.resolve(ticket.value);
    return this.#dispatch(ticket, actorId, async (signal, run) => {
      const currentActor = run.actors[actorId];
      const node = run.nodes[ticket.nodeId];
      if (!currentActor || !node) throw new PyValueError("dynamic actor or ask node disappeared");
      const request = {
        run, actor: currentActor, node, instructions, ...(actualSchema === undefined ? {} : { schema: actualSchema }), signal,
        rememberSession: (sessionId: string): void => {
          if (typeof sessionId !== "string" || !/^[a-f0-9]{32}$/.test(sessionId)) throw new PyValueError("driver returned an invalid session id");
          this.#commit((record) => {
            const target = record.actors[actorId];
            if (!target) throw new PyValueError("dynamic actor disappeared before session persistence");
            target.sessionId = sessionId;
          });
        },
      };
      const response = await this.driver.ask(request);
      return this.#settleAsk(ticket, response, actualSchema);
    });
  }

  read(siteId: string, operation: "files.read" | "files.glob", args: unknown[]): Promise<unknown> {
    const ordinal = this.#nextOrdinal(siteId);
    const cleanArgs = cloneJson(args) as unknown[];
    const label = clipLabel(typeof cleanArgs[0] === "string" ? cleanArgs[0] : operation);
    const ticket = this.#ticket(siteId, ordinal, "read", { operation, args: cleanArgs }, undefined, undefined, { label });
    if (ticket.hold) return Promise.reject(ticket.hold);
    if (ticket.cached) return Promise.resolve(ticket.value);
    return this.#dispatch(ticket, undefined, async (signal, run) => this.driver.read(run, operation, cleanArgs, signal));
  }

  trajectory(siteId: string, filter?: DynamicTrajectoryFilter): Promise<unknown> {
    const ordinal = this.#nextOrdinal(siteId);
    const cleanFilter = filter === undefined ? undefined : cloneJson(filter) as DynamicTrajectoryFilter;
    const ticket = this.#ticket(siteId, ordinal, "trajectory", { filter: cleanFilter ?? null }, undefined, undefined, { label: trajectoryLabel(cleanFilter) });
    if (ticket.hold) return Promise.reject(ticket.hold);
    if (ticket.cached) return Promise.resolve(ticket.value);
    return this.#dispatch(ticket, undefined, async (signal, run) =>
      this.driver.trajectory ? this.driver.trajectory(run, cleanFilter, signal) : []);
  }

  report(siteId: string, item: unknown): void {
    const ordinal = this.#nextOrdinal(siteId);
    const clean = cloneJson(item);
    const ticket = this.#ticket(siteId, ordinal, "report", { item: clean }, undefined, undefined, { label: reportLabel(clean) });
    if (ticket.cached) return;
    if (ticket.hold) throw ticket.hold;
    const at = nowIso();
    this.#commit((run) => {
      const phase = ticket.phase ?? run.phase;
      run.nodes[ticket.nodeId] = {
        id: ticket.nodeId, siteId, ordinal, kind: "report", inputHash: ticket.inputHash, status: "completed", result: clean,
        ...(phase !== undefined ? { phase } : {}),
        ...(ticket.label !== undefined ? { label: ticket.label } : {}),
        startedAt: at, endedAt: at,
      };
      run.reports.push(clean);
      DynamicWorkflowStore.event(run, "node_completed", { nodeId: ticket.nodeId });
    });
  }

  async hole(siteId: string, name: string, prompt?: string): Promise<unknown> {
    const ordinal = this.#nextOrdinal(siteId);
    const ticket = this.#ticket(siteId, ordinal, "hole", { name, ...(prompt === undefined ? {} : { prompt }) }, undefined, undefined, { label: clipLabel(name) });
    if (ticket.hold) throw ticket.hold;
    if (ticket.cached) return ticket.value;
    return this.#dispatch(ticket, undefined, async () => {
      const question = prompt ?? name;
      this.#commit((run) => {
        const node = this.#node(run, ticket);
        node.status = "awaiting_user";
        node.question = question;
        node.endedAt = nowIso();
        DynamicWorkflowStore.event(run, "node_awaiting_user", { nodeId: ticket.nodeId });
      });
      throw new DynamicWorkflowHold("awaiting_user", ticket.nodeId, question);
    });
  }

  log(message: string): void {
    this.#pending.push({ type: "log", message: Array.from(message).slice(0, 2000).join(""), at: nowIso() });
    this.#scheduleFlush();
  }

  phase(name: string): void {
    this.#currentPhase = name;
    this.#pending.push({ type: "phase", phase: name, at: nowIso() });
    this.#scheduleFlush();
  }

  #ticket(siteId: string, ordinal: number, kind: DynamicNode["kind"], input: unknown, actorId?: string, actorSeq?: number, meta: NodeMeta = {}): NodeTicket {
    const nodeId = `${siteId}@${ordinal}`;
    const digest = inputHash(input);
    const run = this.#run();
    const phase = meta.phase ?? this.#currentPhase ?? run.phase;
    let result: NodeTicket = {
      nodeId, siteId, ordinal, kind, inputHash: digest,
      ...(actorId === undefined ? {} : { actorId }), ...(actorSeq === undefined ? {} : { actorSeq }),
      ...(phase === undefined ? {} : { phase }), ...(meta.label === undefined ? {} : { label: meta.label }), ...(meta.model === undefined ? {} : { model: meta.model }),
      cached: false,
    };
    const old = run.nodes[nodeId] as (DynamicNode & Record<string, unknown>) | undefined;
    if (old && old.kind !== kind) throw new PyValueError("dynamic site changed kind in an existing node");
    if (old && old.inputHash !== digest) {
      if (!old[IMPORTED_NODE]) throw new PyValueError(`dynamic node '${nodeId}' input changed during recovery`);
      if (actorId !== undefined && actorSeq !== undefined) this.#clearActorCache(actorId, actorSeq);
    } else if (old?.status === "completed") {
      result = { ...result, cached: true, value: cloneJson(old.result) };
      return result;
    } else if (old?.status === "awaiting_user") {
      return { ...result, hold: new DynamicWorkflowHold("awaiting_user", nodeId, old.question) };
    }
    return result;
  }

  #clearActorCache(actorId: string, actorSeq: number): void {
    this.#commit((run) => {
      for (const [nodeId, node] of Object.entries(run.nodes)) {
        if (node.actorId === actorId && (node.actorSeq ?? 0) >= actorSeq) delete run.nodes[nodeId];
      }
    });
  }

  #node(run: DynamicWorkflowRun, ticket: NodeTicket): DynamicNode {
    let node = run.nodes[ticket.nodeId];
    if (!node) {
      node = { id: ticket.nodeId, siteId: ticket.siteId, ordinal: ticket.ordinal, kind: ticket.kind, inputHash: ticket.inputHash, status: "pending",
        ...(ticket.actorId === undefined ? {} : { actorId: ticket.actorId }), ...(ticket.actorSeq === undefined ? {} : { actorSeq: ticket.actorSeq }) };
      run.nodes[ticket.nodeId] = node;
    }
    node.siteId = ticket.siteId;
    node.ordinal = ticket.ordinal;
    node.kind = ticket.kind;
    node.inputHash = ticket.inputHash;
    if (ticket.actorId === undefined) delete node.actorId; else node.actorId = ticket.actorId;
    if (ticket.actorSeq === undefined) delete node.actorSeq; else node.actorSeq = ticket.actorSeq;
    const phase = ticket.phase ?? run.phase;
    if (phase === undefined) delete node.phase; else node.phase = phase;
    if (ticket.label === undefined) delete node.label; else node.label = ticket.label;
    if (ticket.model === undefined) delete node.model; else node.model = ticket.model;
    return node;
  }

  #dispatch<T>(ticket: NodeTicket, actorId: string | undefined, work: (signal: AbortSignal, run: DynamicWorkflowRun) => Promise<T> | T): Promise<T> {
    return this.scheduler.schedule(actorId, async (signal) => {
      if (signal.aborted) throw abortError(signal);
      const startedRun = this.#commit((run) => {
        const node = this.#node(run, ticket);
        node.status = "running"; node.startedAt = nowIso(); delete node.endedAt; delete node.error; delete node.question; delete node.result;
        (node as DynamicNode & Record<string, unknown>)[IMPORTED_NODE] = false;
        DynamicWorkflowStore.event(run, "node_running", { nodeId: ticket.nodeId, ...(actorId === undefined ? {} : { actorId }) });
      });
      try {
        const value = cloneJson(await work(signal, startedRun));
        this.#commit((run) => {
          const node = this.#node(run, ticket);
          node.status = "completed"; node.result = value; node.endedAt = nowIso(); delete node.error; delete node.question;
          DynamicWorkflowStore.event(run, "node_completed", { nodeId: ticket.nodeId, ...(actorId === undefined ? {} : { actorId }) });
        });
        return value as T;
      } catch (error) {
        if (!(error instanceof DynamicWorkflowHold)) {
          this.#commit((run) => {
            const node = this.#node(run, ticket);
            node.status = signal.aborted ? "interrupted" : "failed";
            node.error = errorText(error);
            node.endedAt = nowIso();
            delete node.question;
            DynamicWorkflowStore.event(run, signal.aborted ? "node_interrupted" : "node_failed", { nodeId: ticket.nodeId, ...(actorId === undefined ? {} : { actorId }) });
          });
        }
        throw error;
      }
    });
  }

  async #settleAsk(ticket: NodeTicket, response: DynamicAskResult, schema?: JsonSchema): Promise<unknown> {
    if (!response || !["completed", "awaiting_user", "paused"].includes(response.status)) throw new PyValueError("driver returned an invalid ask result");
    if (response.status !== "completed") {
      const question = response.question;
      this.#commit((run) => {
        const node = this.#node(run, ticket);
        if (response.status === "awaiting_user") {
          node.status = "awaiting_user";
          node.endedAt = nowIso();
          delete node.error;
          if (question !== undefined) node.question = question;
          else delete node.question;
          DynamicWorkflowStore.event(run, "node_awaiting_user", { nodeId: ticket.nodeId, ...(ticket.actorId === undefined ? {} : { actorId: ticket.actorId }) });
        } else {
          // A permission/provider pause is retryable on an explicit resume;
          // it is not an operator question that can be resolved with text.
          node.status = "pending";
          delete node.endedAt;
          node.error = question ?? "driver paused before completing the ask";
          delete node.question;
          DynamicWorkflowStore.event(run, "node_paused", { nodeId: ticket.nodeId, ...(ticket.actorId === undefined ? {} : { actorId: ticket.actorId }) });
        }
      });
      throw new DynamicWorkflowHold(response.status, ticket.nodeId, question);
    }
    const value = cloneJson(response.value);
    if (schema) {
      const issues = validateSchema(schema, value);
      if (issues.length) throw new PyValueError(`driver result does not match schema: ${issues.map((issue) => `${issue.path || "(input)"} ${issue.message}`).join("; ")}`);
    }
    return value;
  }
}
