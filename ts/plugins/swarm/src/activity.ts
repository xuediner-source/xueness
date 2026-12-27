/** The swarms at work in this process, and those that ended while it ran, short enough to be asked for every few seconds. */
import type { SwarmService } from "./service.ts";
import type { SwarmRecord } from "./store.ts";

export interface SwarmActivity {
  id: string; sessionId: string; title: string; status: string; startedAt: number | null; endedAt: number | null;
  members: { name: string; role: string; state: string }[];
}
const KEEP = 24;
const time = (value: string): number | null => { const at = Date.parse(value); return Number.isFinite(at) ? at : null; };

function row(record: SwarmRecord, running: readonly string[]): SwarmActivity {
  const words = (record.title || record.goal).replace(/\s+/gu, " ").trim(), title = Array.from(words);
  return { id: record.id, sessionId: record.parentSessionId, title: title.length > 80 ? title.slice(0, 79).join("") + "…" : words, status: record.status, startedAt: time(record.startedAt),
    endedAt: record.status === "running" ? null : time(record.updatedAt),
    members: record.members.map((member) => ({ name: member.name, role: member.role, state: running.includes(member.name) ? "active" : member.state })) };
}

export function swarmActivity(service: Pick<SwarmService, "active" | "get" | "running">): () => SwarmActivity[] {
  const seen = new Map<string, SwarmActivity>();
  return () => {
    const active = new Set(service.active());
    for (const id of active) if (!seen.has(id)) seen.set(id, { id, sessionId: "", title: "", status: "running", startedAt: null, endedAt: null, members: [] });
    for (const [id, before] of seen) {
      // One that has ended is read once more, for how it ended.
      if (!active.has(id) && before.status !== "running") continue;
      try { seen.set(id, row(service.get(id), service.running(id))); } catch { seen.delete(id); }
    }
    for (const id of seen.keys()) { if (seen.size <= KEEP) break; if (!active.has(id)) seen.delete(id); }
    return [...seen.values()];
  };
}
