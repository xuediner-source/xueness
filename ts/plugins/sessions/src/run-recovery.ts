import { isDict, pyUtcNow, PyValueError } from "@xueness/contracts";
import { pyExceptionName, recordInterruptedPartial, recoverCompactTimelines, type Session, type SessionStore } from "@xueness/sessions";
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

export async function recoverInterruptedSessions(store: SessionStore, enabled: (id: string) => boolean): Promise<void> {
  if (!enabled("sessions")) return;
  for (const { id, status } of await store.list()) {
    if (status !== "running") continue;
    if (!enabled("sessions")) return;
    try { await recoverInterruptedRun(store, String(id)); }
    catch (error) {
      const name = pyExceptionName(error);
      if (name !== "BlockingIOError" && name !== "FileNotFoundError") {
        console.warn(`Could not recover interrupted session ${id} (${name})`);
      }
    }
  }
}
