/**
 * Moments in which the service stood still, and requests that took very long. Whoever meets a frozen window restarts it, so
 * the record is kept in the data folder. It holds route names without ids or queries: no path, title or text of a person.
 */
import { promises as fs, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDict } from "@xueness/contracts";

export interface Stall { /** ISO time at which it ended. */ at: string; ms: number; /** `still`: nothing was handled. `slow`: only this request waited. */ kind: "still" | "slow"; during: string[] }
export interface StallLog { begin(method: string, parts: readonly string[], query?: Record<string, unknown>): () => void; list(): Stall[]; close(): void }

const TICK_MS = 500, STILL_MS = 1000, SLOW_MS = 8000, KEPT = 60;
/** Longer than this it was the computer that slept. */
const ASLEEP_MS = 120_000;
/** Requests that wait on purpose. */
const WAITING = /\/(?:stream|live|watch|settled|events|elicitation|mcp-apps)(?:\/|$)/u;
const name = (method: string, parts: readonly string[]): string => `${method} /${parts.map((part) => /^[a-z][a-z_-]{0,40}$/u.test(part) ? part : ":id").join("/")}`;

const parse = (value: unknown): Stall[] => Array.isArray(value) ? value.filter((row): row is Stall => isDict(row) && typeof row.at === "string" && typeof row.ms === "number" && (row.kind === "still" || row.kind === "slow") && Array.isArray(row.during) && row.during.every((item) => typeof item === "string")).slice(-KEPT) : [];

export function createStallLog(stateDir: string, enabled: () => boolean, clock: () => number = Date.now): StallLog {
  const file = join(stateDir, "diagnostics-stalls.json"), active = new Map<symbol, string>();
  let rows: Stall[], saving: Promise<unknown> = Promise.resolve();
  try { rows = parse(JSON.parse(readFileSync(file, "utf8"))); } catch { rows = []; }
  const add = (row: Stall): void => {
    rows = [...rows, row].slice(-KEPT);
    saving = saving.then(async () => { await fs.writeFile(file + ".tmp", JSON.stringify(rows)); await fs.rename(file + ".tmp", file); }).catch(() => { /* a full disk must not cost more than the record */ });
  };
  let last = clock();
  const timer = setInterval(() => {
    const now = clock(), ms = now - last - TICK_MS;
    last = now;
    if (ms >= STILL_MS && ms < ASLEEP_MS && enabled()) add({ at: new Date(now).toISOString(), ms: Math.round(ms), kind: "still", during: [...new Set(active.values())].slice(0, 8) });
  }, TICK_MS).unref();
  return {
    begin(method, parts, query = {}) {
      const id = Symbol(), route = name(method, parts), began = clock();
      active.set(id, route);
      return () => {
        active.delete(id);
        const ms = clock() - began;
        // A run answers when it is over; only reading is expected to be quick.
        if (method === "GET" && ms >= SLOW_MS && ms < ASLEEP_MS && !("wait" in query) && !WAITING.test(route) && enabled()) add({ at: new Date(clock()).toISOString(), ms, kind: "slow", during: [route] });
      };
    },
    list: () => rows.map((row) => ({ ...row, during: [...row.during] })),
    close: () => clearInterval(timer),
  };
}
