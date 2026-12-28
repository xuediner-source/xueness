/**
 * The primary pane's two bodies: the active conversation (plugin notices,
 * approvals, questions, timeline, queue dock, composer and context pane) and
 * the start page (greeting, start actions and the docked new-task composer).
 * The workbench container supplies the state; these views only arrange it.
 * Moved unchanged out of XuenessWorkbenchContainer.
 */
import React, { lazy, Suspense, useCallback, useMemo } from "react";
import { optionalComponent } from "../extensions/optionalFrontend";
import { t as tr, tf } from "../../i18n";
import type { RunChoices } from "../../xuenessBridge";
import type { ComposerModel, RuntimeProfile } from "../../xuenessComposer";
import type { WorkbenchSession } from "../../xuenessWorkbench";
import type { SettingsMap } from "../../xuenessSettings";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { LocalRuntimeSession } from "../providers/LocalRuntimeMonitor";
import { LightweightStatusBar, extractReportedUsage } from "../providers/LightweightWorkbench";
import { ToolCallBudgetStatus } from "../tools/ToolExecutionSettings";
import { PendingGuidancePanel } from './CurrentTurnInput';
import { Approvals } from "./Approvals";
import { isPermissionMode } from "./permissionModes";
import { Composer } from "./XuenessWorkbenchView";
import type { ComposerProps } from "./composerTypes";
import type { ComposerModelRecovery } from "./composerInputHelpers";
import type { WorkbenchComposerShared } from "./WorkbenchStartView";
import { pauseReasonText } from './plainWords';
import { runFailureText } from './runFailure';
import { SessionRecoveryNotice, showInterruptedRecovery } from './SessionRecoveryNotice';
import { SessionCommandNotice } from "./SessionCommandNotice";
import { ConversationTimelineViewport } from "./ConversationTimelineViewport";
import { TaskPlan } from "../planning/TaskPlan";
import { ZCodeConversation } from "./ZCodeConversation";
import { ConversationSelectionActions, type ConversationTextSelection } from './ConversationSelectionActions';
import { FileReferences } from "../files/FilePeek";
import { BotApprovals, BotPane, isBotChat } from "./BotsSlot";
import { BotVoice } from "../voice/BotVoice";
import { CommandReceiptRecovery } from './CommandReceiptRecovery';
import type { useLivePermissionMode } from "./useLivePermissionMode";
import type { SessionActivity } from "./workbenchSessionState";
import type { WorkbenchSessionData } from "./useWorkbenchSessionData";
import type { SessionRunActions } from "./useSessionRunActions";
import type { SessionQueueActions } from "./useSessionQueueActions";

const CompletionChecks = lazy(() => import('../planning/CompletionChecks').then(module => ({ default: module.CompletionChecks })));
const SessionGoal = lazy(() => import('../planning/SessionGoal').then(module => ({ default: module.SessionGoal })));
const LocalRuntimeMonitor = lazy(() => import('../providers/LocalRuntimeMonitor').then(module => ({ default: module.LocalRuntimeMonitor })));
const RequestTiming = lazy(() => import('../providers/LocalRuntimeMonitor').then(module => ({ default: module.RequestTiming })));
const SessionQueue = lazy(() => import('./SessionQueue').then(module => ({ default: module.SessionQueue })));
const QueueWithdrawalRecovery = lazy(() => import('./SessionQueue').then(module => ({ default: module.QueueWithdrawalRecovery })));
const SessionContextPane = lazy(() => import('./SessionContextPane').then(module => ({ default: module.SessionContextPane })));
const ConnectorNotice = lazy(() => import('../mcp/ConnectorNotice').then(module => ({ default: module.ConnectorNotice })));
const HookNotice = lazy(() => import('../hooks/HookNotice').then(module => ({ default: module.HookNotice })));
const McpElicitation = lazy(() => import('../mcp/ElicitationForm').then(module => ({ default: module.McpElicitation })));
const McpAppsHost = lazy(() => import('../mcp/AppsUiHost').then(module => ({ default: module.McpAppsHost })));
const PendingQuestion = lazy(() => import('./PendingQuestion').then(module => ({ default: module.PendingQuestion })));
const QuestionResume = lazy(() => import('./PendingQuestion').then(module => ({ default: module.QuestionResume })));
// From the downloaded model monitor package; mounted only while that plugin is effective.
const ModelMonitorHome = optionalComponent<{ sessionId?: string; providerId?: string; requestedModel?: string; providerName?: string; running?: boolean; onOpenHistory: () => void }>('model_monitor', 'ModelMonitorHome');
/** Also mounted as the workbench's subagents panel, so both share this one lazy wrapper. */
export const SubagentSidePane = lazy(() => import("../subagents/SubagentSidePane").then(module => ({ default: module.SubagentSidePane })));
const BackgroundTasksBar = lazy(() => import("../subagents/BackgroundTasksBar"));
const ConversationShareDialog = lazy(() => import('./ConversationSharing').then(module => ({ default: module.ConversationShareDialog })));
const GoalEditorDialog = lazy(() => import('../planning/GoalEditorDialog').then(module => ({ default: module.GoalEditorDialog })));
const SubSessionCards = lazy(() => import('./SubSessionCards').then(module => ({ default: module.SubSessionCards })));

export type { WorkbenchComposerShared };

type WorkbenchConversationProps = {
  session: WorkbenchSession;
  activeId: string | null;
  isPluginEffective: (id: string) => boolean;
  effectivePluginIds: Set<string>;
  isSessionsEffective: () => boolean;
  settingsValues: SettingsMap;
  lightweightLayout: boolean;
  activeRuntimeProfile: RuntimeProfile | undefined;
  runtimeMonitorSession: LocalRuntimeSession | null;
  choices: RunChoices;
  selectedComposerModel: ComposerModel | undefined;
  activeSessionRunning: boolean;
  activity: SessionActivity;
  data: WorkbenchSessionData;
  runActions: SessionRunActions;
  queue: SessionQueueActions;
  livePermissions: ReturnType<typeof useLivePermissionMode>;
  setPanel: (panel: WorkbenchPanel) => void;
  selectSession: (id: string) => void;
  handleRefreshAll: () => Promise<void>;
  handleSelectFile: (path: string) => Promise<void>;
  /** The workspace listing, to recognise file names in replies. */
  workspaceFiles: readonly { path: string }[];
  loadWorkspaceFiles: (sessionId: string) => Promise<void>;
  beginFork: (turn?: number) => void;
  onAddSelection: (selection: ConversationTextSelection) => void;
  onAskSelection: (selection: ConversationTextSelection) => void;
  appendTextToComposer: (targetSessionId: string | null, text: string, workspaceRoot?: string) => void;
  shareDialogOpen: boolean;
  setShareDialogOpen: (open: boolean) => void;
  goalEditorOpen: boolean;
  setGoalEditorOpen: (open: boolean) => void;
  deliveryEditorRequest: { id: string; version: number } | null;
  contextSidepaneOpen: boolean;
  setContextSidepaneOpen: (open: boolean) => void;
  commandRoot: string;
  workspaceRoot: string | null | undefined;
  composer: WorkbenchComposerShared;
  composerDisabled: boolean;
  sendDisabled: boolean;
  modelRecovery: ComposerModelRecovery | undefined;
  onSend: NonNullable<ComposerProps['onSend']>;
  openSettings: (section: string) => void;
};

/** Body of `.xn-conversation-container` for the active session. */
export function WorkbenchConversation({ session, activeId, isPluginEffective, effectivePluginIds, isSessionsEffective, settingsValues, lightweightLayout, activeRuntimeProfile,
  runtimeMonitorSession, choices, selectedComposerModel, activeSessionRunning, activity, data, runActions, queue, livePermissions, setPanel, selectSession,
  handleRefreshAll, handleSelectFile, workspaceFiles, loadWorkspaceFiles, beginFork, onAddSelection, onAskSelection, appendTextToComposer, shareDialogOpen, setShareDialogOpen, goalEditorOpen,
  setGoalEditorOpen, deliveryEditorRequest, contextSidepaneOpen, setContextSidepaneOpen, commandRoot, workspaceRoot, composer, composerDisabled, sendDisabled,
  modelRecovery, onSend, openSettings }: WorkbenchConversationProps) {
  const { busy, runError, runRequestSessions, stoppingSessions, queueError, queueCancelling, queueSubmittingSessions, queueContinuingSessions } = activity;
  const { rows, olderTranscript, loadOlderTranscript, displayTimelineRows, compactionMarker, conversationFindRequest, loadActive, sessionCommands, primaryQuestionTransport } = data;
  const { handleApprove, handleApproveAll, handleReject, handleAllowProject, handleAllowSession, handleQuestionSubmitted, handleRetryTool, handleMessageEdit, handleMessageFeedback, handleRetryRun, handleStop, handleReplyAction, handleRewind } = runActions;
  // Each snapshot is a new object; keep the same value while its content is unchanged so turns do not re-render.
  const presentationKey = JSON.stringify(session.presentation ?? null), versionsKey = JSON.stringify(session.reply_versions ?? null);
  const presentation = useMemo(() => session.presentation ?? null, [presentationKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const replyVersions = useMemo(() => session.reply_versions ?? null, [versionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const fillSuggestion = useCallback((text: string) => appendTextToComposer(session.id, text, session.root), [appendTextToComposer, session.id, session.root]);
  // Between sending and the host's first word about the new turn, everything on show still belongs to the turn before.
  const startingTurn = activeSessionRunning && session.status !== 'running' && session.streaming?.status !== 'streaming';
  const pendingToolIds = useMemo(() => new Set((session.pending ?? []).map(item => item.tool_call_id)), [session.pending]);
  const handleForkRow = useCallback((row: { turnId?: string }) => beginFork(row.turnId && /^turn-[1-9][0-9]*$/u.test(row.turnId) ? Number(row.turnId.slice(5)) : undefined), [beginFork]);
  const selectionActionsDisabled = busy || activeSessionRunning;
  const renderSelectionAction = useCallback((selection: ConversationTextSelection) => (
    <ConversationSelectionActions key={`${selection.rowKey}:${selection.text}`} selection={selection}
      sideActionDisabled={selectionActionsDisabled} onAdd={onAddSelection} onAsk={onAskSelection} />
  ), [selectionActionsDisabled, onAddSelection, onAskSelection]);
  // Delegated children still running in the background, for the bar above the composer.
  const runningSubagents = useMemo(() => displayTimelineRows.flatMap(row => row.kind === 'subagent' && row.status === 'running' ? [{ taskId: row.taskId, label: row.label }] : []), [displayTimelineRows]);
  const filePaths = useMemo(() => workspaceFiles.map(file => file.path), [workspaceFiles]);
  // With a bot it is a chat: what belongs to the bench of a task (checks, timings, models, modes) is left out.
  const bot = isBotChat(session, isPluginEffective);
  const { queueWithdrawals, handleWithdrawGuidance, handleCancelQueuedTurn, handleWithdrawQueuedTurn, handleSendNowQueuedTurn, handleEditQueuedMessage, handleReorderQueuedMessages, handleContinueQueuedMessages } = queue;
  const approvals = <Approvals pending={session.pending} onApprove={handleApprove} onApproveAll={handleApproveAll} onReject={handleReject} onAllowProject={handleAllowProject} onAllowSession={handleAllowSession}
    permissionMode={isPermissionMode(session.permission_mode) ? session.permission_mode : undefined} guardedAvailable={isPluginEffective('planning')}
    onSwitchMode={async (p, mode) => { if (await handleApprove(p) === false) return false; return livePermissions.change(mode); }}
    busy={busy || runRequestSessions.has(session.id)} />;
  return <FileReferences enabled={isPluginEffective('files') && !session.remote_connection} sessionId={session.id} root={session.root} files={filePaths} loadFiles={loadWorkspaceFiles}
      onOpenPanel={path => { void handleSelectFile(path); setPanel('files'); }} onQuote={fillSuggestion}>
          <div className="xn-conversation" data-look={bot ? 'bot' : undefined}>
          {shareDialogOpen && <Suspense fallback={null}><ConversationShareDialog key={session.id} open session={session}
            onClose={() => setShareDialogOpen(false)} /></Suspense>}
          {goalEditorOpen && activeId && session?.id === activeId && isPluginEffective('planning') &&
            <Suspense fallback={null}><GoalEditorDialog key={`goal-editor:${activeId}`} sessionId={activeId} goal={session.goal}
              onClose={() => setGoalEditorOpen(false)} onSaved={() => void loadActive(activeId)} /></Suspense>}
          <div className="xn-conversation__status">
          {!bot && isPluginEffective('model_monitor') && <Suspense fallback={null}><ModelMonitorHome key={session.id} sessionId={session.id}
            providerId={choices.provider_id} requestedModel={choices.model ?? selectedComposerModel?.model} providerName={selectedComposerModel?.supplierName ?? selectedComposerModel?.name}
            running={activeSessionRunning} onOpenHistory={() => setPanel('model-monitor')} /></Suspense>}
          {isPluginEffective('planning') && (!lightweightLayout || session.goal?.mode === 'persistent') && <Suspense fallback={null}><SessionGoal sessionId={session.id} goal={session.goal}
            disabled={busy} running={session.status === 'running'} onChanged={() => void handleRefreshAll()} /></Suspense>}
          {session.forkParent && <p className="xn-session-fork-provenance" data-testid="fork-session-provenance" role="note">
            {tf("从会话 {0} 的第 {1} 轮分叉", [session.forkParent.sourceId, session.forkParent.turn])}
            {session.forkParent.historyTruncated && <span>{tr(" · 较早的压缩归档未继承，仅保留当前可定位历史")}</span>}
            <button type="button" className="xn-session-fork-provenance__open" data-testid="fork-open-parent" disabled={busy} onClick={() => selectSession(session.forkParent!.sourceId)}>{tr("打开原会话")}</button>
          </p>}
          {session.pause_reason && ["paused", "needs_review"].includes(session.status) && <p role="status" className="xn-run-recovery">{tf("暂停原因：{0}", [pauseReasonText(session.pause_reason, session.pause_code)])}</p>}
          {!!session.connector_failures?.length && isPluginEffective('mcp') && <Suspense fallback={null}><ConnectorNotice key={session.id} failures={session.connector_failures} onOpenSettings={() => openSettings('mcp')} /></Suspense>}
          {!!session.hook_problems?.length && isPluginEffective('hooks') && <Suspense fallback={null}><HookNotice key={session.id} problems={session.hook_problems} onOpenSettings={() => openSettings('hooks')} /></Suspense>}
          {!bot && isPluginEffective('planning') && <Suspense fallback={null}><CompletionChecks compact openEditorRequest={deliveryEditorRequest?.id === session.id ? deliveryEditorRequest.version : 0}
            sessionId={session.id} completion={session.completion} items={session.delivery_requirements ?? []} disabled={busy || session.status === 'running'} onSaved={() => void handleRefreshAll()}
            onOpenFile={isPluginEffective('files') ? path => { void handleSelectFile(path); setPanel('files'); } : undefined} /></Suspense>}
          {!bot && isPluginEffective('providers') && !startingTurn && <Suspense fallback={null}><RequestTiming session={session} /></Suspense>}
          {activeRuntimeProfile === "lightweight" && isPluginEffective("providers") && isPluginEffective("diagnostics") &&
            <Suspense fallback={<p role="status">{tr("正在加载界面…")}</p>}><LocalRuntimeMonitor lightweight session={runtimeMonitorSession} onOpenLocalDeploy={() => setPanel('local-deploy')} /></Suspense>}
          </div>
          {isPluginEffective("mcp") && <Suspense fallback={null}><McpElicitation sessionId={session.id} running={session.status === 'running' || session.streaming?.status === 'streaming'} /></Suspense>}
          {isPluginEffective("mcp") && <Suspense fallback={null}><McpAppsHost sessionId={session.id} /></Suspense>}
          <Suspense fallback={null}><PendingQuestion transport={primaryQuestionTransport} sessionId={session.id} pendingQuestion={session.status === "awaiting_user" ? session.pending_question : null}
            enabled={isPluginEffective("sessions")}
            disabled={busy || runRequestSessions.has(session.id)} onSubmitted={handleQuestionSubmitted} /></Suspense>
          <ToolCallBudgetStatus sessionId={session.id} enabled={isPluginEffective("tools") && settingsValues.toolsCallBudgetEnabled === true} revision={session} />
          <ConversationTimelineViewport
            key={session.id}
            sessionId={session.id}
            autoScroll={settingsValues.autoScroll !== false}
            rowsVersion={rows}
            streamingText={session.streaming?.text}
            queuedMessages={session.queued_messages}
          >
            {olderTranscript.sessionId === session.id && (olderTranscript.hasOlder || olderTranscript.loading || olderTranscript.error) &&
              <div className="xn-session-history-older" data-testid="conversation-load-older">
                {olderTranscript.hasOlder && <button type="button" className="xn-zc-retry-btn"
                  disabled={olderTranscript.loading} aria-busy={olderTranscript.loading}
                  onClick={() => void loadOlderTranscript()}>
                  {tr(olderTranscript.loading ? '正在加载更早的消息…' : '加载更早的消息')}
                </button>}
                {olderTranscript.error && <p role="alert">{olderTranscript.error}</p>}
              </div>}
            <ZCodeConversation sessionId={session.id} workspaceRoot={session.root} rows={displayTimelineRows} workActivity={session.work_segments}
              toolActivity={session.tool_activity} currentTurnId={session.active_turn_id ?? undefined} currentStreamId={session.streaming?.id}
              compactionMarker={compactionMarker}
              timelineMarkers={session?.id === activeId ? session.timeline_markers : undefined}
              findRequest={conversationFindRequest?.sessionId === session.id ? conversationFindRequest : undefined}
              collapseTools={settingsValues.collapseTools !== false}
              showReasoning={settingsValues.messageStreamShowReasoning !== false}
              autoScroll={settingsValues.autoScroll !== false}
              jsonToolProtocol={session.model_selection?.tool_calling === "json" && activeRuntimeProfile === "lightweight" && session.streaming?.text_format !== "markdown"}
              streamingPending={activeSessionRunning || session.compacting} startingTurn={startingTurn && !session.compacting} activityPhase={session.compacting ? 'compacting' : session.runtime_activity?.phase}
              pendingToolIds={pendingToolIds}
              effectivePluginIds={effectivePluginIds}
              isSessionsEffective={isSessionsEffective}
              onRetry={!busy && !activeSessionRunning ? handleRetryTool : undefined}
              onEdit={!busy && !activeSessionRunning ? handleMessageEdit : undefined}
              onFeedback={!busy && !activeSessionRunning ? handleMessageFeedback : undefined}
              presentation={session?.id === activeId ? presentation : null}
              replyVersions={session?.id === activeId ? replyVersions : null}
              onReplyAction={!busy && !activeSessionRunning ? handleReplyAction : undefined}
              onRewind={!busy && !activeSessionRunning ? handleRewind : undefined}
              onUseSuggestion={!activeSessionRunning ? fillSuggestion : undefined}
              onFork={!busy && !activeSessionRunning ? handleForkRow : undefined}
              renderSelectionAction={renderSelectionAction} />
            {settingsValues.showTodos !== false && isPluginEffective('planning') && <TaskPlan todos={session.todos ?? []} intro={session.todo_intro} running={activeSessionRunning} />}
            {isPluginEffective('sessions') && !session.sub_session_of && <Suspense fallback={null}><SubSessionCards sessionId={session.id} revision={`${session.status}:${session.steps ?? 0}`} commands={sessionCommands} disabled={busy} onOpen={selectSession} /></Suspense>}
            {!startingTurn && showInterruptedRecovery(session.status, session.streaming?.status, runError) && <SessionRecoveryNotice kind="interrupted"
              reason={tr('这次回复已中断，收到的内容已保留。')} actionLabel={tr('接着做')}
              onAction={!busy && !activeSessionRunning ? () => {
                // One click continues the run; when sending is gated or refused, the text waits in the composer instead.
                const text = tr('请接着完成刚才未完成的部分，已完成的内容无需重复。');
                const keep = () => appendTextToComposer(session.id, text);
                if (sendDisabled || composerDisabled) { keep(); return; }
                void Promise.resolve(onSend(text)).then(sent => { if (sent === false) keep(); }, keep);
              } : undefined} />}
          </ConversationTimelineViewport>
          <Suspense fallback={null}><QuestionResume enabled={isPluginEffective("sessions")}
            resumeBudgetEnabled={isPluginEffective("sessions")} pauseCode={session.pause_code}
            status={session.status} pendingQuestion={session.pending_question} disabled={busy || runRequestSessions.has(session.id)} onResume={handleRetryRun} /></Suspense>
          {(runError || session.status === "provider_error" || (!busy && !runRequestSessions.has(session.id) && session.status === "pending" && session.streaming?.status !== 'interrupted')) && (
            <SessionRecoveryNotice kind={runError || session.status === 'provider_error' ? 'failed' : 'interrupted'}
              reason={runFailureText(session, runError) || tr('任务还没有完成，可以继续运行。')}
              actionLabel={tr('重试运行')} onAction={!busy && !runRequestSessions.has(session.id) ? () => { void handleRetryRun(); } : undefined} />
          )}
          {/* 队列 bottom dock：贴在 composer 上方，与输入框融合成底 dock（对标 ZCode -mb-7 pb-7 磨砂贴合）。 */}
          {((session.queued_messages?.length ?? 0) > 0 || (session.pending_guidance?.length ?? 0) > 0 || queueError?.sessionId === session.id || queueWithdrawals.rows.length > 0 || queueWithdrawals.unknown || Boolean(queueWithdrawals.error)) && (
            <div className="xn-queue-dock" data-testid="session-queue-dock">
              <PendingGuidancePanel items={session.pending_guidance ?? []}
                onWithdraw={handleWithdrawGuidance} busyId={queueCancelling?.sessionId === session.id ? queueCancelling.queueId : null}
                disabled={busy || queueSubmittingSessions.has(session.id) || !isPluginEffective('sessions')} />
              <Suspense fallback={null}><SessionQueue key={session.id} queueRevision={session.queue_revision} items={session.queued_messages ?? []} cancellingId={queueCancelling?.sessionId === session.id ? queueCancelling.queueId : null} onCancel={handleCancelQueuedTurn}
                onWithdraw={handleWithdrawQueuedTurn}
                onSendNow={activeSessionRunning && session.active_turn_id ? handleSendNowQueuedTurn : undefined}
                onEdit={handleEditQueuedMessage} onReorder={handleReorderQueuedMessages} currentId={session.current_queue_item_id} disabled={busy || queueWithdrawals.busy || queueWithdrawals.unknown || queueSubmittingSessions.has(session.id) || !isPluginEffective("sessions")}
                canContinue={session.status !== "running" && session.streaming?.status !== "streaming" && (session.queued_messages ?? []).some(item => item.status === "paused")}
                continuing={queueContinuingSessions.has(session.id)} onContinue={handleContinueQueuedMessages} />
              <QueueWithdrawalRecovery key={`${session.id}:${commandRoot || 'default'}`}
                withdrawals={queueWithdrawals.rows} notice={queueWithdrawals.notice} error={queueWithdrawals.error}
                disabled={!isPluginEffective('sessions') || queueWithdrawals.busy} onRefresh={queueWithdrawals.refresh}
                onRestore={queueWithdrawals.restore} onDismiss={queueWithdrawals.dismiss} /></Suspense>
              {queueError?.sessionId === session.id && <SessionCommandNotice notice={queueError} compacting={session.compacting} />}
            </div>
          )}
          {/* The approval docks where the user is about to act — above the composer — instead of pushing the conversation down. */}
          {/* A bot also waits for what Geodesic asks on its behalf, which is no call of this conversation; the place is empty otherwise. */}
          {(bot || (session.pending?.length ?? 0) > 0) && (
            <div className="xn-conversation__approvals xn-composer-dock" data-docked="true">
              {bot ? <BotApprovals sessionId={session.id}>{session.pending?.length ? approvals : null}</BotApprovals> : approvals}
            </div>
          )}
            {runningSubagents.length > 0 && isPluginEffective('subagents') && <div className="xn-composer-dock"><Suspense fallback={null}><BackgroundTasksBar tasks={runningSubagents}
              onOpen={!lightweightLayout ? () => setPanel('subagents') : undefined} /></Suspense></div>}
            <CommandReceiptRecovery commands={sessionCommands} enabled={isPluginEffective('sessions')} sessionId={session.id} liveRunCommandId={session.active_run_command_id}
              autoCheck={!activeSessionRunning} onRefresh={handleRefreshAll} onOpenSession={selectSession} />
            <Composer
              {...composer}
              {...bot ? { startActions: undefined, controls: isPluginEffective('voice') ? <BotVoice name={session.presentation!.assistant.name} running={activeSessionRunning} settling={queueSubmittingSessions.has(session.id) || queueContinuingSessions.has(session.id)} onKeep={fillSuggestion} geodesic={isPluginEffective('geodesic')} disabled={composerDisabled}
                onSend={(text, now) => onSend(text, undefined, undefined, now ? 'startNow' : undefined)} onStop={handleStop} onOpenSettings={() => openSettings('helpers')} /> : undefined } : {}}
              draftKey={`session:${session.id}`}
              workspaceKey={commandRoot || "default"}
              attachmentSessionId={session.id}
              onSend={onSend}
              disabled={composerDisabled}
              sendDisabled={sendDisabled}
              modelRecovery={modelRecovery}
              queueWhenRunning
              guideWhenRunning={Boolean(session.active_turn_id)}
              queueBusy={queueSubmittingSessions.has(session.id) || queueContinuingSessions.has(session.id)}
              stopping={stoppingSessions.has(session.id)}
              onStop={handleStop}
              placeholder={bot ? tf("跟 {0} 说…", [session.presentation!.assistant.name]) : tr("继续描述任务（/ 命令，@ 上下文，$ 技能）")}
            />
            {lightweightLayout && <LightweightStatusBar workspaceRoot={workspaceRoot}
              reportedUsage={extractReportedUsage(session.provider_usage)}
              status={composer.running ? "running" : (runError || session.status === "provider_error") ? "error" : session.status}
              stopping={stoppingSessions.has(session.id)} interrupted={session.streaming?.status === "interrupted"}
              queueCount={(session.queued_messages ?? []).length} />}
          </div>
          {contextSidepaneOpen && bot && <BotPane session={session} onOpen={selectSession} onPage={() => setPanel('ensemble')} onClose={() => setContextSidepaneOpen(false)}
            {...isPluginEffective('files') ? { onOpenFile: (path: string) => { void handleSelectFile(path); setPanel('files'); }, onBrowseFiles: () => setPanel('files') } : {}} />}
          {contextSidepaneOpen && !bot && <Suspense fallback={null}><SessionContextPane key={session.id} session={session} rows={displayTimelineRows}
            filesEnabled={isPluginEffective('files')} onOpenFile={path => { void handleSelectFile(path); setPanel('files'); }}
            onBrowseFiles={isPluginEffective('files') ? () => setPanel('files') : undefined} onClose={() => setContextSidepaneOpen(false)}
            subagents={isPluginEffective('subagents') && !lightweightLayout ? <Suspense fallback={null}><SubagentSidePane
              sessionId={session.id} mode="summary" activeRuntimeProfile={activeRuntimeProfile} subagentsEnabled={isPluginEffective('subagents')}
              onOpenTasks={() => setPanel('subagents')} /></Suspense> : undefined} /></Suspense>}
  </FileReferences>;
}
