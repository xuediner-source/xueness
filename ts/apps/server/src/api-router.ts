/** First-segment HTTP prefix routing and bundled tool index for ApplicationApi. */
import { isDict } from "@xueness/contracts";
import type { ApiDispatcher } from "./api-body.ts";
import { BUNDLED_TS_PLUGINS } from "./bundled-plugins.ts";

export type ApiRequest = Parameters<ApiDispatcher["dispatch"]>[4];
export type ApiReply = [number, unknown, string?, Record<string, string>?] | null;

export interface DispatchEntry {
  routes?: readonly string[];
  segments?: readonly string[];
  owns(method: string, parts: readonly string[]): boolean;
  lossless?(method: string, parts: readonly string[]): boolean;
  dispatch(method: string, parts: string[], query: Record<string, string[]>, data: Record<string, unknown>, request?: ApiRequest): Promise<ApiReply> | ApiReply;
}

const BASELINE_INDEX_TOOLS: readonly [string, readonly string[]][] = [
  ["files", ["read", "list", "glob", "grep", "write", "edit"]],
  ["shell", ["exec", "exec_start", "exec_poll"]],
  ["planning", ["goal_read", "todo_read", "todo_write", "ask_user"]],
  ["sessions", ["read_session_context", "read_state", "start_sub_session"]],
  ["subagents", ["task", "task_resume", "task_status", "task_result", "task_cancel"]],
  ["mcp", ["mcp"]],
];

export const BUNDLED_INDEX_TOOLS: readonly { owner: string; name: string }[] = (() => {
  const seen = new Set<string>();
  const out: { owner: string; name: string }[] = [];
  const push = (owner: string, name: string): void => {
    const key = `${owner}\0${name}`;
    if (!owner || !name || seen.has(key)) return;
    seen.add(key);
    out.push({ owner, name });
  };
  for (const [owner, names] of BASELINE_INDEX_TOOLS) for (const name of names) push(owner, name);
  for (const entry of BUNDLED_TS_PLUGINS) {
    const manifest = entry.manifest;
    if (!isDict(manifest) || typeof manifest.id !== "string" || !Array.isArray(manifest.tools)) continue;
    for (const tool of manifest.tools) {
      const name = typeof tool === "string" ? tool : isDict(tool) && typeof tool.name === "string" ? tool.name : "";
      push(manifest.id, name);
    }
  }
  return Object.freeze(out);
})();

function segmentsOf(routes: readonly string[] | undefined, extra: readonly string[] = []): string[] {
  const out = new Set<string>(extra);
  for (const route of routes ?? []) {
    const match = /^[A-Z]+\s+\/api\/([^/\s]+)/.exec(route);
    if (match?.[1] && !match[1].startsWith(":") && match[1] !== "*") out.add(match[1]);
  }
  return [...out];
}

/** O(1) first-segment prefix table replacing linear `owns()` chains while preserving registration priority. */
export function buildPrefixRouter(entries: readonly DispatchEntry[]) {
  const bySegment = new Map<string, DispatchEntry[]>();
  for (const entry of entries) {
    for (const seg of segmentsOf(entry.routes, entry.segments)) {
      let list = bySegment.get(seg);
      if (!list) { list = []; bySegment.set(seg, list); }
      list.push(entry);
    }
  }
  const bucketFor = (parts: readonly string[]): readonly DispatchEntry[] | undefined =>
    parts[0] === "api" && parts.length >= 2 ? bySegment.get(parts[1]!) : undefined;
  return {
    routes: entries.flatMap((entry) => entry.routes ?? []),
    owns: (method: string, parts: readonly string[]): boolean => bucketFor(parts)?.some((entry) => entry.owns(method, parts)) ?? false,
    lossless: (method: string, parts: readonly string[]): boolean => bucketFor(parts)?.some((entry) => entry.lossless?.(method, parts) === true) ?? false,
    async dispatch(method: string, parts: string[], query: Record<string, string[]>, data: Record<string, unknown>, request?: ApiRequest): Promise<ApiReply> {
      const bucket = bucketFor(parts);
      if (!bucket) return null;
      for (const entry of bucket) {
        if (!entry.owns(method, parts)) continue;
        const reply = await entry.dispatch(method, parts, query, data, request);
        if (reply !== null) return reply;
      }
      return null;
    },
  };
}
