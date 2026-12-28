/**
 * "Send now": the old turn has been asked to stop; once it is over, the reserved message starts the next one. The queue's
 * own button, a follow-up sent at once and live voice all end up here.
 */
import { t as tr } from '../../i18n';
import type { RunChoices } from '../../xuenessBridge';
import { loadSession, runSession } from '../../xuenessWorkbench';
import { SETTLE_MS, waitUntil } from './afterTurn';
import type { SessionCommandClient } from './commandClient';
import { trackSessionId, type SessionActivity } from './workbenchSessionState';
import type { WorkbenchSessionData } from './useWorkbenchSessionData';

const STOP_MS = 180_000, LOOK_MS = 250, RETRY_MS = 300, TRIES = 12;
const pause = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms); });

export interface ReservedStart {
  sessionId: string; queueId: string; requestId: string; choices: RunChoices; commands: SessionCommandClient;
  /** The conversation is still the one on the page. */
  here(): boolean;
  /** The old turn is over and the message is about to start. */
  onStart?(): void;
}

/** Resolves when the new turn is over, or at once when the page has moved on; the message then stays in the queue. */
export async function startReserved({ sessionId, queueId, requestId, choices, commands, here, onStart }: ReservedStart): Promise<void> {
  const usable = (): boolean => { if (!commands.isEffective()) throw new Error('Session commands are no longer enabled'); return here(); };
  const deadline = Date.now() + STOP_MS;
  for (;;) {
    if (!usable()) return;
    const latest = await loadSession(sessionId);
    if (!latest.ok) throw new Error(latest.error);
    if (latest.value.status !== 'running' && !latest.value.active_turn_id && latest.value.streaming?.status !== 'streaming') break;
    if (Date.now() >= deadline) throw new Error(tr('正在等待当前轮停止。保留的立即发送消息可在队列中查看。'));
    await pause(LOOK_MS);
  }
  // The stopped turn is often this page's own request; its answer arrives a moment after the turn is over.
  await waitUntil(() => !commands.pendingCommands().some(row => row.sessionId === sessionId && commands.isInFlight(sessionId, row.commandId)), here, SETTLE_MS);
  if (!usable()) return;
  onStart?.();
  // A completed core turn can be visible before the route releases its lease. Retry only that boundary conflict; the
  // durable receipt makes each retry refer to the same reserved user message.
  let lastError = '';
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    if (!usable()) return;
    const result = await runSession(sessionId, choices, { continueQueue: true, promotionRequestId: requestId }, commands);
    if (result.ok) return;
    lastError = result.error;
    if (!commands.isEffective()) throw new Error('Session commands are no longer enabled');
    const latest = await loadSession(sessionId);
    if (latest.ok && (latest.value.current_queue_item_id === queueId
      || latest.value.queued_messages?.some(item => item.id === queueId && ['claimed', 'settled'].includes(item.promotion?.state ?? '')))) return;
    if (!/already in progress|in use by another process/iu.test(result.error)) break;
    await pause(RETRY_MS);
  }
  throw new Error(lastError || tr('立即发送未能启动，请刷新队列后重试。'));
}

/** The same from the workbench: marks the session as running, keeps the page current, and says what went wrong. */
export async function launchReserved(input: Omit<ReservedStart, 'commands' | 'onStart'>, activity: SessionActivity, data: WorkbenchSessionData): Promise<void> {
  const { sessionId, here } = input, { mountedRef, sessionCommands, loadActive, refreshList } = data;
  const mark = (on: boolean): void => {
    trackSessionId(activity.runRequestSessionsRef, activity.setRunRequestSessions, sessionId, on);
    trackSessionId(activity.executingSessionsRef, activity.setExecutingSessions, sessionId, on);
  };
  // Until the old turn is over the conversation takes no other message for "now"; once the new one runs it does again.
  const waiting = (on: boolean): void => trackSessionId(activity.queueContinuingSessionsRef, activity.setQueueContinuingSessions, sessionId, on);
  let started = false;
  waiting(true);
  try {
    await startReserved({ ...input, commands: sessionCommands, onStart: () => { started = true; mark(true); waiting(false); } });
    if (here()) { await loadActive(sessionId, false); await refreshList(); }
  } catch (reason) {
    if (here()) activity.setQueueError({ sessionId, message: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    if (started) mark(false);
    waiting(false);
    if (mountedRef.current && here()) await loadActive(sessionId, false);
  }
}
