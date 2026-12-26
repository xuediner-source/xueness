// sessions.command_ack: reload recovery queries original receipts; it never resends.
import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../i18n';
import type { SessionCommandClient } from './commandClient';
import { validateCreateCommandResult } from './commandReceipt';
import { loadQuestion, answerQuestion, answerQuestionCards } from './questionApi';
import type { QuestionTransport } from './PendingQuestion';
import { matchesFollowupPending, type FollowupProof, type PendingCommandReference } from './commandLedger';
import type { WorkbenchSession } from '../../xuenessWorkbench';
import { hasUnconfirmedLocalGuidance } from './steeringApi';
import { startSessionPolling } from './SessionPolling';

export function canAdmitSessionMutation(commands: SessionCommandClient, sessionId: string | null, enabled: () => boolean): boolean {
  return enabled() && commands.isEffective() && !commands.recoveryStorageError()
    && !commands.pendingCommands().some(row => row.sessionId === sessionId);
}
/** The turn a command can name: the active one, or the one whose result the run is still checking. */
export function actionableTurn(session: Pick<WorkbenchSession,'active_turn_id'|'settling_turn_id'> | null | undefined): string | null {
  return session?.active_turn_id || session?.settling_turn_id || null;
}
export function sessionFollowupProof(session: Pick<WorkbenchSession,'id'|'status'|'active_turn_id'|'settling_turn_id'|'active_run_command_id'> | null | undefined): FollowupProof | undefined {
  const turn = actionableTurn(session);
  if (session?.status !== 'running' || !turn || !session.active_run_command_id) return undefined;
  return {sessionId:session.id, runCommandId:session.active_run_command_id, expectedTurnId:turn};
}
/** This exception certifies an active run, without settling or resending its receipt. */
export function canAdmitSessionFollowup(commands: SessionCommandClient, sessionId: string, proof: FollowupProof | undefined, current: () => boolean): boolean {
  return current() && commands.isEffective() && !commands.recoveryStorageError() && !hasUnconfirmedLocalGuidance(sessionId)
    && (proof?.sessionId === sessionId ? matchesFollowupPending(commands.pendingCommands(),proof)
      : !commands.pendingCommands().some(row=>row.sessionId===sessionId));
}
export function receiptGuardedQuestionTransport(commands: SessionCommandClient, enabled: () => boolean): QuestionTransport {
  return { load: loadQuestion,
    answer: (id, question, answer, current) => answerQuestion(id, question, answer, () => current?.() !== false && canAdmitSessionMutation(commands, id, enabled)),
    answerCards: (id, question, answers, current) => answerQuestionCards(id, question, answers, () => current?.() !== false && canAdmitSessionMutation(commands, id, enabled)) };
}
export async function queryOriginalPaneReceipts(commands: SessionCommandClient, rows: readonly PendingCommandReference[], current: () => boolean): Promise<string[]> {
  const created: string[] = [];
  for (const row of rows) {
    if (!current() || !commands.isEffective()) return created;
    const ack = row.sessionId === null ? await commands.queryCreate(row.commandId) : await commands.query(row.sessionId, row.commandId);
    if (!current()) return created;
    if (row.type === 'create_session' && ack !== 'unknown') {
      const status = ack.status === 'duplicate' ? ack.originalStatus : ack.status;
      if (status === 'accepted' || status === 'noop') created.push(validateCreateCommandResult(ack.result, row.commandId));
    }
  }
  return created;
}
/** The receipt is written a moment after the session settles, so a quiet read may come just too early. */
const QUIET_CHECKS = 5, QUIET_CHECK_MS = 1200, OFFLINE_CHECK_MS = 2500;
export function CommandReceiptRecovery({ commands, enabled, sessionId, liveRunCommandId, autoCheck = false, onRefresh, onOpenSession }: {
  commands: SessionCommandClient; enabled: boolean; sessionId?: string | null;
  /** The command the server says it is running now: after a reload its receipt is open, not lost. */
  liveRunCommandId?: string | null;
  /** The owning session is idle, so its lost receipts may be read once without a click. */
  autoCheck?: boolean;
  onRefresh?: () => Promise<unknown>; onOpenSession?: (id: string) => void;
}) {
  const live = useRef({ commands, enabled, generation: 0 });
  const generation = live.current.generation + (live.current.commands !== commands || live.current.enabled !== enabled ? 1 : 0);
  live.current = { commands, enabled, generation };
  const mounted = useRef(true);
  const current = () => mounted.current && live.current.enabled && live.current.commands === commands && live.current.generation === generation;
  const [, redraw] = useState(0); const [busy, setBusy] = useState(false); const lock = useRef(false);
  const [message, setMessage] = useState(''); const [created, setCreated] = useState<string[]>([]);
  const autoChecked = useRef(''); const [undecided, setUndecided] = useState('');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setBusy(false); lock.current = false; autoChecked.current = ''; if (!enabled) return;
    // Local ledger observation only, never a network poll. Also observes lazy-client hydration.
    return startSessionPolling({ refresh: async () => { redraw(value => value + 1); }, isOnline: () => true });
  }, [commands, enabled, generation]);
  // A request this page is still awaiting is progress, not a lost receipt: a run
  // answers when its turn settles. Only receipts without a live request need recovery.
  const rows = commands.pendingCommands().filter(row => (sessionId === undefined || row.sessionId === sessionId || row.sessionId === null)
    && !commands.isInFlight?.(row.sessionId, row.commandId) && !(row.type === 'run' && !!liveRunCommandId && row.commandId === liveRunCommandId));
  const storageError = commands.recoveryStorageError();
  const storageWarning = commands.recoveryStorageWarning();
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keyOf = (targets: readonly PendingCommandReference[]) => targets.map(row => row.commandId).join('\n');
  const giveUp = (targets: readonly PendingCommandReference[]) => { if (mounted.current) setUndecided(keyOf(targets)); };
  useEffect(() => () => clearTimeout(retry.current), []);
  const check = (targets: readonly PendingCommandReference[], quiet: boolean, left = 0) => {
    if (!current() || lock.current) { if (quiet) giveUp(targets); return; }
    clearTimeout(retry.current);
    lock.current = true; setBusy(true); if (!quiet) setMessage('');
    void queryOriginalPaneReceipts(commands, targets, current).then(async ids => {
      if (!current()) return;
      setCreated(previous => [...new Set([...previous, ...ids])]);
      const pending = commands.pendingCommands();
      const unresolved = targets.some(row => pending.some(item => item.commandId === row.commandId));
      if (!quiet) setMessage(tr(unresolved ? '命令结果仍未确认，请勿重复提交。' : '命令结果已确认，请检查最新会话状态。'));
      if (!quiet || !unresolved) await onRefresh?.();
      else if (left > 0) retry.current = setTimeout(() => check(targets, true, left - 1), QUIET_CHECK_MS);
      else giveUp(targets);
    }).catch(error => {
      if (!current()) return;
      // Nobody answers at the moment, for example while the program starts again: that says nothing about the command, so ask again.
      if (quiet && error instanceof TypeError) { retry.current = setTimeout(() => check(targets, true, left), OFFLINE_CHECK_MS); return; }
      if (quiet) giveUp(targets); else setMessage(error instanceof Error ? error.message : String(error));
    })
      .finally(() => { lock.current = false; if (current()) { setBusy(false); redraw(value => value + 1); } });
  };
  // A few exact reads per idle transition (for example after a reload during a run);
  // it never resends. Receipts that stay unresolved keep the manual check.
  const autoKey = enabled && autoCheck && !storageError && rows.length ? keyOf(rows) : '';
  useEffect(() => { if (!autoCheck) { autoChecked.current = ''; setUndecided(''); } }, [autoCheck]);
  useEffect(() => {
    if (!autoKey || autoChecked.current === autoKey) return;
    autoChecked.current = autoKey;
    check(rows, true, QUIET_CHECKS);
  }, [autoKey, generation]);
  // The quiet reads usually settle it within a second; the notice is for receipts they could not settle.
  const open = autoKey && undecided !== autoKey ? [] : rows;
  if (!enabled || (!open.length && !message && !created.length && !storageError && !storageWarning)) return null;
  return <section className="xn-command-recovery" data-testid="command-receipt-recovery">
    {storageError && <p role="alert">{storageError}</p>}
    {storageWarning && <p role="status">{storageWarning}</p>}
    {!!open.length && <><p role="status" className="xn-command-recovery__pending">{tr('命令结果仍未确认，请勿重复提交。')}</p>
      <button type="button" disabled={busy || !!storageError} onClick={() => check(rows, false)}>{tr('检查未确认的命令')}</button></>}
    {message && <p role="status">{message}</p>}
    {onOpenSession && created.map(id => <button key={id} type="button" className="xn-command-recovery__open" onClick={() => { if (current()) onOpenSession(id); }}>{tr('打开已确认创建的会话')}</button>)}
  </section>;
}
