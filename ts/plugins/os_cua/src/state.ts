/**
 * Session-scoped Computer Use runtime state modeled on ZCode's CUA safety design (zai-org/ZCode, Apache-2.0):
 * - FrameRegistry: 16 live actionable frames + 32 tombstones per session, failing closed on stale or mismatched frameId.
 * - ShownTreeLedger: separates what the model actually saw (tree_shown_to_model) from internal observations and computes
 *   fingerprints for post-action `[effect_evidence unchanged]` detection.
 * - ControllerSessionGuard: per-session kill switch latch + cross-session controller lease (CONTROLLER_BUSY).
 */
import type { OsBounds, OsSnapshotNode, SnapshotFilter } from "./platform.ts";

export interface FrameEntry {
  frameId: string;
  session: string;
  windowId: string;
  width: number;
  height: number;
  bounds: OsBounds;
}

const MAX_LIVE_FRAMES = 16;
const MAX_TOMBSTONES = 32;
const MAX_FRAME_SESSIONS = 32;
const MAX_STOPPED_SESSIONS = 64;

export class FrameRegistry {
  private seq = 1;
  private readonly live = new Map<string, FrameEntry[]>();
  private readonly latestWindow = new Map<string, FrameEntry>();
  private readonly tombstones = new Map<string, Set<string>>();
  private readonly maxSessions: number;

  constructor(maxSessions = MAX_FRAME_SESSIONS) { this.maxSessions = Math.max(1, maxSessions); }

  private touchSession(session: string, list: FrameEntry[]): void {
    this.live.delete(session);
    this.live.set(session, list);
    while (this.live.size > this.maxSessions) {
      const oldest = this.live.keys().next().value!;
      this.live.delete(oldest);
      this.tombstones.delete(oldest);
      const prefix = `${oldest}\u0000`;
      for (const key of Array.from(this.latestWindow.keys())) {
        if (key.startsWith(prefix)) this.latestWindow.delete(key);
      }
    }
  }

  register(session: string, windowId: string, width: number, height: number, bounds: OsBounds): string {
    const frameId = `f${this.seq++}`;
    const entry: FrameEntry = { frameId, session, windowId, width, height, bounds };
    const list = this.live.get(session) ?? [];
    list.push(entry);
    const dead = this.tombstones.get(session) ?? new Set<string>();
    while (list.length > MAX_LIVE_FRAMES) {
      const evicted = list.shift()!;
      dead.add(evicted.frameId);
      const evKey = `${session}\u0000${evicted.windowId}`;
      if (this.latestWindow.get(evKey) === evicted) this.latestWindow.delete(evKey);
      while (dead.size > MAX_TOMBSTONES) dead.delete(dead.values().next().value!);
    }
    this.tombstones.set(session, dead);
    this.latestWindow.set(`${session}\u0000${windowId}`, entry);
    this.touchSession(session, list);
    return frameId;
  }

  resolve(session: string, windowId: string, frameId?: string): { ok: true; frame: FrameEntry } | { ok: false; code: string; message: string } {
    const list = this.live.get(session) ?? [];
    if (this.live.has(session)) this.touchSession(session, list);
    if (frameId !== undefined) {
      const found = list.find((item) => item.frameId === frameId);
      if (found) {
        if (found.windowId !== windowId) {
          return { ok: false, code: "os_cua_frame_dispatch_identity_mismatch",
            message: `Screenshot frame ${frameId} belongs to window ${found.windowId}, not ${windowId}. Take a new os_screenshot for this window.` };
        }
        return { ok: true, frame: found };
      }
      if (this.tombstones.get(session)?.has(frameId)) {
        return { ok: false, code: "os_cua_frame_stale",
          message: `Screenshot frame ${frameId} expired or was replaced. Take a new os_screenshot of this window.` };
      }
      return { ok: false, code: "os_cua_frame_stale",
        message: `Screenshot frame ${frameId} is unknown or expired. Take a new os_screenshot of this window.` };
    }
    const latest = this.latestWindow.get(`${session}\u0000${windowId}`);
    if (!latest || !list.includes(latest)) {
      return { ok: false, code: "os_cua_frame_stale", message: "coords image needs an os_screenshot of this window first." };
    }
    return { ok: true, frame: latest };
  }

  forgetWindow(session: string, windowId: string): void {
    this.latestWindow.delete(`${session}\u0000${windowId}`);
    const list = this.live.get(session);
    if (!list) return;
    const dead = this.tombstones.get(session) ?? new Set<string>();
    const kept: FrameEntry[] = [];
    for (const item of list) {
      if (item.windowId === windowId) dead.add(item.frameId);
      else kept.push(item);
    }
    while (dead.size > MAX_TOMBSTONES) dead.delete(dead.values().next().value!);
    this.live.set(session, kept);
    this.tombstones.set(session, dead);
  }
}

export interface ShownView {
  stateId: string;
  filter: SnapshotFilter;
  fingerprint: string;
  nodes: OsSnapshotNode[];
  byRef: Map<string, OsSnapshotNode>;
}

/** Structural fingerprint for detecting whether an action actually altered the window UI. */
export function fingerprintNodes(nodes: readonly OsSnapshotNode[]): string {
  return JSON.stringify(nodes.map((node) => [
    node.ref ?? "",
    node.role,
    node.label ?? null,
    node.value ?? null,
    node.toggle ?? null,
    node.selected ?? null,
    node.expanded ?? null,
    node.focused ?? null,
    node.enabled ?? null,
  ]));
}

export class ShownTreeLedger {
  private seq = 1;
  private readonly views = new Map<string, ShownView>();
  private readonly max: number;

  constructor(max = 32) { this.max = max; }

  record(key: string, nodes: OsSnapshotNode[], filter: SnapshotFilter): { stateId: string; previous: ShownView | null; fingerprint: string } {
    const prev = this.views.get(key) ?? null;
    this.views.delete(key);
    const stateId = `s${this.seq++}`;
    const fingerprint = fingerprintNodes(nodes);
    const next: ShownView = {
      stateId,
      filter,
      fingerprint,
      nodes,
      byRef: new Map(nodes.filter((n) => typeof n.ref === "string").map((n) => [n.ref!, n])),
    };
    this.views.set(key, next);
    while (this.views.size > this.max) this.views.delete(this.views.keys().next().value!);
    return { stateId, previous: prev && prev.filter === filter ? prev : null, fingerprint };
  }

  get(key: string): ShownView | null { return this.views.get(key) ?? null; }
  forget(key: string): void { this.views.delete(key); }
}

const LEASE_TTL_MS = 120_000;

export class ControllerSessionGuard {
  private readonly stopped = new Map<string, string>();
  private lease: { session: string; expiresAt: number } | null = null;
  private readonly now: () => number;
  private readonly maxStopped: number;

  constructor(now: () => number = Date.now, maxStopped = MAX_STOPPED_SESSIONS) {
    this.now = now;
    this.maxStopped = Math.max(1, maxStopped);
  }

  stop(session: string, reason?: string): void {
    this.stopped.delete(session);
    this.stopped.set(session, reason?.trim() || "Stopped by user or session safety control.");
    while (this.stopped.size > this.maxStopped) this.stopped.delete(this.stopped.keys().next().value!);
    if (this.lease?.session === session) this.lease = null;
  }

  resume(session: string): void {
    this.stopped.delete(session);
  }

  stoppedReason(session: string): string | undefined {
    return this.stopped.get(session);
  }

  acquire(session: string): { ok: true } | { ok: false; owner: string } {
    const t = this.now();
    if (this.lease && t < this.lease.expiresAt && this.lease.session !== session) {
      return { ok: false, owner: this.lease.session };
    }
    this.lease = { session, expiresAt: t + LEASE_TTL_MS };
    return { ok: true };
  }

  release(session: string): void {
    if (this.lease?.session === session) this.lease = null;
  }
}
