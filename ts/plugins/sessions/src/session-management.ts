import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyDecodeUtf8, pyGet, pyJsonLoads, PyKeyError, pyLen, pySlice, pyStrip, pyUtcIsoformat, pyUtcNow, PyValueError } from "@xueness/contracts";
import { isLink, isPyKeyError, isPyOSError, isPyValueError, LISTED_TASK_CHARS, readRegularBytes, type Session, type SessionStore } from "@xueness/sessions";
import { pauses, RowCache, sessionFiles, type SessionFile } from "./session-rows.ts";
import { subSessionLink } from "./sub-sessions.ts";
type Dict = Record<string, unknown>;
export const isoTimestamp = pyUtcNow;
const fileTimestamp = (path: string): string => {
  const s = statSync(path), seconds = s.mtimeMs / 1000, whole = Math.floor(seconds);
  return pyUtcIsoformat(BigInt(whole) * 1000000n + BigInt(Math.round((seconds - whole) * 1000000)));
};
export function validateTitle(value: unknown): string {
  if (typeof value !== "string") throw new PyValueError("title must be 1..120 characters");
  const title = pyStrip(value);
  if (!title || pyLen(title) > 120 || /[\x00-\x1f\x7f]/.test(title)) throw new PyValueError("title must be 1..120 printable characters");
  return title;
}
export async function renameSession(store: SessionStore, sid: string, title: string): Promise<Session> {
  return store.update(sid, (session) => {
    const previous = session.title || session.task;
    if (previous !== title) {
      const history = (session.management_history ??= []) as Dict[];
      history.push({ action: "renamed", at: isoTimestamp(), previous_title: previous, title });
    }
    const changed = session.title !== title || session.title_source !== "manual";
    if (changed) { session.title = title; session.title_source = "manual"; }
    return changed;
  });
}
export async function pinSession(store: SessionStore, sid: string, pinned: boolean): Promise<Session> {
  return store.update(sid, (session) => {
    session.pinned = pinned;
    ((session.management_history ??= []) as Dict[]).push({ action: pinned ? "pinned" : "unpinned", at: isoTimestamp() });
    return true;
  });
}
/** A list shows the beginning; the whole first message is in the conversation. */
const listedTask = (task: unknown): unknown => typeof task === "string" ? pySlice(task, LISTED_TASK_CHARS) : task;
const SUMMARIES = new RowCache("summaries");
/** The list row of one conversation, read only when its file is new; `null` when it cannot be listed. */
export async function sessionSummary(store: SessionStore, file: SessionFile, pause: () => Promise<void>): Promise<Dict | null> {
  try {
    return await SUMMARIES.read(store, file, "", async () => {
      await pause();
      const session = await store.load(file.sid);
      if (!isDict(session) || pyGet(session, "id") !== file.sid) return null;
      for (const key of ["task", "status"]) if (!Object.hasOwn(session, key)) throw new PyKeyError(`'${key}'`);
      const updatedAt = fileTimestamp(join(store.directory, file.name));
      // `plugin`: the plugin that started this chat (its `plugin_refs` key), so its own interface can list it apart.
      const refs = isDict(session.plugin_refs) ? Object.keys(session.plugin_refs).filter((key) => /^[a-z][a-z0-9_]{0,40}$/.test(key)) : [];
      return {
        id: session.id, task: listedTask(session.task), status: session.status,
        title: session.title || listedTask(session.task), pinned: session.pinned === true, root: session.root ?? "",
        updatedAt, plugin: refs[0] ?? null, parentSessionId: subSessionLink(session)?.parentId ?? null,
      };
    });
  } catch (error) {
    if (isPyOSError(error) || isPyValueError(error) || isPyKeyError(error)) return null;
    throw error;
  }
}
export const knownSummary = (store: SessionStore, file: SessionFile): Dict | undefined => SUMMARIES.known(store, file);
export async function listSummaries(store: SessionStore): Promise<Dict[]> {
  const files = sessionFiles(store), pause = pauses(), result: Dict[] = [];
  SUMMARIES.keepOnly(store, files);
  for (const file of files) {
    const row = await sessionSummary(store, file, pause);
    if (row) result.push({ ...row });
  }
  return result;
}
/** The newest ones for the list; `total` counts all there are. */
export const ARCHIVE_PAGE = 200;
export function archivedCount(store: SessionStore): number {
  const dir = join(store.directory, "deleted-sessions");
  return isLink(dir) || !existsSync(dir) ? 0 : readdirSync(dir).filter((n) => /^[a-f0-9]{32}\.json$/.test(n)).length;
}
export function listArchived(store: SessionStore): Dict[] {
  const dir = join(store.directory, "deleted-sessions");
  if (isLink(dir) || !existsSync(dir)) return [];
  const result: Dict[] = [];
  for (const name of readdirSync(dir).sort().filter((n) => /^[a-f0-9]{32}\.json$/.test(n))) {
    const path = join(dir, name); if (isLink(path)) continue;
    try {
      const raw = readRegularBytes(path), session = pyJsonLoads(pyDecodeUtf8(raw));
      if (!isDict(session) || session.id !== name.slice(0, -5)) continue;
      let archivedAt: unknown = null;
      for (const item of (session.management_history || []) as unknown[]) if (isDict(item) && item.action === "deleted" && typeof item.at === "string") archivedAt = item.at;
      archivedAt ??= fileTimestamp(path);
      result.push({ id: session.id, task: listedTask(session.task) ?? "", title: session.title || listedTask(session.task) || "", archivedAt, revision: createHash("sha256").update(raw).digest("hex") });
    } catch { /* Untrusted archive entries are omitted. */ }
  }
  return result.sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt))).slice(0, ARCHIVE_PAGE);
}
