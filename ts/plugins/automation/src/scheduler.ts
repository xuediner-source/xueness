/** A single cron and off-peak loop scoped to the effective automation plugin. */
import { isDict, numericValue, pyTruthy, PyTypeError } from "@xueness/contracts";
import { isPyKeyError, isPyOSError, isPyValueError } from "@xueness/sessions";
import { OffPeakQueue } from "./off-peak-queue.ts";
import { pick, PluginDisabled, requireEnabled, type WorkflowBridge } from "./off-peak.ts";
import { Automations } from "./store.ts";

const TICK_SECONDS = 15;

function isExpectedError(error: unknown): boolean {
  return isPyValueError(error) || isPyOSError(error) || isPyKeyError(error) || error instanceof PyTypeError;
}

export interface SchedulerOptions {
  allowReal?: boolean;
  clock?: () => number;
  subscribe?: (sync: () => void) => () => void;
  idleCheck?: (state: string) => boolean;
  bridge?: WorkflowBridge;
}

export class Scheduler {
  readonly #state: string;
  readonly #allowReal: boolean;
  readonly #clock: () => number;
  readonly #bridge: WorkflowBridge | null;
  readonly #queue: OffPeakQueue;
  #unsubscribe: (() => void) | undefined;
  #closed = false;
  #disabled = false;
  #cleanupPending = false;
  #lastSuccess: number | null = null;
  #failed = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(state: string, options: SchedulerOptions = {}) {
    this.#state = state;
    this.#allowReal = options.allowReal === true;
    this.#clock = options.clock ?? (() => Date.now() / 1000);
    this.#bridge = options.bridge ?? null;
    this.#queue = new OffPeakQueue(state, {
      clock: this.#clock,
      allowRealHost: this.#allowReal,
      ...(options.idleCheck ? { idleCheck: options.idleCheck } : {}),
      bridge: options.bridge,
    });
    this.#unsubscribe = options.subscribe?.(() => this.sync());
    this.sync();
  }

  status() {
    return { running: this.#timer !== null, lastSuccess: this.#lastSuccess, failed: this.#failed, cleanupPending: this.#cleanupPending };
  }

  #enabled(): boolean {
    try { requireEnabled(this.#state); return true; }
    catch (error) { if (error instanceof PluginDisabled) return false; throw error; }
  }

  sync(): void {
    if (this.#closed) return;
    const enabled = this.#enabled();
    if (!enabled || this.#cleanupPending) {
      if (this.#timer) clearInterval(this.#timer);
      this.#timer = null;
      if (!this.#disabled || this.#cleanupPending) {
        this.#disabled = true;
        try { this.#queue.cancelActive(this.#clock()); this.#cleanupPending = false; }
        catch { this.#cleanupPending = true; return; }
      }
      if (!enabled) return;
    }
    if (this.#timer) return;
    this.#disabled = false;
    const timer = setInterval(() => this.#guarded(), TICK_SECONDS * 1000);
    this.#timer = timer;
    timer.unref();
    setImmediate(() => { if (this.#timer === timer) this.#guarded(); }).unref();
  }

  #guarded(): void {
    try {
      if (!this.#enabled()) { this.sync(); return; }
      this.#failed = false;
      this.#tick();
      if (this.#timer && !this.#failed) this.#lastSuccess = this.#clock();
    } catch {
      this.#failed = true;
      console.warn("Automation pass failed. Retrying on the next scheduled tick.");
    }
  }

  #tick(): void {
    const store = new Automations(this.#state, { enabled: () => this.#enabled(), bridge: this.#bridge ?? undefined });
    let rows: unknown[] = [];
    try {
      rows = store.list();
    } catch (error) {
      if (!isExpectedError(error)) throw error;
      this.#failed = true;
    }
    for (const row of rows) {
      if (!this.#enabled()) { this.sync(); return; }
      try {
        if (!isDict(row) || !pyTruthy(pick(row, "enabled"))) continue;
        // `nextRunAt` is stored as a float, which the lossless reader keeps boxed.
        const next = numericValue(pick(row, "nextRunAt"));
        if (next !== null && next <= this.#clock()) {
          store.run(String(pick(row, "id")), { due: true, now: this.#clock(), allowRealHost: this.#allowReal, bridge: this.#bridge ?? undefined });
        }
      } catch (error) {
        if (!isExpectedError(error)) throw error;
        this.#failed = true;
      }
    }
    try {
      if (!this.#enabled()) { this.sync(); return; }
      this.#queue.tick(this.#clock());
    } catch (error) {
      if (!isExpectedError(error)) throw error;
      this.#failed = true;
    }
  }

  close(): void {
    this.#closed = true;
    this.#unsubscribe?.(); this.#unsubscribe = undefined;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
}
