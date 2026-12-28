/**
 * The durable jobs (step graphs and background commands) that are at work, wait for somebody, or ended while this process
 * ran. Their workers are other processes, so the files say it. They are read again only after something was written there:
 * a record is replaced as a whole, which the folder's own time shows.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDict, numericValue } from "@xueness/contracts";
import { ACTIVE, ID, type Row } from "./plan.ts";
import type { WorkflowStore } from "./store.ts";

export interface JobActivity { id: string; /** Empty when it was started by hand, from no conversation. */ sessionId: string; title: string; status: string; startedAt: number | null; endedAt: number | null; done: number; total: number; exitCode: number | null; /** One command, not a graph of steps. */ single: boolean }
const MOST = 40;
const ms = (value: unknown): number | null => { let seconds: number; try { seconds = Number(numericValue(value)); } catch { return null; } return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null; };

function rowOf(record: Row, since: number): JobActivity | null {
  const active = ACTIVE.has(record.status), changed = ms(record.updated_at), plan = isDict(record.plan) ? record.plan : {}, nodes = Object.values(isDict(record.nodes) ? record.nodes : {}).filter(isDict);
  if (typeof record.id !== "string" || record.status === "created" || !active && (changed ?? 0) < since) return null;
  // A run can be started again; what counts is the last start.
  const start = (Array.isArray(record.events) ? record.events : []).filter(isDict).findLast((event) => event.type === "queued"), specs = Array.isArray(plan.nodes) ? plan.nodes.filter(isDict) : [], code = nodes[0]?.exit_code;
  return { id: record.id, sessionId: typeof record.owner_session === "string" ? record.owner_session : "", title: Array.from(String(plan.name ?? "").replace(/\s+/gu, " ").trim()).slice(0, 80).join(""), status: active ? "running" : String(record.status), startedAt: ms(start?.at) ?? ms(record.created_at), endedAt: active ? null : changed,
    done: nodes.filter((node) => node.status === "completed").length, total: nodes.length, exitCode: nodes.length === 1 && typeof code === "number" ? code : null, single: specs.length === 1 && specs[0]!.kind !== "agent" };
}

export function jobActivity(open: () => WorkflowStore, since = Date.now()): () => JobActivity[] {
  let folderTime = -1, rows: JobActivity[] = [];
  const known = new Map<string, { stamp: string; row: JobActivity | null }>();
  return () => {
    const store = open(), time = statSync(store.directory).mtimeMs;
    if (time === folderTime) return rows;
    const names = readdirSync(store.directory).filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5))), here = new Set(names);
    for (const name of known.keys()) if (!here.has(name)) known.delete(name);
    for (const name of names) {
      try {
        const { mtimeMs, size } = statSync(join(store.directory, name)), stamp = `${mtimeMs}:${size}`, old = known.get(name);
        if (old?.stamp === stamp) continue;
        // What ended before this process started, and was not touched since, is history; the workflow page has it.
        known.set(name, { stamp, row: mtimeMs < since - 86_400_000 && !old ? null : rowOf(store.load(name.slice(0, -5)), since) });
      } catch { known.delete(name); }
    }
    folderTime = time;
    rows = [...known.values()].flatMap(({ row }) => row ? [row] : []).sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || Number(b.startedAt) - Number(a.startedAt)).slice(0, MOST);
    return rows;
  };
}
