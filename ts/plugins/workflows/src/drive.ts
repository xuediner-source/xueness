/**
 * Drive one queued run to a settled state (Python `workflows.drive`).
 *
 * The owner holds `.runner` for the whole run: dispatch is capped by
 * `record.concurrency`, every finished node is written back with a
 * `node_finished` event, and the settle block keeps the record lock until the
 * runner lock is released. That order is deliberate in Python: a new launcher
 * may take `.runner` at once, but it still blocks on the record lock, so a
 * reader cannot offer a resume while the previous owner prevents it.
 */
import { isDict, numericValue } from "@xueness/contracts";
import { PyBlockingIOError, type HeldFileLock } from "@xueness/sessions";
import { stamp, workspaceFingerprint, type Row } from "./plan.ts";
import { type WorkflowStore } from "./store.ts";
// `RunControl` has one declaration (execute-command.ts); this re-exports it
// rather than redeclaring it, so the plugin's `export *` stays unambiguous.
export type { RunControl } from "./execute-command.ts";
import type { RunControl } from "./execute-command.ts";

/** Runs one ready node; `drive` only reads `status` from the returned row. */
export type NodeExecutor = (store: WorkflowStore, record: Row, spec: Row, control: RunControl) => Promise<Row>;

export interface DriveOptions {
  /** `is_enabled(state, "workflows")`; a disabled plugin pauses the run. */
  enabled?: () => boolean;
  /** Optional abort signal to cancel waiting for the `.runner` lock. */
  signal?: AbortSignal;
  /** Maximum milliseconds to wait for `.runner` lock before exiting (default 30s). */
  acquireTimeoutMs?: number;
}

/** A dispatched node: `done` flips once, with the row the executor returned. */
interface Active {
  done: boolean;
  result: Row;
}

const RUNNER_POLL_MS = 50;
const RUNNER_MAX_POLL_MS = 500;
const RUNNER_ACQUIRE_TIMEOUT_MS = 30_000;
const EXECUTOR_FAILED: Row = { status: "failed", error: "node execution failed; inspect local configuration" };
/** The reason stays out of the record, since it may quote configuration; a missing model is the one the user can fix. */
function executorFailure(reason: unknown): Row {
  const missing = reason instanceof Error && (reason.name === "ProviderConfigError" || reason.message === "provider profile not found");
  return missing ? { status: "failed", error: "no usable model; choose one for this step or save a default model" } : EXECUTOR_FAILED;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * `with store.lock(wid, '.runner'):` blocks until the launcher lets go. Polls
 * the nonblocking form with bounded backoff and exits on owner loss, abort or
 * timeout so a detached worker never spins indefinitely.
 */
async function acquireRunner(
  store: WorkflowStore, wid: string, control: RunControl, options: DriveOptions,
): Promise<HeldFileLock | null> {
  const timeoutMs = options.acquireTimeoutMs ?? RUNNER_ACQUIRE_TIMEOUT_MS;
  const deadline = performance.now() + Math.max(0, timeoutMs);
  let delay = RUNNER_POLL_MS;
  for (;;) {
    if (control.ownerGone() || options.signal?.aborted) return null;
    try { return store.lock(wid, ".runner", { blocking: false }); }
    catch (error) { if (!(error instanceof PyBlockingIOError)) throw error; }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return null;
    await pause(Math.min(delay, remaining), options.signal);
    delay = Math.min(RUNNER_MAX_POLL_MS, Math.ceil(delay * 1.5));
  }
}

function nodesOf(record: Row): Record<string, Row> {
  const nodes = record.nodes;
  return isDict(nodes) ? (nodes as Record<string, Row>) : {};
}

function specsOf(record: Row): Row[] {
  const plan = record.plan;
  return isDict(plan) && Array.isArray(plan.nodes) ? (plan.nodes as Row[]) : [];
}

/** Python's settlement precedence, in order (`control` first, `failed` last). */
export function settledStatus(record: Row): string {
  const nodes = Object.values(nodesOf(record));
  if (record.control === "pause") return "paused";
  if (record.control === "cancel") return "cancelled";
  if (nodes.some((node) => node.status === "awaiting_user")) return "awaiting_user";
  if (nodes.some((node) => node.status === "paused")) return "paused";
  if (nodes.every((node) => node.status === "completed")) return "completed";
  return "failed";
}

/** `is_enabled` may itself throw (a broken plugin state); Python pauses then too. */
function pluginEnabled(options: DriveOptions): boolean {
  try { return options.enabled ? options.enabled() : true; } catch { return false; }
}

export async function drive(
  store: WorkflowStore,
  wid: string,
  execute: NodeExecutor,
  control: RunControl,
  options: DriveOptions = {},
): Promise<void> {
  const runner = await acquireRunner(store, wid, control, options);
  if (runner === null) return;
  try {
    if (store.load(wid).status !== "queued") return;
    store.update(wid, (record) => { record.status = "running"; store.event(record, "started"); });
    const active = new Map<string, Active>();
    let status = "failed";
    for (;;) {
      if (control.ownerGone()) store.control(wid, "cancel");
      if (!pluginEnabled(options)) store.update(wid, (row) => { row.control = "pause"; });
      for (const [nid, task] of [...active]) {
        if (!task.done) continue;
        store.update(wid, (row) => {
          const node = nodesOf(row)[nid];
          if (!node) return;
          Object.assign(node, task.result);
          node.ended_at = stamp();
          store.event(row, "node_finished", { node: nid, status: task.result.status });
        });
        active.delete(nid);
      }
      let record = store.load(wid);
      if (record.control === "run") {
        const limit = Number(numericValue(record.concurrency) ?? 1);
        for (const spec of specsOf(record)) {
          if (active.size >= limit) break;
          const nid = String(spec.id);
          const node = nodesOf(record)[nid];
          if (!node || node.status !== "pending") continue;
          const needs = Array.isArray(spec.needs) ? (spec.needs as string[]) : [];
          if (!needs.every((parent) => nodesOf(record)[parent]?.status === "completed")) continue;
          store.update(wid, (row) => {
            const target = nodesOf(row)[nid];
            if (!target) return;
            target.status = "running";
            target.started_at = stamp();
            target.attempts = Number(numericValue(target.attempts) ?? 0) + 1;
            store.event(row, "node_started", { node: nid });
          });
          const task: Active = { done: false, result: {} };
          active.set(nid, task);
          void execute(store, record, spec, control).then(
            (result) => { task.result = isDict(result) ? result : EXECUTOR_FAILED; task.done = true; },
            (reason) => { task.result = executorFailure(reason); task.done = true; },
          );
        }
      }
      if (!active.size) { status = settledStatus(store.load(wid)); break; }
      await pause(RUNNER_POLL_MS);
    }
    // Join the executor before publishing a settled run. Hold the record lock
    // until `.runner` is released (Python's comment): a new launcher may
    // acquire `.runner` now, but it waits on this lock before it can queue.
    store.withLock(wid, ".lock", {}, () => {
      const row = store.loadUnlocked(wid);
      row.status = status;
      row.updated_at = stamp();
      if (status === "failed") {
        for (const node of Object.values(nodesOf(row))) if (node.status === "pending") node.status = "blocked";
      }
      store.event(row, "settled", { status });
      row.cache_fingerprint = workspaceFingerprint(String(row.root), store.state);
      store.saveUnlocked(row);
      runner.release();
    });
  } finally {
    runner.release();
  }
}
