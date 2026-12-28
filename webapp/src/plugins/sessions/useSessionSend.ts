/**
 * Composer submissions for the primary pane: a follow-up in the active
 * session (send, guide the current turn, queue, start now, or `/compact`) and
 * the hero composer's create-and-run. Moved unchanged out of
 * XuenessWorkbenchContainer.
 */
import type React from "react";
import { useCallback } from "react";
import { t as tr } from "../../i18n";
import { getRunChoices, setRunChoices, type RunChoices } from "../../xuenessBridge";
import { prepareComposer, type ComposerInput } from "../../xuenessComposer";
import { createSession, queueTurn, sendTurn } from "../../xuenessWorkbench";
import { openContextCommand } from "../context_lens/commands";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import { DeliveryUnconfirmedError } from './submissionTransport';
import { guideCurrentTurn, reserveQueuedMessageNow } from './steeringApi';
import type { InputDelivery } from './CurrentTurnInput';
import { actionableTurn, canAdmitSessionFollowup, queryOriginalPaneReceipts, sessionFollowupProof } from './CommandReceiptRecovery';
import { manualCompactNotice, parseCompactCommand, requestManualCompact } from './manualCompact';
import { launchReserved } from './startReserved';
import { NOTICE_MS, SETTLE_MS, followupMessage, turnEndedMeanwhile, waitUntil } from './afterTurn';
import { trackSessionId, type SessionActivity } from "./workbenchSessionState";
import type { WorkbenchSessionData } from "./useWorkbenchSessionData";
import type { SessionRunActions } from "./useSessionRunActions";

type SessionSendInput = {
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  setActiveId: (id: string | null) => void;
  setPanel: (panel: WorkbenchPanel) => void;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  activity: SessionActivity;
  data: WorkbenchSessionData;
  runActions: SessionRunActions;
  draftRoot: string | undefined;
  catalogRoot: string | null;
  isolatedWorkspace: boolean;
  setChoices: (choices: RunChoices) => void;
  loadedSessionChoices: React.MutableRefObject<string | null>;
  /** Lets a split pane adopt the session the hero composer just created. */
  paneCreationRef: React.MutableRefObject<((sessionId: string) => void) | null>;
};

export function useSessionSend({ activeId, activeIdRef, setActiveId, setPanel, isPluginEffective, pluginEffectiveRef, activity, data, runActions, draftRoot, catalogRoot, isolatedWorkspace, setChoices, loadedSessionChoices, paneCreationRef }: SessionSendInput) {
  const { busy, setBusy, run, setRunError, setQueueError, runRequestSessions, runRequestSessionsRef, setRunRequestSessions, executingSessionsRef, setExecutingSessions,
    queueSubmittingSessionsRef, setQueueSubmittingSessions, activeCreateRef, createGenerationRef, setCreatingSession } = activity;
  const { mountedRef, session, sessionSnapshotRef, sessionCommands, loadActive, refreshList } = data;
  const { runPermission, runSessionRequest } = runActions;

  const handleSend = useCallback(
    async (text: string, input?: ComposerInput, onAccepted?: () => void, delivery?: InputDelivery) => {
      if (openContextCommand(text, isPluginEffective("context_lens"), () => setPanel("context-lens"))) { onAccepted?.(); return; }
      const targetSessionId = activeId;
      const running = Boolean(targetSessionId && session?.id === targetSessionId && (
        session.status === "running" || session.streaming?.status === "streaming" || runRequestSessions.has(targetSessionId)
      ));
      if (!targetSessionId || session?.id !== targetSessionId || (busy && !running) || !isPluginEffective("sessions")) return false;
      // ZCode `/compact [instructions]`: compacts through the sessions route instead of starting a run.
      const compactCommand = parseCompactCommand(text, input);
      if (compactCommand) {
        if (running) throw new Error(tr('请先停止运行，再压缩上下文。'));
        if (sessionCommands.recoveryStorageError() || sessionCommands.pendingCommands().some(row => row.sessionId === targetSessionId)) {
          throw new Error(sessionCommands.recoveryStorageError() || tr('命令结果仍未确认，请勿重复提交。'));
        }
        setBusy(true);
        setQueueError({ sessionId: targetSessionId, message: tr('正在压缩上下文 · 可能需要几分钟'), compact: 'running' });
        try {
          const outcome = await requestManualCompact(targetSessionId, compactCommand.instructions);
          if (outcome.kind === 'failed') throw new Error(manualCompactNotice(outcome));
          onAccepted?.();
          await loadActive(targetSessionId, false);
          await refreshList();
          if (activeIdRef.current === targetSessionId) setQueueError({ sessionId: targetSessionId, message: outcome.kind === 'compacted' ? tr('上下文已压缩') : manualCompactNotice(outcome), compact: 'complete' });
          return true;
        } catch (error) {
          setQueueError(previous => previous?.sessionId === targetSessionId && previous.compact === 'running' ? null : previous);
          throw error;
        } finally {
          setBusy(false);
        }
      }
      const here = () => mountedRef.current && activeIdRef.current === targetSessionId && pluginEffectiveRef.current('sessions');
      const latest = () => { const value = sessionSnapshotRef.current; return value?.id === targetSessionId ? value : null; };
      const turnOver = () => { const value = latest(); return !!value && value.status !== 'running' && value.streaming?.status !== 'streaming'; };
      /** This page still awaits the answer to a command of its own, usually the run whose text is on the screen already. */
      const awaiting = () => runRequestSessionsRef.current.has(targetSessionId)
        || sessionCommands.pendingCommands().some(row => row.sessionId === targetSessionId && sessionCommands.isInFlight(targetSessionId, row.commandId));
      const admission = () => {
        const current = latest(), proof = sessionFollowupProof(current), observedTurn = actionableTurn(current);
        const followupCurrent = () => {
          const now = latest();
          return here() && !!now && now.root === session.root && now.status === 'running'
            && !!observedTurn && actionableTurn(now) === observedTurn
            && (!proof || now.active_run_command_id === proof.runCommandId);
        };
        return { proof, followupCurrent, turnId: current?.active_turn_id, admitted: canAdmitSessionFollowup(sessionCommands,targetSessionId,proof,followupCurrent) };
      };
      // At the edges of a turn there is for a moment neither a turn to add to nor an idle session.
      if (running && !turnOver() && !admission().admitted) await waitUntil(() => turnOver() || admission().admitted, here, NOTICE_MS);
      const following = running && !turnOver();
      // A command that never got its answer: ask the server for the result before saying that it is unknown.
      const lost = following ? [] : sessionCommands.pendingCommands().filter(row => row.sessionId === targetSessionId && !sessionCommands.isInFlight(targetSessionId, row.commandId));
      if (lost.length) await queryOriginalPaneReceipts(sessionCommands, lost, here).catch(() => undefined);
      const { proof, followupCurrent, turnId, admitted } = admission();
      if (sessionCommands.recoveryStorageError() || (following
        ? !admitted
        : !awaiting() && sessionCommands.pendingCommands().some(row=>row.sessionId===targetSessionId))) {
        throw new Error(sessionCommands.recoveryStorageError() || tr('命令结果仍未确认，请勿重复提交。'));
      }
      const value = text.trim() || tr("附件与上下文");
      const sendFollowup = async (): Promise<boolean> => {
        const selectedDelivery = delivery ?? 'guide';
        if (queueSubmittingSessionsRef.current.has(targetSessionId)) return false;
        queueSubmittingSessionsRef.current.add(targetSessionId);
        setQueueSubmittingSessions(new Set(queueSubmittingSessionsRef.current));
        setQueueError(previous => previous?.sessionId === targetSessionId ? null : previous);
        try {
          let selected = getRunChoices();
          if (input?.capabilities?.includes("browser.composer_operation") && isPluginEffective("browser")) selected.browser = true;
          if (selectedDelivery === 'startNow') {
            // It starts a turn of its own, so its settings are confirmed before the old one is asked to stop.
            const confirmed = await runPermission.ensure(selected, latest()?.permission_mode);
            if (!confirmed || !here()) return false;
            selected = confirmed;
            setRunChoices(confirmed);
            setChoices(confirmed);
          }
          const prepared = await prepareComposer(text, input && { ...input, remote: selected.remote }, {
            session_id: targetSessionId,
            provider_id: selected.provider_id,
            model: selected.model,
            reasoning_effort: selected.reasoning_effort,
          });
          if (!canAdmitSessionFollowup(sessionCommands,targetSessionId,proof,followupCurrent)) throw new Error('The observed follow-up turn is no longer current');
          if (selectedDelivery === 'guide' && turnId) {
            const guided = await guideCurrentTurn(targetSessionId, turnId, value, prepared.token,
              () => canAdmitSessionFollowup(sessionCommands,targetSessionId,proof,followupCurrent));
            if (!guided.ok) {
              await loadActive(targetSessionId, false);
              throw guided.outcomeUnknown ? new DeliveryUnconfirmedError() : new Error(guided.error);
            }
            onAccepted?.();
            await loadActive(targetSessionId, false);
            await refreshList();
            return true;
          }
          const queued = await queueTurn(targetSessionId, value, prepared.token, sessionCommands,
            proof ? {proof,current:followupCurrent} : undefined);
          if (!queued.ok) {
            await loadActive(targetSessionId, false);
            throw queued.outcomeUnknown ? new DeliveryUnconfirmedError() : new Error(queued.error);
          }
          onAccepted?.();
          if (selectedDelivery === 'startNow' && sessionCommands.isEffective()) {
            if (!turnId) {
              setQueueError({ sessionId: targetSessionId, message: tr('无法立即发送：当前轮次已结束。消息已保留在队列中。') });
            } else {
              // The turn to be replaced is often this page's own command, still without its answer: it does not stand in the way.
              const reserved = await reserveQueuedMessageNow(targetSessionId, queued.value.id, turnId, undefined, () => canAdmitSessionFollowup(sessionCommands, targetSessionId, proof, followupCurrent));
              if (!reserved.ok) setQueueError({ sessionId: targetSessionId, message: reserved.error });
              // Not awaited: it lasts as long as the new turn, and the composer is free again now.
              else void launchReserved({ sessionId: targetSessionId, queueId: queued.value.id, requestId: reserved.value.request_id, choices: selected, here: () => mountedRef.current && activeIdRef.current === targetSessionId }, activity, data);
            }
          }
          await loadActive(targetSessionId, false);
          await refreshList();
          return true;
        } finally {
          queueSubmittingSessionsRef.current.delete(targetSessionId);
          setQueueSubmittingSessions(new Set(queueSubmittingSessionsRef.current));
        }
      };
      if (following) {
        try { return await sendFollowup(); }
        catch (reason) {
          // Refused because its turn ended on the way: then it is the first message of the next one.
          const message = reason instanceof Error ? reason.message : String(reason);
          if (reason instanceof DeliveryUnconfirmedError || !turnEndedMeanwhile(message)) throw reason;
          if (!await waitUntil(turnOver, here, NOTICE_MS)) throw new Error(followupMessage(message));
        }
      } else if (busy && !running) return false;
      if (awaiting() && !await waitUntil(() => !awaiting(), () => here() && turnOver(), SETTLE_MS)) throw new Error(tr('上一轮还在收尾，请稍等再发送。'));
      const selected = getRunChoices();
      if (input?.capabilities?.includes("browser.composer_operation") && isPluginEffective("browser")) selected.browser = true;
      let accepted = false;
      const requestResult = await runSessionRequest(targetSessionId, async confirmed => {
        const prepared = await prepareComposer(text, input && { ...input, remote: selected.remote }, { session_id: targetSessionId, provider_id: selected.provider_id, model: selected.model, reasoning_effort: selected.reasoning_effort });
        if (!sessionCommands.isEffective()) throw new Error('Session commands are no longer enabled');
        return sendTurn(targetSessionId, value, { ...confirmed, goal: prepared.goal }, prepared.token, () => { accepted = true; onAccepted?.(); }, sessionCommands);
      }, selected);
      if (requestResult.ok) {
        await loadActive(targetSessionId);
        await refreshList();
      }
      if (!requestResult.ok && !accepted && requestResult.error) {
        await loadActive(targetSessionId, false);
        if (activeIdRef.current === targetSessionId) setRunError("");
        throw requestResult.outcomeUnknown ? new DeliveryUnconfirmedError() : new Error(requestResult.error);
      }
      return requestResult.ok || accepted;
    },
    [activeId, session, busy, runRequestSessions, isPluginEffective, run, runSessionRequest, loadActive, refreshList, sessionCommands],
  );

  /** Hero composer: create the task and run it in one round trip pair. */
  const handleCreate = useCallback(
    async (text: string, input?: ComposerInput, onAccepted?: () => void, pluginRef?: { plugin: string; id: string }) => {
      const value = text.trim() || tr("附件与上下文");
      if (!isPluginEffective("sessions")) return false;
      if (sessionCommands.recoveryStorageError() || sessionCommands.pendingCommands().some(row => row.sessionId === null)) {
        throw new Error(sessionCommands.recoveryStorageError() || tr('命令结果仍未确认，请勿重复提交。'));
      }
      if (activeCreateRef.current !== null) return false;
      const createTicket = ++createGenerationRef.current;
      activeCreateRef.current = createTicket;
      setCreatingSession(true);
      const releaseCreateLock = () => {
        if (activeCreateRef.current !== createTicket) return;
        activeCreateRef.current = null;
        setCreatingSession(false);
      };
      let createdId = "";
      const originSessionId = activeIdRef.current;
      const promoteCreatedPane = paneCreationRef.current;
      const selected = getRunChoices();
      if (input?.capabilities?.includes("browser.composer_operation") && isPluginEffective("browser")) selected.browser = true;
      try {
        const confirmed = await runPermission.ensure(selected);
        if (!confirmed || activeIdRef.current !== originSessionId || !pluginEffectiveRef.current('sessions')) return false;
        Object.assign(selected, confirmed);
        setRunChoices(confirmed);
        setChoices(confirmed);
        const prepared = await prepareComposer(text, input && { ...input, remote: selected.remote }, { root: draftRoot ?? catalogRoot ?? undefined, provider_id: selected.provider_id, model: selected.model, reasoning_effort: selected.reasoning_effort });
        if (!sessionCommands.isEffective()) throw new Error('Session commands are no longer enabled');
        const result = await createSession(value, { ...selected, goal: prepared.goal }, { ...(isolatedWorkspace ? {} : { root: prepared.root }), prepared_token: prepared.token, ...(pluginRef ? { plugin_ref: pluginRef } : {}) }, id => {
          createdId = id;
          promoteCreatedPane?.(id);
          onAccepted?.();
          releaseCreateLock();
          trackSessionId(runRequestSessionsRef, setRunRequestSessions, id, true);
          trackSessionId(executingSessionsRef, setExecutingSessions, id, true);
          loadedSessionChoices.current = id;
          if (activeIdRef.current === originSessionId) {
            setRunError("");
            setActiveId(id);
          }
        }, sessionCommands);
        if (result.ok) createdId = result.value;
        else if (result.accepted && result.id) createdId = result.id;
        const createError = result.ok ? "" : result.error;
        if (createdId) {
          await refreshList();
          await loadActive(createdId);
          if (createError && activeIdRef.current === createdId) setRunError(createError);
          return true;
        }
        if (!result.ok && result.outcomeUnknown) { await refreshList(); throw new DeliveryUnconfirmedError(); }
        if (createError) throw new Error(createError);
        return false;
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason);
        if (!createdId) throw reason;
        if (activeIdRef.current === createdId || activeIdRef.current === originSessionId) setRunError(message);
        return true;
      } finally {
        releaseCreateLock();
        if (createdId) {
          trackSessionId(runRequestSessionsRef, setRunRequestSessions, createdId, false);
          trackSessionId(executingSessionsRef, setExecutingSessions, createdId, false);
        }
      }
    },
    [isPluginEffective, refreshList, loadActive, draftRoot, catalogRoot, isolatedWorkspace, runPermission.ensure, sessionCommands],
  );

  return { handleSend, handleCreate };
}
