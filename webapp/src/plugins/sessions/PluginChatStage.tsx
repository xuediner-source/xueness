/**
 * A chat a plugin draws itself (Tavern roleplay, `presentation.stage`). The plugin's `ChatStage` owns the whole
 * view — header, backdrop, its own lists and the composer — and this host part lends it what only the workbench
 * has: the message list (reply versions, editing, rewind, suggestions), the run's notices, and send and stop.
 * Nothing of the coding workbench (tabs, permissions, split panes, context tools) is mounted here.
 */
import React, { useCallback, useMemo, useState } from "react";
import { optionalComponent } from "../extensions/optionalFrontend";
import { t as tr } from "../../i18n";
import type { WorkbenchSession } from "../../xuenessWorkbench";
import type { SettingsMap } from "../../xuenessSettings";
import { Approvals } from "./Approvals";
import { ConversationTimelineViewport } from "./ConversationTimelineViewport";
import { ZCodeConversation } from "./ZCodeConversation";
import { runFailureText } from "./runFailure";
import { SessionRecoveryNotice, showInterruptedRecovery } from "./SessionRecoveryNotice";
import type { ConversationPresentation } from "./conversationTypes";
import type { SessionActivity } from "./workbenchSessionState";
import type { WorkbenchSessionData } from "./useWorkbenchSessionData";
import type { SessionRunActions } from "./useSessionRunActions";

/** What the host hands a plugin's `ChatStage` (the Tavern package declares the same shape). */
export type ChatStageProps = {
  sessionId: string;
  title: string;
  presentation: ConversationPresentation;
  /** The message list, drawn by the host; it fills its box and scrolls itself. */
  timeline: React.ReactNode;
  /** The run's notices (a failed or interrupted reply, waiting approvals); null when there are none. */
  notices: React.ReactNode;
  running: boolean;
  stopping: boolean;
  /** Typing is off (another request of this chat is in flight, or sessions are off). */
  disabled: boolean;
  /** Sending is off while the text stays editable (no usable model). */
  sendDisabled: boolean;
  modelLabel: string | null;
  /** Why the last send failed; empty otherwise. */
  error: string;
  draft: string;
  setDraft(text: string): void;
  /** Sends the text as the next message; the draft clears once the message is accepted. */
  send(text: string): Promise<boolean>;
  stop(): void;
  openSession(id: string, modelId?: string | null): void;
  openLibrary(): void;
  exit(): void;
};

const TavernChatStage = optionalComponent<ChatStageProps>("tavern", "ChatStage");

type PluginChatStageProps = {
  session: WorkbenchSession;
  presentation: ConversationPresentation;
  settingsValues: SettingsMap;
  effectivePluginIds: Set<string>;
  isSessionsEffective: () => boolean;
  activity: SessionActivity;
  data: WorkbenchSessionData;
  runActions: SessionRunActions;
  running: boolean;
  disabled: boolean;
  sendDisabled: boolean;
  modelLabel: string | null;
  onSend(text: string, onAccepted: () => void): Promise<boolean | void> | boolean | void;
  openSession(id: string, modelId?: string | null): void;
  openLibrary(): void;
  exit(): void;
};

export function PluginChatStage({ session, presentation, settingsValues, effectivePluginIds, isSessionsEffective, activity, data, runActions, running, disabled,
  sendDisabled, modelLabel, onSend, openSession, openLibrary, exit }: PluginChatStageProps) {
  const { busy, runError, runRequestSessions, stoppingSessions } = activity;
  const { rows, olderTranscript, loadOlderTranscript, displayTimelineRows, compactionMarker } = data;
  const { handleApprove, handleApproveAll, handleReject, handleAllowProject, handleAllowSession, handleMessageEdit, handleRetryRun, handleStop, handleReplyAction, handleRewind } = runActions;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  // Each snapshot is a new object; keep the same value while its content is unchanged so turns do not re-render.
  const presentationKey = JSON.stringify(presentation), versionsKey = JSON.stringify(session.reply_versions ?? null);
  const shown = useMemo(() => presentation, [presentationKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const replyVersions = useMemo(() => session.reply_versions ?? null, [versionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const idle = !busy && !running;
  const send = useCallback(async (text: string): Promise<boolean> => {
    if (!text.trim()) return false;
    setError("");
    try { return (await onSend(text, () => setDraft(""))) !== false; }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false; }
  }, [onSend]);

  const timeline = <ConversationTimelineViewport key={session.id} sessionId={session.id} autoScroll={settingsValues.autoScroll !== false}
    rowsVersion={rows} streamingText={session.streaming?.text} queuedMessages={session.queued_messages}>
    {olderTranscript.sessionId === session.id && olderTranscript.hasOlder && <div className="xn-session-history-older">
      <button type="button" className="xn-zc-retry-btn" disabled={olderTranscript.loading} aria-busy={olderTranscript.loading} onClick={() => void loadOlderTranscript()}>
        {tr(olderTranscript.loading ? "正在加载更早的消息…" : "加载更早的消息")}</button>
    </div>}
    <ZCodeConversation sessionId={session.id} rows={displayTimelineRows} workActivity={session.work_segments} toolActivity={session.tool_activity}
      currentTurnId={session.active_turn_id ?? undefined} currentStreamId={session.streaming?.id} compactionMarker={compactionMarker}
      collapseTools showReasoning={settingsValues.messageStreamShowReasoning !== false} autoScroll={settingsValues.autoScroll !== false}
      streamingPending={running || session.compacting} activityPhase={session.compacting ? "compacting" : session.runtime_activity?.phase}
      pendingToolIds={new Set((session.pending ?? []).map(item => item.tool_call_id))} effectivePluginIds={effectivePluginIds} isSessionsEffective={isSessionsEffective}
      onEdit={idle ? handleMessageEdit : undefined} presentation={shown} replyVersions={replyVersions}
      onReplyAction={idle ? handleReplyAction : undefined} onRewind={idle ? handleRewind : undefined} onUseSuggestion={!running ? setDraft : undefined} />
    {showInterruptedRecovery(session.status, session.streaming?.status, runError) && <SessionRecoveryNotice kind="interrupted"
      reason={tr("这次回复已中断，收到的内容已保留。可以重新生成这条回复。")} actionLabel="" />}
  </ConversationTimelineViewport>;

  const failed = Boolean(runError) || session.status === "provider_error";
  const unfinished = !busy && !runRequestSessions.has(session.id) && session.status === "pending" && session.streaming?.status !== "interrupted";
  const notices = (session.pending?.length || failed || unfinished) ? <>
    {session.pending && session.pending.length > 0 && <Approvals pending={session.pending} onApprove={handleApprove} onApproveAll={handleApproveAll} onReject={handleReject}
      onAllowProject={handleAllowProject} onAllowSession={handleAllowSession} busy={busy || runRequestSessions.has(session.id)} />}
    {(failed || unfinished) && <SessionRecoveryNotice kind={failed ? "failed" : "interrupted"}
      reason={runFailureText(session, runError) || tr("这一轮还没有完成，可以继续。")}
      actionLabel={tr("重试")} onAction={!busy && !runRequestSessions.has(session.id) ? () => { void handleRetryRun(); } : undefined} />}
  </> : null;

  return <div className="xn-chat-stage-host" data-testid="plugin-chat-stage">
    <TavernChatStage sessionId={session.id} title={session.title || session.task} presentation={shown} timeline={timeline} notices={notices}
      running={running} stopping={stoppingSessions.has(session.id)} disabled={disabled} sendDisabled={sendDisabled} modelLabel={modelLabel}
      error={error} draft={draft} setDraft={setDraft} send={send} stop={() => { void handleStop(); }}
      openSession={openSession} openLibrary={openLibrary} exit={exit} />
  </div>;
}
