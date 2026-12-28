/**
 * What is at work on this host beside the conversations themselves: sub-agents, swarms, script workflows, background commands
 * and jobs, and the gateways the models come through. Each owner says it for itself; this only puts them into one short answer, so that the page can show it
 * wherever the person is, and asks one question instead of four.
 */
import { isDict } from "@xueness/contracts";
import type { SessionReply } from "./http-api.ts";
type Row = Record<string, unknown>;

export interface ActivitySources { subagents(): Row[]; swarms(): object[]; workflows(): object[]; /** Commands a conversation left running. */ commands?(): object[]; /** Durable jobs, which outlive their conversation. */ jobs?(): object[]; gateways(): Promise<{ id: string }[]>; /** Conversations that read or work this computer. */ control?(): object[] }
export const ACTIVITY_ROUTES = ["GET /api/sessions/activity"];
const SID = /^[0-9a-f]{32}$/, MAX = 80;
const text = (value: unknown, max: number): string => typeof value === "string" ? Array.from(value.replace(/\p{C}/gu, " ").trim()).slice(0, max).join("") : "";
const ms = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;

/** The live rows of sub-agents. A run from before this process started belongs to history and its own pane. */
export function subagentActivity(rows: readonly Row[], since: number): Row[] {
  return rows.flatMap((row): Row[] => {
    const running = row.status === "running", ended = ms(row.endedAt);
    if (typeof row.id !== "string" || typeof row.parent !== "string" || !SID.test(row.parent) || !running && (ended === null || ended < since)) return [];
    const agent = text(row.agent, 80);
    return [{ id: row.id, sessionId: row.parent, title: text(row.label, 80) || agent, agent, status: text(row.status, 20), startedAt: ms(row.startedAt), endedAt: running ? null : ended,
      steps: typeof row.steps === "number" && Number.isInteger(row.steps) && row.steps >= 0 ? row.steps : 0 }];
  }).sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || Number(b.startedAt) - Number(a.startedAt)).slice(0, MAX);
}

export function createRunningActivityApi(options: { enabled(id: string): boolean; sources: ActivitySources; now?: () => number }) {
  const now = options.now ?? Date.now, since = now();
  const owns = (method: string, p: readonly string[]): boolean => method === "GET" && p.join("/") === "api/sessions/activity";
  // One owner that cannot answer leaves its part empty; the others still show.
  const from = <T>(plugin: string, read: () => T[]): T[] => { try { return options.enabled(plugin) ? read() : []; } catch { return []; } };
  return { routes: ACTIVITY_ROUTES, owns,
    async dispatch(method: string, p: readonly string[]): Promise<SessionReply | null> {
      if (!owns(method, p)) return null;
      if (!options.enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions" }];
      const { sources } = options, gateways = options.enabled("providers") ? (await sources.gateways().catch(() => [])).filter((item) => options.enabled(item.id)) : [];
      return [200, { at: now(), subagents: from("subagents", () => subagentActivity(sources.subagents().filter(isDict), since)), swarms: from("swarm", () => sources.swarms()), workflows: from("workflows", () => sources.workflows()), background: [...from("shell", () => sources.commands?.() ?? []).map((row) => ({ ...row, kind: "command" })), ...from("workflows", () => sources.jobs?.() ?? []).map((row) => ({ ...row, kind: "job" }))], gateways, control: from("os_cua", () => sources.control?.() ?? []) }];
    } };
}
