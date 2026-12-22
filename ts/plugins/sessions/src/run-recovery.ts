import { closeSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyUtcNow, PyValueError } from "@xueness/contracts";
import { mkstemp, protectPrivateFile, readRegularBytes, replaceFile, writeAll, pyExceptionName, recordInterruptedPartial, recoverCompactTimelines, type Session, type SessionStore } from "@xueness/sessions";
import { INTERRUPTED_APPROVAL_REASON, pendingDenials } from "./public-session.ts";
import { closeToolActivity } from "./tool-activity.ts";

function pauseInterruptedRun(session: Session): void {
  const waitingApproval = pendingDenials(session).some(call => call.waiting || call.executing);
  session.status = "paused";
  session.pause_code = waitingApproval ? "approval_required" : "runtime_interrupted";
  session.pause_reason = waitingApproval ? INTERRUPTED_APPROVAL_REASON : "上次运行已中断，可以继续任务。";

  const stream = session.streaming;
  if (isDict(stream) && stream.status === "streaming") {
    stream.status = "interrupted";
    stream.interrupted = true;
    // Use the last published delta so time offline isn't counted as reasoning time.
    stream.interrupted_at = stream.updated_at ?? pyUtcNow();
    recordInterruptedPartial(session, session.active_turn_id);
  }
  closeToolActivity(session);
  recoverCompactTimelines(session);
  if (isDict(session.runtime_activity)) session.runtime_activity.phase = "interrupted";
  const turn = session.runtime_turn;
  if (isDict(turn) && turn.id === session.active_turn_id && !turn.resultType) {
    Object.assign(turn, { phase: "completing", resultType: "paused", completedAt: pyUtcNow() });
  }
  delete session.runtime_command_queue;
  delete session.active_turn_id;
}

/** The OS holds the lease for a whole run, including runs started by older hosts without a PID in the journal. */
export async function recoverInterruptedRun(store: SessionStore, sid: string, expectedTurn?: string | null) {
  const lease = await store.lease(sid);
  try {
    return await store.withJournalLock(sid, () => {
      const session = store.readJournal(sid);
      if (session.id !== sid) throw new PyValueError("session journal identity mismatch");
      const running = session.status === "running";
      // An acquired lease satisfies a "no live turn" fence. A named target must match the journal.
      if (expectedTurn != null && (!running || session.active_turn_id !== expectedTurn)) return null;
      if (running) {
        pauseInterruptedRun(session);
        store.saveLocked(session);
      }
      return { session, recovered: running };
    });
  } finally { await lease.release(); }
}

// Only signatures of journals confirmed inactive are persisted. Missing or stale entries
// take the normal locked read path. No conversation text or permission data is cached.
function journalStamp(path: string): string {
  const s = lstatSync(path, { bigint: true });
  if (!s.isFile()) throw new PyValueError("invalid journal");
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":");
}

function saveInactive(directory: string, path: string, entries: Record<string, string>): void {
  const tmp = mkstemp(directory, ".session-cache-");
  try {
    try { protectPrivateFile(tmp.fd); writeAll(tmp.fd, Buffer.from(JSON.stringify(entries))); }
    finally { closeSync(tmp.fd); }
    replaceFile(tmp.path, path);
  } catch (error) { try { unlinkSync(tmp.path); } catch { /* already replaced */ } throw error; }
}

export async function recoverInterruptedSessions(store: SessionStore, enabled: (id: string) => boolean): Promise<void> {
  if (!enabled("sessions")) return;
  const path = join(store.directory, ".inactive-journals-v1");
  let previous: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readRegularBytes(path).toString("utf8"));
    if (isDict(parsed)) previous = parsed;
  } catch { /* disposable cache */ }
  const inactive: Record<string, string> = {};
  let dirty = false;
  for (const id of store.journalIds()) {
    if (!enabled("sessions")) return;
    try {
      const file = store.pathFor(id);
      const stamp = journalStamp(file);
      if (previous[id] === stamp) { inactive[id] = stamp; continue; }
      const row = await store.load(id);
      if (!isDict(row) || row.id !== id || typeof row.status !== "string") continue;
      if (row.status !== "running") {
        if (journalStamp(file) === stamp) { inactive[id] = stamp; dirty = true; }
        continue;
      }
      if (!enabled("sessions")) return;
      await recoverInterruptedRun(store, id);
    }
    catch (error) {
      const name = pyExceptionName(error);
      if (name !== "BlockingIOError" && name !== "FileNotFoundError") {
        console.warn(`Could not recover interrupted session ${id} (${name})`);
      }
    }
  }
  if (enabled("sessions") && (dirty || Object.keys(previous).length !== Object.keys(inactive).length)) {
    try { saveInactive(store.directory, path, inactive); } catch { /* safe to rebuild next time */ }
  }
}
