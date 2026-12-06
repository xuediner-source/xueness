/** Client-side v2 projection driver: READY gating, cursor continuity, gap repair and resync. */
import { createHash } from 'node:crypto';
import { isDict, pyDecodeUtf8, pyJsonLoads, pyLen } from '@xueness/contracts';

export type ProjectionKind = 'conversation' | 'controller' | 'workflow';
export type ProjectionRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export interface ProjectionFrame { subscriptionId: string; topic: string; generation: number; delivery: string; fromSeq: number; toSeq: number; envelope: unknown }
export interface ProjectionCursor { logEpoch?: string; seq?: number; afterSeq?: number }

export type SubscriptionState = {
  kind: ProjectionKind;
  sessionId: string | null;
  runId?: string;
  subscriptionId: string;
  topic: string;
  generation: number;
  ready: boolean;
  epoch?: string;
  seq: number;
  gaps: number;
  resyncs: number;
  status?: string;
};

interface Options {
  request: ProjectionRequest;
  onFrame?: (frame: ProjectionFrame) => void;
  onClose?: (subscriptionId: string, reason: string) => void;
}

const KINDS = new Set(['conversation', 'controller', 'workflow']);
const EPOCH = /^[0-9a-f]{32}$/;

function intOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/** Tracks one live subscription per topic and keeps the cursor authoritative. */
export class ProjectionSubscriber {
  private readonly options: Options;
  private readonly live = new Map<string, SubscriptionState>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly frameQueues = new Map<string, Promise<void>>();
  private request: ProjectionRequest;
  private closed = false;

  constructor(options: Options) {
    this.options = options;
    this.request = options.request;
  }

  /** A new transport generation takes over; later frames continue from the saved cursor. */
  reattach(request: ProjectionRequest): void {
    this.request = request;
    for (const state of this.live.values()) state.ready = false;
  }

  /** `conversation|workflow|controller/subscribe` → READY reply with the reserved topic. */
  async subscribe(kind: ProjectionKind, sessionId: string | null, cursor: ProjectionCursor = {}, runId?: string): Promise<SubscriptionState> {
    if (!KINDS.has(kind)) throw new Error('invalid projection kind');
    if (this.closed) throw new Error('subscriber closed');
    if (this.live.size >= 16) throw new Error('subscription capacity reached');
    const params: Record<string, unknown> = {};
    if (sessionId != null) params.sessionId = sessionId;
    if (kind === 'workflow') {
      if (typeof runId !== 'string' || !runId) throw new Error('workflow subscriptions require runId');
      params.runId = runId;
      if (cursor.afterSeq !== undefined) params.afterSeq = intOr(cursor.afterSeq, 0);
    }
    if (kind === 'conversation' && cursor.logEpoch !== undefined && cursor.seq !== undefined) {
      if (!EPOCH.test(cursor.logEpoch)) throw new Error('invalid logEpoch cursor');
      params.logEpoch = cursor.logEpoch;
      params.seq = intOr(cursor.seq, 0);
    }
    const ready = await this.ready(kind, params, 'subscribe');
    return ready;
  }

  /** Explicit resync from a still-valid cursor; bumps the generation and refills gaps. */
  async resync(subscriptionId: string, cursor: ProjectionCursor = {}): Promise<SubscriptionState> {
    const state = this.live.get(subscriptionId);
    if (!state) throw new Error('subscription not found');
    const params: Record<string, unknown> = { subscriptionId };
    if (state.kind === 'conversation' && cursor.logEpoch !== undefined && cursor.seq !== undefined) {
      if (!EPOCH.test(cursor.logEpoch)) throw new Error('invalid logEpoch cursor');
      params.logEpoch = cursor.logEpoch;
      params.seq = intOr(cursor.seq, 0);
    }
    if (state.kind === 'workflow' && cursor.afterSeq !== undefined) params.afterSeq = intOr(cursor.afterSeq, 0);
    return await this.ready(state.kind, params, 'resync');
  }

  async unsubscribe(subscriptionId: string): Promise<void> {
    const state = this.live.get(subscriptionId);
    if (!state) return;
    this.live.delete(subscriptionId);
    try { await this.request(`${state.kind}/unsubscribe`, { subscriptionId }); }
    catch { /* the local record is dropped regardless */ }
  }

  /** Server notifications land here: frames advance cursors; closes trigger recovery. */
  ingest(method: string, params: unknown): void {
    if (this.closed || !isDict(params)) return;
    if (method === 'subscription/closed') {
      const state = this.live.get(String(params.subscriptionId));
      if (!state) return;
      state.ready = false;
      const reason = typeof params.reason === 'string' ? params.reason : 'projection unavailable';
      if (params.resyncRequired === true) {
        this.triggerRecover(state, true, reason);
      } else {
        this.live.delete(state.subscriptionId);
        this.options.onClose?.(state.subscriptionId, reason);
      }
      return;
    }
    const kind = method === 'controller/frame' || method === 'conversation/frame' || method === 'workflow/frame' ? method.slice(0, -'/frame'.length) as ProjectionKind : null;
    if (!kind) return;
    const state = this.live.get(String(params.subscriptionId));
    if (!state || state.kind !== kind || !state.ready || this.recovering.has(state.topic)) return;
    const generation = intOr(params.generation, -1);
    if (generation !== state.generation) return; // fenced replay from a superseded generation
    const rawEnvelope = params.envelope;
    const queued = this.frameQueues.get(state.topic);
    if (queued || (isDict(rawEnvelope) && rawEnvelope.schema === 'xueness.remote-fragment.v1')) {
      const prev = queued ?? Promise.resolve();
      const next = prev.then(async () => {
        if (this.closed || this.live.get(state.subscriptionId) !== state || !state.ready || state.generation !== generation) return;
        let resolved: unknown = rawEnvelope;
        if (isDict(rawEnvelope) && rawEnvelope.schema === 'xueness.remote-fragment.v1') {
          try { resolved = await this.reassembleFragment(state, rawEnvelope); }
          catch { state.ready = false; this.triggerRecover(state, false, 'fragment reassembly failed'); return; }
        }
        if (this.closed || this.live.get(state.subscriptionId) !== state || !state.ready || state.generation !== generation) return;
        this.deliverFrame(state, kind, params, resolved);
      });
      const marker = next.then(() => {}, () => {});
      this.frameQueues.set(state.topic, marker);
      void marker.finally(() => { if (this.frameQueues.get(state.topic) === marker) this.frameQueues.delete(state.topic); });
      return;
    }
    this.deliverFrame(state, kind, params, rawEnvelope);
  }

  private deliverFrame(state: SubscriptionState, kind: ProjectionKind, params: Record<string, unknown>, rawEnvelope: unknown): void {
    const fromSeq = intOr(params.fromSeq, state.seq), toSeq = intOr(params.toSeq, state.seq);
    const envelope = isDict(rawEnvelope) ? rawEnvelope : {};
    if (kind === 'conversation') {
      const epoch = typeof envelope.logEpoch === 'string' && EPOCH.test(envelope.logEpoch) ? envelope.logEpoch : state.epoch;
      // The epoch is authoritative for what the seq means, so it is settled
      // before any seq comparison: a frame from a new log restarts at its own
      // zero, and the previous log's committed cursor cannot call it stale.
      if (epoch !== undefined && state.epoch !== undefined && epoch !== state.epoch) {
        state.epoch = epoch;
        state.seq = 0;
        if (fromSeq !== 0) {
          state.gaps += 1;
          state.ready = false;
          this.triggerRecover(state, false, 'resync failed');
          return;
        }
      } else if (epoch !== undefined) state.epoch = epoch;
    }
    if (fromSeq > state.seq) {
      // A hole must never be papered over by a later frame; resync from the last valid cursor.
      state.gaps += 1;
      state.ready = false;
      this.triggerRecover(state, false, 'resync failed');
      return;
    }
    if (toSeq < state.seq) return; // stale replay at or before the committed cursor
    state.seq = Math.max(state.seq, toSeq);
    if (kind === 'workflow' && typeof envelope.status === 'string') state.status = envelope.status;
    this.options.onFrame?.({ subscriptionId: state.subscriptionId, topic: state.topic, generation: state.generation, delivery: typeof params.delivery === 'string' ? params.delivery : 'online', fromSeq, toSeq: state.seq, envelope: rawEnvelope });
  }

  private async reassembleFragment(state: SubscriptionState, decl: Record<string, unknown>): Promise<Record<string, unknown>> {
    const token = decl.transferId, size = decl.byteLength, chunk = decl.chunkBytes, total = decl.totalChunks, sha = decl.sha256;
    if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token) || typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > 32 * 1024 * 1024 || typeof chunk !== 'number' || !Number.isInteger(chunk) || chunk <= 0 || chunk > 256 * 1024 || typeof total !== 'number' || !Number.isInteger(total) || total !== Math.floor((size + chunk - 1) / chunk) || total > 128 || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
      throw new Error('invalid projection fragment declaration');
    }
    const raw = Buffer.allocUnsafe(size);
    let offset = 0;
    for (let index = 0; index < total; index += 1) {
      const part = await this.request('response/read', { ...(state.sessionId != null ? { sessionId: state.sessionId } : {}), transferId: token, chunkIndex: index });
      const expected = Math.min(chunk, size - index * chunk);
      if (!isDict(part) || part.transferId !== token || part.chunkIndex !== index || typeof part.data !== 'string' || pyLen(part.data) !== 4 * Math.floor((expected + 2) / 3)) {
        throw new Error('invalid projection fragment');
      }
      const decoded = Buffer.from(part.data, 'base64');
      if (decoded.length !== expected) throw new Error('projection fragment length mismatch');
      decoded.copy(raw, offset);
      offset += decoded.length;
    }
    if (offset !== size || createHash('sha256').update(raw).digest('hex') !== sha) throw new Error('projection fragment checksum mismatch');
    const parsed = pyJsonLoads(pyDecodeUtf8(raw));
    if (!isDict(parsed)) throw new Error('invalid reconstructed projection frame');
    return parsed;
  }

  private triggerRecover(state: SubscriptionState, resubscribe: boolean, failReason: string): void {
    const key = state.topic;
    if (this.recovering.has(key)) return;
    const work = this.recover(state, resubscribe).catch(() => {
      if (this.live.get(state.subscriptionId) === state) this.live.delete(state.subscriptionId);
      this.options.onClose?.(state.subscriptionId, failReason);
    }).finally(() => { if (this.recovering.get(key) === work) this.recovering.delete(key); });
    this.recovering.set(key, work);
  }

  states(): SubscriptionState[] { return [...this.live.values()].map((state) => ({ ...state })); }
  cursor(subscriptionId: string): ProjectionCursor | null {
    const state = this.live.get(subscriptionId);
    if (!state) return null;
    if (state.kind === 'conversation') return state.epoch !== undefined ? { logEpoch: state.epoch, seq: state.seq } : { seq: state.seq };
    if (state.kind === 'workflow') return { afterSeq: state.seq };
    return {};
  }
  close(): void {
    this.closed = true;
    for (const state of this.live.values()) void this.unsubscribe(state.subscriptionId);
    this.live.clear();
  }

  private async ready(kind: ProjectionKind, params: Record<string, unknown>, verb: string): Promise<SubscriptionState> {
    const reply = await this.request(`${kind}/${verb}`, params);
    if (!isDict(reply) || reply.accepted !== true || typeof reply.subscriptionId !== 'string' || typeof reply.topic !== 'string' || !Number.isSafeInteger(reply.generation) || Number(reply.generation) < 1) {
      throw new Error('subscription was not readied');
    }
    const prior = [...this.live.values()].find((state) => state.kind === kind && state.topic === reply.topic);
    if (prior && prior.subscriptionId !== reply.subscriptionId) this.live.delete(prior.subscriptionId);
    const replyGeneration = Number(reply.generation);
    const state: SubscriptionState = prior && prior.subscriptionId === reply.subscriptionId ? prior : {
      kind, sessionId: typeof params.sessionId === 'string' ? params.sessionId : (prior?.sessionId ?? null),
      runId: typeof params.runId === 'string' ? params.runId : prior?.runId,
      subscriptionId: reply.subscriptionId, topic: reply.topic, generation: replyGeneration,
      ready: false,
      seq: kind === 'workflow' ? intOr(params.afterSeq, prior?.seq ?? 0) : intOr(params.seq, prior?.seq ?? 0),
      ...(prior?.epoch !== undefined ? { epoch: prior.epoch } : {}),
      gaps: prior?.gaps ?? 0, resyncs: prior?.resyncs ?? 0,
    };
    state.generation = replyGeneration;
    state.ready = true;
    if (kind === 'conversation' && typeof params.logEpoch === 'string') state.epoch = params.logEpoch;
    this.live.set(state.subscriptionId, state);
    return { ...state };
  }

  /** Recovery always restarts from the last cursor the client actually committed. */
  private async recover(state: SubscriptionState, resubscribe = false): Promise<void> {
    const cursor = this.cursor(state.subscriptionId);
    if (cursor == null) throw new Error('subscription lost');
    state.resyncs += 1;
    const cursorParams: Record<string, unknown> = {};
    if (state.kind === 'conversation' && cursor.logEpoch !== undefined) { cursorParams.logEpoch = cursor.logEpoch; cursorParams.seq = cursor.seq ?? 0; }
    if (state.kind === 'workflow') cursorParams.afterSeq = cursor.afterSeq ?? 0;
    const subscribeParams: Record<string, unknown> = {
      ...(state.sessionId != null ? { sessionId: state.sessionId } : {}),
      ...(state.runId !== undefined ? { runId: state.runId } : {}),
      ...cursorParams,
    };
    if (resubscribe) {
      await this.ready(state.kind, subscribeParams, 'subscribe');
      return;
    }
    try {
      await this.ready(state.kind, { subscriptionId: state.subscriptionId, ...cursorParams }, 'resync');
    } catch {
      await this.ready(state.kind, subscribeParams, 'subscribe');
    }
  }
}

/** Structural driver contract the manager stores on a live connection. */
export interface ProjectionDriver {
  ingest(method: string, params: unknown): void;
  states(): SubscriptionState[];
}
