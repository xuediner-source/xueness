/**
 * Nested sub-sessions (`sessions.sub_sessions`). A sub-session is an ordinary
 * session in the main store that names its parent in `sub_session_of`; it is
 * not a subagent child (`parent` / `delegation` stay unset), so auto-titles,
 * memory and every other session feature keep working. One level only.
 *
 * The parent keeps a small sidecar, `<stateDir>/sub-sessions/<parentId>.json`:
 * one row per child, written when the child is created and when a child run
 * starts or ends (its status, and a report: the final answer cut to 400
 * characters). The parent's next model request carries un-notified reports
 * once (see sub-session-agent.ts). An opted-in idle parent can run on receipt.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyLen, pyStrip, pyUtcNow, PyValueError, uuid4Hex } from "@xueness/contracts";
import { isLink, type Session, type SessionStore } from "@xueness/sessions";

export const SUB_SESSION_TOOL = "start_sub_session";
export const SUB_SESSION_REPORT_SOURCE = "sub_session_report";
/** Report excerpts and stored briefs are cut to this many characters. */
export const SUB_SESSION_TEXT_MAX = 400;
const MAX_CHILDREN = 100;
const SID = /^[0-9a-f]{32}$/;
export type SubSessionOrigin = "user" | "model";
export interface SubSessionLink { parentId: string; createdAt: string; origin: SubSessionOrigin }
export interface SubSessionReport { at: string; text: string; ok: boolean; continuationClaimed?: boolean }
export interface SubSessionReceipt { parentId: string; childId: string; at: string; root: string }
export interface SubSessionChild { id: string; title: string; brief: string; origin: SubSessionOrigin; createdAt: string; status: string; report?: SubSessionReport; notified?: boolean }
export interface SubSessionRequest { brief: string; title?: string; origin: SubSessionOrigin }

export function clipText(value: unknown, max: number): string {
  const chars = Array.from(typeof value === "string" ? value.trim() : "");
  return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("") + "…";
}
const firstLine = (text: string): string => clipText(text.split(/\r?\n/).find((line) => line.trim()) ?? "", 80);

/** The validated `sub_session_of` link of a session, or null for every other session. */
export function subSessionLink(session: unknown): SubSessionLink | null {
  const link = isDict(session) ? session.sub_session_of : null;
  if (!isDict(link) || typeof link.parentId !== "string" || !SID.test(link.parentId)) return null;
  return { parentId: link.parentId, createdAt: typeof link.createdAt === "string" ? link.createdAt : "", origin: link.origin === "model" ? "model" : "user" };
}

/** Why `parent` cannot take a sub-session, or null. One level only; subagent children and remote sessions take none. */
export function subSessionParentIssue(parent: Session): string | null {
  if (subSessionLink(parent)) return "a sub-session cannot start sub-sessions (one level only)";
  if (parent.parent || parent.delegation) return "a subagent child cannot start sub-sessions";
  if (parent.remote_connection) return "a remote session cannot start sub-sessions";
  return null;
}

const directory = (stateDir: string): string => join(stateDir, "sub-sessions");
export function subSessionsPath(stateDir: string, parentId: string): string {
  if (!SID.test(parentId)) throw new PyValueError("invalid session id");
  return join(directory(stateDir), `${parentId}.json`);
}

function childRow(value: unknown): SubSessionChild | null {
  if (!isDict(value) || typeof value.id !== "string" || !SID.test(value.id)) return null;
  const row: SubSessionChild = { id: value.id, title: clipText(value.title, 120), brief: clipText(value.brief, SUB_SESSION_TEXT_MAX),
    origin: value.origin === "model" ? "model" : "user", createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    status: typeof value.status === "string" && /^[a-z_]{1,40}$/.test(value.status) ? value.status : "unknown" };
  const report = value.report;
  if (isDict(report) && typeof report.at === "string") row.report = { at: report.at, text: clipText(report.text, SUB_SESSION_TEXT_MAX), ok: report.ok === true,
    ...(report.continuationClaimed === true ? { continuationClaimed: true } : {}) };
  if (value.notified === true) row.notified = true;
  return row;
}

/** The parent's sidecar rows in creation order; a missing or unreadable sidecar has none. */
export function readSubSessions(stateDir: string, parentId: string): SubSessionChild[] {
  const path = subSessionsPath(stateDir, parentId);
  if (isLink(directory(stateDir)) || isLink(path)) return [];
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); } catch { return []; }
  return isDict(raw) && Array.isArray(raw.children) ? raw.children.map(childRow).filter((row): row is SubSessionChild => row !== null) : [];
}

/** Read, change and atomically republish one parent's sidecar (synchronous, so one process never interleaves). */
function updateSubSessions(stateDir: string, parentId: string, change: (children: SubSessionChild[]) => boolean): boolean {
  const children = readSubSessions(stateDir, parentId);
  if (!change(children)) return false;
  const path = subSessionsPath(stateDir, parentId), dir = directory(stateDir);
  if (isLink(stateDir) || isLink(dir) || isLink(path)) throw new PyValueError("sub-session record must not be a link");
  mkdirSync(dir, { recursive: true });
  const temp = `${path}.${uuid4Hex()}.tmp`;
  writeFileSync(temp, JSON.stringify({ children: children.slice(-MAX_CHILDREN) }, null, 2), "utf8");
  renameSync(temp, path);
  return true;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter((part) => isDict(part) && part.type === "text" && typeof part.text === "string").map((part) => (part as { text: string }).text).join("\n") : "";
}

/** The run's outcome for the parent: its status and the final assistant answer, cut to 400 characters. */
export function finalReport(session: Session): SubSessionReport {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  let text = "";
  for (let index = messages.length - 1; index >= 0 && !text.trim(); index -= 1) {
    const message = messages[index];
    if (isDict(message) && message.role === "assistant") text = textOf(message.content);
  }
  return { at: pyUtcNow(), text: clipText(text, SUB_SESSION_TEXT_MAX), ok: ["completed", "needs_review"].includes(String(session.status)) };
}

/**
 * A sub-session run started (`running`) or ended (its status and a fresh,
 * un-notified report). Advisory: a failed sidecar write never fails the run.
 */
export function recordSubSessionRun(stateDir: string, session: Session | null, ended: boolean): SubSessionReceipt | null {
  const link = session ? subSessionLink(session) : null;
  if (!session || !link || typeof session.id !== "string" || !SID.test(session.id)) return null;
  const id = session.id;
  try {
    const report = ended ? finalReport(session) : null;
    updateSubSessions(stateDir, link.parentId, (children) => {
      let row = children.find((child) => child.id === id);
      if (!row) children.push(row = { id, title: "", brief: clipText(session.task, SUB_SESSION_TEXT_MAX), origin: link.origin, createdAt: link.createdAt, status: "pending" });
      const title = typeof session.title === "string" && session.title.trim() ? session.title : String(session.task ?? "");
      row.title = clipText(title, 120) || row.title;
      row.status = ended ? String(session.status ?? "unknown") : "running";
      if (report) { row.report = report; row.notified = false; }
      return true;
    });
    return report ? { parentId: link.parentId, childId: id, at: report.at, root: String(session.root) } : null;
  } catch { return null; /* The child's journal remains the record. */ }
}

/** Claim a single automatic start. Delivery is stamped separately by prepareRequest. */
export function claimSubSessionContinuation(stateDir: string, receipt: SubSessionReceipt): boolean {
  return updateSubSessions(stateDir, receipt.parentId, children => {
    const row = children.find(child => child.id === receipt.childId);
    if (!row?.report || row.report.at !== receipt.at || row.notified || row.report.continuationClaimed) return false;
    row.report.continuationClaimed = true;
    return true;
  });
}

/** Reports the parent has not been told about yet. */
export function pendingSubSessionReports(stateDir: string, parentId: string): SubSessionChild[] {
  return readSubSessions(stateDir, parentId).filter((child) => child.report && child.notified !== true);
}

/** Stamp exactly these reports (child id and report time) as delivered; a newer report stays pending. */
export function markSubSessionsNotified(stateDir: string, parentId: string, reports: readonly SubSessionChild[]): void {
  const delivered = new Set(reports.map((child) => `${child.id}@${child.report?.at ?? ""}`));
  updateSubSessions(stateDir, parentId, (children) => {
    let changed = false;
    for (const child of children) if (child.report && child.notified !== true && delivered.has(`${child.id}@${child.report.at}`)) { child.notified = true; changed = true; }
    return changed;
  });
}

const INHERITED_MODES = new Set(["build", "edit", "plan", "guarded"]);
/**
 * Link a freshly created session to its parent and record it in the sidecar.
 * The child runs in the parent's workspace on the parent's model and
 * permission mode; full access is never inherited (it belongs to the session
 * it was granted for), so a yolo parent gives a build child.
 */
export async function linkSubSession(store: SessionStore, stateDir: string, parent: Session, child: Session, request: SubSessionRequest): Promise<Session> {
  const parentId = String(parent.id), createdAt = pyUtcNow(), title = clipText(request.title ?? "", 80);
  child.sub_session_of = { parentId, createdAt, origin: request.origin };
  if (title) child.title = title;
  const selection = parent.model_selection;
  if (!isDict(child.model_selection) && isDict(selection)) {
    child.model_selection = Object.fromEntries(["provider_id", "model", "reasoning_effort"].filter((key) => typeof selection[key] === "string" || selection[key] === null).map((key) => [key, selection[key]]));
  }
  child.permission_mode = INHERITED_MODES.has(String(parent.permission_mode)) ? parent.permission_mode : "build";
  await store.save(child);
  updateSubSessions(stateDir, parentId, (children) => {
    children.push({ id: String(child.id), title: title || firstLine(request.brief), brief: clipText(request.brief, SUB_SESSION_TEXT_MAX), origin: request.origin, createdAt, status: String(child.status ?? "pending") });
    return true;
  });
  return child;
}

/** Create a sub-session of `parent` without running it (the model tool's path). */
export async function createSubSession(store: SessionStore, stateDir: string, parent: Session, request: SubSessionRequest): Promise<Session> {
  const issue = subSessionParentIssue(parent);
  if (issue) throw new PyValueError(issue);
  const brief = pyStrip(request.brief);
  if (!brief || pyLen(brief) > 5000) throw new PyValueError("brief must be 1..5000 characters");
  const child = await store.new(brief, String(parent.root));
  return linkSubSession(store, stateDir, parent, child, { ...request, brief });
}
