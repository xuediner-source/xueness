/**
 * Sub-session HTTP (`sessions.sub_sessions`): the parent's child list for its
 * cards, and the `parent_session_id` check of `POST /api/sessions`.
 */
import { existsSync } from "node:fs";
import { isDict } from "@xueness/contracts";
import { pyExceptionName, type Session } from "@xueness/sessions";
import type { SessionReply, SessionsApiOptions } from "./http-api.ts";
import { readPublished } from "./published-read.ts";
import { clipText, readSubSessions, subSessionParentIssue, type SubSessionChild } from "./sub-sessions.ts";

type Row = Record<string, unknown>;
export const SUB_SESSION_ROUTES = ["GET /api/sessions/:id/sub-sessions"];
const SID = /^[0-9a-f]{32}$/;
const owns = (_method: string, p: readonly string[]): boolean => p.length === 4 && p[0] === "api" && p[1] === "sessions" && SID.test(p[2]!) && p[3] === "sub-sessions";

/** The parent named by `parent_session_id`, a refusal, or null when the request names none. */
export async function requestedSubSessionParent(o: SessionsApiOptions, data: Row): Promise<Session | SessionReply | null> {
  const id = data.parent_session_id;
  if (id === undefined || id === null) return null;
  if (typeof id !== "string" || !SID.test(id)) return [400, { error: "parent_session_id must be a session id" }];
  if (Object.hasOwn(data, "prepared_token")) return [400, { error: "a sub-session starts from a plain brief" }];
  let parent: Session;
  try { parent = await o.store.load(id); }
  catch (error) { return pyExceptionName(error) === "TimeoutError" ? [409, { error: "session is in use by another process" }] : [404, { error: "parent session not found" }]; }
  const issue = subSessionParentIssue(parent);
  return issue ? [400, { error: issue, code: "sub_session_refused" }] : parent;
}

/** A sidecar row with the child's current title and status, read without recovery or locks. */
function liveChild(o: SessionsApiOptions, child: SubSessionChild): Row {
  const journal = readPublished(o.store.directory, `${child.id}.json`, 4 * 1024 * 1024)?.value;
  const live = isDict(journal) && journal.id === child.id ? journal : null;
  const title = live ? clipText(typeof live.title === "string" && live.title.trim() ? live.title : live.task, 120) : "";
  const status = o.running?.has(child.id) ? "running" : live && typeof live.status === "string" ? live.status : child.status;
  return { id: child.id, title: title || child.title, brief: child.brief, origin: child.origin, createdAt: child.createdAt, status,
    report: child.report ?? null, notified: child.notified === true, available: live !== null || existsSync(o.store.pathFor(child.id)) };
}

export function createSubSessionsApi(o: SessionsApiOptions) {
  return { routes: SUB_SESSION_ROUTES, owns,
    async dispatch(method: string, p: string[]): Promise<SessionReply | null> {
      if (!owns(method, p)) return null;
      if (!o.enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions", code: "plugin_disabled" }];
      if (method !== "GET") return [405, { error: "method not allowed" }];
      const sid = p[2]!;
      try {
        if (!existsSync(o.store.pathFor(sid))) return [404, { error: "session not found" }];
        return [200, { parentId: sid, children: readSubSessions(o.stateDir, sid).map((child) => liveChild(o, child)) }];
      } catch { return [500, { error: "cannot read sub-sessions" }]; }
    } };
}
