/** Read-only sidebar rows: bounded handles, no Store.load/recovery or read marks. */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { isDict, pyEncodeUtf8, pyJsonDumps } from "@xueness/contracts";
import { foldHostPath, isLink, isPyOSError } from "@xueness/sessions";
import { readPublished } from "./published-read.ts";
import { indexRow, unreadMarker } from "./index-rows.ts";
import type { SessionReply, SessionsApiOptions } from "./http-api.ts";
type Row = Record<string, any>;
export const SESSIONS_INDEX_ROUTES = ["GET /api/sessions/index"];
const DEFAULT_TOOLS: Record<string, string[]> = { files: ["read", "list", "glob", "grep", "write", "edit"], shell: ["exec", "exec_start", "exec_poll"], planning: ["goal_read", "todo_read", "todo_write", "ask_user"], sessions: ["read_session_context", "read_state", "start_sub_session"], subagents: ["task", "task_resume", "task_status", "task_result", "task_cancel"], mcp: ["mcp"] };
const MAX_INDEX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_INDEX_ROWS = 200;
const MAX_CACHE_ENTRIES = 512;

interface IndexedEntry {
  name: string;
  sid: string;
  mtimeNs: bigint;
  signature: string;
}

interface CachedIndexRow {
  signature: string;
  toolsKey: string;
  row: Row;
  hasRemote: boolean;
  remoteSession: Row | null;
}

const ROW_CACHE = new Map<string, CachedIndexRow>();

function setCachedRow(key: string, entry: CachedIndexRow): void {
  ROW_CACHE.delete(key);
  while (ROW_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = ROW_CACHE.keys().next().value;
    if (oldest === undefined) break;
    ROW_CACHE.delete(oldest);
  }
  ROW_CACHE.set(key, entry);
}

function entries(o: SessionsApiOptions): IndexedEntry[] {
  if (isLink(o.store.directory)) return [];
  const rows: IndexedEntry[] = [];
  let names: string[];
  try {
    names = readdirSync(o.store.directory);
  } catch {
    return [];
  }
  for (const name of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
    const sid = name.slice(0, -5);
    try {
      const info = lstatSync(o.store.pathFor(sid), { bigint: true });
      if (info.isFile() && !info.isSymbolicLink() && info.size <= BigInt(MAX_INDEX_FILE_BYTES)) {
        rows.push({ name, sid, mtimeNs: info.mtimeNs, signature: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` });
      }
    } catch {
      /* Invalid entries do not become rows. */
    }
  }
  return rows
    .sort((a, b) => a.mtimeNs > b.mtimeNs ? -1 : a.mtimeNs < b.mtimeNs ? 1 : a.name > b.name ? -1 : a.name < b.name ? 1 : 0)
    .slice(0, MAX_INDEX_ROWS);
}

export async function sessionsIndex(o: SessionsApiOptions): Promise<Row | null> {
  const toolList = (o.indexTools?.() ?? Object.entries(DEFAULT_TOOLS).flatMap(([owner, names]) => names.map((name) => ({ owner, name }))))
    .filter((t) => o.enabled(t.owner))
    .map((t) => t.name);
  const tools = new Set(toolList);
  const toolsKey = `${o.enabled("files") ? 1 : 0}:${o.enabled("mcp") ? 1 : 0}:${[...tools].sort().join(",")}`;
  const dirKey = foldHostPath(o.store.directory);
  const remoteEnabled = o.enabled("remote");
  const rows: Row[] = [];
  for (const entry of entries(o)) {
    const cacheKey = `${dirKey}:${entry.sid}`;
    try {
      const cached = ROW_CACHE.get(cacheKey);
      if (cached && cached.signature === entry.signature && cached.toolsKey === toolsKey) {
        setCachedRow(cacheKey, cached);
        if (remoteEnabled && cached.hasRemote && !o.indexRemoteSummary) return null;
        const unread = unreadMarker(o.store, entry.sid, entry.mtimeNs);
        const sidecar: Row = { ...cached.row.sidecar, unread };
        const row: Row = { ...cached.row, unread, sidecar };
        delete row.remote;
        delete sidecar.remote;
        if (remoteEnabled && cached.remoteSession) {
          const remote = await o.indexRemoteSummary?.(cached.remoteSession);
          if (remote != null) row.remote = sidecar.remote = remote;
        }
        rows.push(row);
        continue;
      }
      o.store.pathFor(entry.sid);
      const r = readPublished(o.store.directory, entry.name, MAX_INDEX_FILE_BYTES);
      if (!r || !isDict(r.value) || r.value.id !== entry.sid) continue;
      const hasRemote = Boolean(r.value.remote_connection);
      if (remoteEnabled && hasRemote && !o.indexRemoteSummary) return null;
      const baseRow = indexRow(o.store, r.value, r.mtime, r.mtimeNs, o.enabled, tools);
      if (!baseRow) continue;
      const remoteSession: Row | null = hasRemote ? { id: entry.sid, remote_connection: r.value.remote_connection } : null;
      setCachedRow(cacheKey, {
        signature: entry.signature,
        toolsKey,
        row: { ...baseRow, sidecar: { ...baseRow.sidecar } },
        hasRemote,
        remoteSession,
      });
      const sidecar: Row = { ...baseRow.sidecar };
      const row: Row = { ...baseRow, sidecar };
      if (remoteEnabled && remoteSession) {
        const remote = await o.indexRemoteSummary?.(r.value);
        if (remote != null) row.remote = sidecar.remote = remote;
      }
      rows.push(row);
    } catch {
      /* Polling never repairs or exposes a malformed private journal. */
    }
  }
  const workspaceId = typeof o.projectDir === "string" && o.projectDir.length <= 4096 && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(o.projectDir) ? o.projectDir || "local" : "local";
  return { protocolVersion: 1, workspaceId, logEpoch: createHash("sha256").update(pyEncodeUtf8(pyJsonDumps(rows, { sortKeys: true, separators: [",", ":"] }))).digest("hex").slice(0, 32), sessions: rows };
}

export function createSessionsIndexApi(o: SessionsApiOptions) {
  const owns = (_method: string, p: readonly string[]) => p.join("/") === "api/sessions/index";
  return { routes: SESSIONS_INDEX_ROUTES, owns,
    async dispatch(method: string, p: string[], query: Row): Promise<SessionReply | null> {
      if (!owns(method, p)) return null; if (!o.enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions" }]; if (method !== "GET") return [405, { error: "method not allowed" }]; if (Object.keys(query).length) return [400, { error: "sessions-index does not accept query parameters" }];
      try { const result = await sessionsIndex(o); return result === null ? null : [200, result]; } catch (e) { if (isPyOSError(e)) return [503, { error: "sessions index is temporarily unavailable" }]; throw e; }
    } };
}
