/**
 * Queue and guidance actions on the active session: cancel, withdraw (with
 * restore into the composer), send now, continue a paused queue, edit and
 * reorder. Moved unchanged out of XuenessWorkbenchContainer.
 */
import type React from "react";
import { useCallback } from "react";
import { t as tr } from "../../i18n";
import { getRunChoices, setRunChoices, type RunChoices } from "../../xuenessBridge";
import { cancelQueuedTurn, runSession, type QueuedMessage } from "../../xuenessWorkbench";
import { useQueueWithdrawals } from './useQueueWithdrawals';
import { editQueuedMessage, reorderQueuedMessages, type QueueWithdrawal } from "./queueApi";
import { reserveQueuedMessageNow, withdrawGuidance } from './steeringApi';
import { actionableTurn, canAdmitSessionFollowup, sessionFollowupProof } from './CommandReceiptRecovery';
import { launchReserved } from './startReserved';
import { trackSessionId, type SessionActivity } from "./workbenchSessionState";
import type { WorkbenchSessionData } from "./useWorkbenchSessionData";
import type { SessionRunActions } from "./useSessionRunActions";

type SessionQueueActionsInput = {
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  activity: SessionActivity;
  data: WorkbenchSessionData;
  runActions: SessionRunActions;
  commandRoot: string;
  setChoices: (choices: RunChoices) => void;
  moveTextIntoComposer: (targetSessionId: string, text: string, hasContext?: boolean, workspaceKey?: string) => void;
};

export function useSessionQueueActions({ activeId, activeIdRef, isPluginEffective, pluginEffectiveRef, activity, data, runActions, commandRoot, setChoices, moveTextIntoComposer }: SessionQueueActionsInput) {
  const { queueCancelling, setQueueCancelling, setQueueError, queueContinuingSessionsRef, setQueueContinuingSessions } = activity;
  const { mountedRef, session, sessionSnapshotRef, sessionCommands, loadActive, refreshList } = data;
  const { runPermission, runSessionRequest } = runActions;

  const handleCancelQueuedTurn = useCallback(async (queueId: string, expectedText: string, expectedRevision: number) => {
    const targetSessionId = activeId;
    if (!targetSessionId || !isPluginEffective("sessions") || queueCancelling?.sessionId === targetSessionId) return;
    setQueueCancelling({ sessionId: targetSessionId, queueId });
    setQueueError(previous => previous?.sessionId === targetSessionId ? null : previous);
    const result = await cancelQueuedTurn(targetSessionId, queueId, expectedText, sessionCommands, expectedRevision);
    // Reload even on 409: the queue item may already have been claimed, and the
    // timeline detail is the authoritative state shown after that race.
    await loadActive(targetSessionId, false);
    if (!result.ok && activeIdRef.current === targetSessionId) setQueueError({ sessionId: targetSessionId, message: result.error });
    await refreshList();
    setQueueCancelling(current => current?.sessionId === targetSessionId && current.queueId === queueId ? null : current);
  }, [activeId, queueCancelling, loadActive, refreshList, isPluginEffective, sessionCommands]);

  const restoreWithdrawal = useCallback((withdrawal: QueueWithdrawal) => {
    moveTextIntoComposer(withdrawal.sessionId, withdrawal.text, withdrawal.hasContext, withdrawal.root || 'default');
  }, [moveTextIntoComposer]);
  const queueWithdrawals = useQueueWithdrawals({ sessionId: session?.id === activeId ? activeId : null,
    root: commandRoot, enabled: isPluginEffective('sessions'), revision: session?.queue_revision,
    commands: sessionCommands, onRestore: restoreWithdrawal });
  const handleWithdrawQueuedTurn = useCallback(async (item: QueuedMessage, expectedRevision: number) => {
    await queueWithdrawals.withdraw(item.id, item.text, expectedRevision);
    if (isPluginEffective('sessions') && activeId && activeIdRef.current === activeId) {
      await loadActive(activeId, false);
      await refreshList();
    }
  }, [queueWithdrawals.withdraw, activeId, isPluginEffective, loadActive, refreshList]);

  const handleWithdrawGuidance = useCallback(async (inputId: string) => {
    const targetSessionId = activeId;
    const item = sessionSnapshotRef.current?.pending_guidance?.find(row => row.id === inputId);
    if (!targetSessionId || !item || queueCancelling?.sessionId === targetSessionId) return;
    moveTextIntoComposer(targetSessionId, item.text, item.has_context === true || item.has_attachments === true);
    setQueueCancelling({ sessionId: targetSessionId, queueId: inputId });
    setQueueError(previous => previous?.sessionId === targetSessionId ? null : previous);
    try {
      await withdrawGuidance(targetSessionId, inputId);
      await loadActive(targetSessionId, false);
      await refreshList();
    } catch (reason) {
      if (activeIdRef.current === targetSessionId) setQueueError({ sessionId: targetSessionId,
        message: reason instanceof Error ? reason.message : String(reason) });
      await loadActive(targetSessionId, false);
    } finally {
      setQueueCancelling(current => current?.sessionId === targetSessionId && current.queueId === inputId ? null : current);
    }
  }, [activeId, queueCancelling, moveTextIntoComposer, loadActive, refreshList]);

  const handleSendNowQueuedTurn = useCallback(async (queueId: string, expectedRevision: number) => {
    const targetSessionId = activeId;
    const snapshot = sessionSnapshotRef.current;
    const turnId = snapshot?.id === targetSessionId ? snapshot.active_turn_id : undefined;
    if (!targetSessionId || !turnId || !snapshot || snapshot.id !== targetSessionId
      || !isPluginEffective('sessions') || queueContinuingSessionsRef.current.has(targetSessionId)) return;
    const proof = sessionFollowupProof(snapshot), here = () => mountedRef.current && activeIdRef.current === targetSessionId;
    const sameTurn = () => here() && pluginEffectiveRef.current('sessions') && actionableTurn(sessionSnapshotRef.current) === turnId;
    trackSessionId(queueContinuingSessionsRef, setQueueContinuingSessions, targetSessionId, true);
    setQueueError(previous => previous?.sessionId === targetSessionId ? null : previous);
    let selected: RunChoices | null = null, requestId = '';
    try {
      // Confirm the settings for the new human turn before requesting a stop.
      selected = await runPermission.ensure(getRunChoices(), snapshot.permission_mode);
      if (!selected || !here() || !pluginEffectiveRef.current('sessions')) return;
      setRunChoices(selected);
      setChoices(selected);
      // The turn to be replaced is often this page's own command, still without its answer: it does not stand in the way.
      const reservation = await reserveQueuedMessageNow(targetSessionId, queueId, turnId, expectedRevision, () => canAdmitSessionFollowup(sessionCommands, targetSessionId, proof, sameTurn));
      if (!reservation.ok) throw new Error(reservation.error);
      requestId = reservation.value.request_id;
      await loadActive(targetSessionId, false);
    } catch (reason) {
      if (here()) setQueueError({ sessionId: targetSessionId, message: reason instanceof Error ? reason.message : String(reason) });
      if (!requestId && here()) await loadActive(targetSessionId, false);
    } finally {
      if (!requestId) trackSessionId(queueContinuingSessionsRef, setQueueContinuingSessions, targetSessionId, false);
    }
    // Not awaited: it lasts as long as the new turn, and the queue is free again as soon as that has started.
    if (selected && requestId) void launchReserved({ sessionId: targetSessionId, queueId, requestId, choices: selected, here }, activity, data);
  }, [activeId, isPluginEffective, runPermission.ensure, activity, data, loadActive, sessionCommands]);

  const handleContinueQueuedMessages = useCallback(async () => {
    const targetSessionId = activeId;
    if (!targetSessionId || session?.id !== targetSessionId || session.status === "running" || session.streaming?.status === "streaming"
      || !(session.queued_messages ?? []).some(item => item.status === "paused")
      || !isPluginEffective("sessions") || queueContinuingSessionsRef.current.has(targetSessionId)) return;
    queueContinuingSessionsRef.current.add(targetSessionId);
    setQueueContinuingSessions(new Set(queueContinuingSessionsRef.current));
    setQueueError(previous => previous?.sessionId === targetSessionId ? null : previous);
    try {
      const continued = await runSessionRequest(targetSessionId, selected => runSession(targetSessionId, selected, { continueQueue: true }, sessionCommands));
      if (!continued.ok) {
        if (activeIdRef.current === targetSessionId) setQueueError({ sessionId: targetSessionId, message: continued.error ?? tr("运行失败，请检查服务器配置与任务状态") });
      } else {
        await refreshList();
      }
      await loadActive(targetSessionId, false);
    } finally {
      queueContinuingSessionsRef.current.delete(targetSessionId);
      setQueueContinuingSessions(new Set(queueContinuingSessionsRef.current));
    }
  }, [activeId, session, isPluginEffective, runSessionRequest, refreshList, loadActive, sessionCommands]);

  const handleEditQueuedMessage = useCallback(async (queueId: string, text: string, expectedText: string, expectedRevision: number) => {
    const target = activeId;
    if (!target || !isPluginEffective("sessions")) throw new Error(tr("会话不可用"));
    try { await editQueuedMessage(target, queueId, text, expectedText, sessionCommands, expectedRevision); }
    finally { await loadActive(target, false); }
  }, [activeId, isPluginEffective, loadActive, sessionCommands]);

  const handleReorderQueuedMessages = useCallback(async (ids: string[], expectedIds: string[], expectedRevision: number) => {
    const target = activeId;
    if (!target || !isPluginEffective('sessions')) throw new Error(tr('会话不可用'));
    try { await reorderQueuedMessages(target, ids, expectedIds, sessionCommands, expectedRevision); }
    finally { await loadActive(target, false); }
  }, [activeId, isPluginEffective, loadActive, sessionCommands]);

  return {
    queueWithdrawals, handleCancelQueuedTurn, handleWithdrawQueuedTurn, handleWithdrawGuidance, handleSendNowQueuedTurn,
    handleContinueQueuedMessages, handleEditQueuedMessage, handleReorderQueuedMessages,
  };
}

export type SessionQueueActions = ReturnType<typeof useSessionQueueActions>;
