/** Read-only sidebar rows: bounded handles, no Store.load/recovery or read marks. */
import { createHash } from "node:crypto";
import { isDict, pyEncodeUtf8, pyJsonDumps } from "@xueness/contracts";
import { MAX_SESSION_FILE_BYTES, isPyOSError, noteUnreadable } from "@xueness/sessions";
import { readPublished } from "./published-read.ts";
import { newestFirst, pauses, RowCache, sessionFiles } from "./session-rows.ts";
import { indexRow, unreadMarker } from "./index-rows.ts";
import type { SessionReply, SessionsApiOptions } from "./http-api.ts";
type Row = Record<string, any>;
export const SESSIONS_INDEX_ROUTES = ["GET /api/sessions/index"];
const DEFAULT_TOOLS: Record<string, string[]> = { files: ["read", "list", "glob", "grep", "write", "edit"], shell: ["exec", "exec_start", "exec_poll"], planning: ["goal_read", "todo_read", "todo_write", "ask_user"], sessions: ["read_session_context", "read_state", "start_sub_session"], subagents: ["task", "task_resume", "task_status", "task_result", "task_cancel"], mcp: ["mcp"] };
const MAX_INDEX_FILE_BYTES = MAX_SESSION_FILE_BYTES;
const MAX_INDEX_ROWS = 200;
/** `{row, hasRemote, remoteSession}` per conversation; the row also depends on the tools in use. */
const INDEX_ROWS = new RowCache("index");

const told = new Set<string>();
/** A conversation whose file is no record any more would just be missing from the list. Told once for each content. */
function tellDamaged(directory: string, entry: { name: string; size: bigint; mtimeNs: bigint }): void {
  const key = `${directory}\0${entry.name}\0${entry.size}\0${entry.mtimeNs}`;
  if (told.has(key)) return;
  if (told.size >= 4096) told.clear();
  told.add(key);
  noteUnreadable(directory, entry.name);
}

export async function sessionsIndex(o: SessionsApiOptions): Promise<Row | null> {
  const toolList = (o.indexTools?.() ?? Object.entries(DEFAULT_TOOLS).flatMap(([owner, names]) => names.map((name) => ({ owner, name }))))
    .filter((t) => o.enabled(t.owner))
    .map((t) => t.name);
  const tools = new Set(toolList);
  const toolsKey = `${o.enabled("files") ? 1 : 0}:${o.enabled("mcp") ? 1 : 0}:${[...tools].sort().join(",")}`;
  const remoteEnabled = o.enabled("remote"), pause = pauses();
  const rows: Row[] = [], files = sessionFiles(o.store);
  INDEX_ROWS.keepOnly(o.store, files);
  for (const entry of files.filter((file) => file.size <= BigInt(MAX_INDEX_FILE_BYTES)).sort(newestFirst).slice(0, MAX_INDEX_ROWS)) {
    try {
      const kept = await INDEX_ROWS.read(o.store, entry, toolsKey, async () => {
        await pause();
        o.store.pathFor(entry.sid);
        const r = readPublished(o.store.directory, entry.name, MAX_INDEX_FILE_BYTES);
        if (!r || !isDict(r.value) || r.value.id !== entry.sid) { if (r && !isDict(r.value)) tellDamaged(o.store.directory, entry); return null; }
        const row = indexRow(o.store, r.value, r.mtime, r.mtimeNs, o.enabled, tools), hasRemote = Boolean(r.value.remote_connection);
        return row && { row, hasRemote, checking: isDict(r.value.goal_check), remoteSession: hasRemote ? { id: entry.sid, remote_connection: r.value.remote_connection } : null };
      });
      if (!kept) continue;
      if (remoteEnabled && kept.hasRemote && !o.indexRemoteSummary) return null;
      // Reading marks and the connection change without a save.
      const unread = unreadMarker(o.store, entry.sid, entry.mtimeNs);
      const sidecar: Row = { ...kept.row.sidecar, unread }, row: Row = { ...kept.row, unread, sidecar };
      // Between two rounds the last answer is finished, but the run is still checking it.
      if (kept.checking && o.running?.has(entry.sid)) { Object.assign(row, { status: "running", phase: "running", sessionEnded: false, hasBackgroundWork: true }); sidecar.status = "running"; }
      if (remoteEnabled && kept.remoteSession) {
        const remote = await o.indexRemoteSummary?.(kept.remoteSession);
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
