/**
 * In-process runtime tracking for `SwarmService`: active member abort handles
 * (pruning outer swarm entries once empty), per-swarm wall-clock timers, and
 * active swarm IDs so ticks avoid scanning every historical swarm on disk.
 */
import { remainingWallMs } from "./engine.ts";
import { listSwarms, swarmsDirStamp, type SwarmRecord } from "./store.ts";

export class SwarmRunTracker {
  readonly #runs = new Map<string, Map<string, AbortController>>();
  readonly #wallTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #activeIds = new Set<string>();
  #dirStamp: string | null | undefined = undefined;

  running(id: string): string[] {
    return [...this.#runs.get(id)?.keys() ?? []];
  }

  addRun(id: string, name: string, controller: AbortController): void {
    const runs = this.#runs.get(id) ?? new Map<string, AbortController>();
    runs.set(name, controller);
    this.#runs.set(id, runs);
  }

  removeRun(id: string, name: string): void {
    const active = this.#runs.get(id);
    if (!active) return;
    active.delete(name);
    if (active.size === 0) this.#runs.delete(id);
  }

  abortMember(id: string, name: string): void {
    this.#runs.get(id)?.get(name)?.abort();
  }

  abortSwarm(id: string): void {
    const active = this.#runs.get(id);
    if (!active) return;
    for (const controller of active.values()) controller.abort();
    if (active.size === 0) this.#runs.delete(id);
  }

  abortAll(): void {
    for (const timer of this.#wallTimers.values()) clearTimeout(timer);
    this.#wallTimers.clear();
    for (const runs of this.#runs.values()) for (const controller of runs.values()) controller.abort();
  }

  clearAll(): void {
    this.#runs.clear();
    this.#activeIds.clear();
  }

  markActive(id: string): void {
    this.#activeIds.add(id);
    this.clearWallTimer(id);
  }

  markInactive(id: string): void {
    this.#activeIds.delete(id);
    this.clearWallTimer(id);
  }

  activeIds(stateDir: string): string[] {
    try {
      const stamp = swarmsDirStamp(stateDir);
      if (stamp !== this.#dirStamp) {
        this.#dirStamp = stamp;
        for (const item of listSwarms(stateDir, 200, (r) => r.status === "running" && r.ownerPid === process.pid)) {
          this.#activeIds.add(item.id);
        }
      }
    } catch { /* unreadable dir handled on load */ }
    return [...this.#activeIds];
  }

  clearWallTimer(id: string): void {
    const timer = this.#wallTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#wallTimers.delete(id);
    }
  }

  scheduleWallTimer(record: SwarmRecord, nowMs: number, onExpire: () => void): void {
    const ms = remainingWallMs(record, nowMs);
    if (ms === null || ms <= 0) {
      this.clearWallTimer(record.id);
      return;
    }
    if (this.#wallTimers.has(record.id)) return;
    const timer = setTimeout(() => {
      this.#wallTimers.delete(record.id);
      onExpire();
    }, Math.min(ms + 1, 2_147_483_647));
    timer.unref?.();
    this.#wallTimers.set(record.id, timer);
  }
}
