/**
 * Primary chat/session stage of the workbench: a plugin's own space (the Tavern, the ComfyUI studio) when active,
 * or the split-pane session workbench showing the loading skeleton, active
 * conversation, or start page. Moved unchanged out of XuenessWorkbenchContainer.
 */
import React, { lazy, Suspense } from "react";
import { t as tr, type Locale } from "../../i18n";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { SettingsMap } from "../../xuenessSettings";
import type { LocalRuntimeSession } from "../providers/LocalRuntimeMonitor";
import { SessionPaneWorkbench } from "../settings/workbenchSettingsViews";
import type { useWorkbenchFiles } from "../files/useWorkbenchFiles";
import type { ComposerModelRecovery } from "./composerInputHelpers";
import type { ConversationPresentation } from "./conversationTypes";
import type { PaneIdentity } from "./paneIdentity";
import type { SessionCoreState } from "./useSessionCoreHooks";
import type { WorkspaceSelection } from "./useWorkspaceSelection";
import type { SessionActivity } from "./workbenchSessionState";
import { WorkbenchStartView, type WorkbenchComposerShared } from "./WorkbenchStartView";

const WorkbenchConversation = lazy(() => import("./WorkbenchConversation").then(module => ({ default: module.WorkbenchConversation })));
export const preloadWorkbenchConversation = () => { void import("./WorkbenchConversation"); };
const PluginChatStage = lazy(() => import("./PluginChatStage").then(module => ({ default: module.PluginChatStage })));

export type WorkbenchPrimaryStageProps = {
  /** Opens the settings on one of their pages. */
  openSettings: (section: string) => void;
  panel: WorkbenchPanel;
  setPanel: (panel: WorkbenchPanel) => void;
  activeId: string | null;
  locale: Locale;
  isPluginEffective: (id: string) => boolean;
  effectivePluginIds: Set<string>;
  isSessionsEffective: () => boolean;
  settingsValues: SettingsMap;
  shortcutBindings: Record<string, string>;
  lightweightLayout: boolean;
  claudexAppearance: boolean;
  composerShared: WorkbenchComposerShared;
  composerModelRecovery: ComposerModelRecovery | undefined;
  hydrateEmptyPrimaryDraftScope: boolean;
  onConfigureModels: () => void;
  workspaceContext: React.ReactNode;
  /** Shown under the start page's greeting. */
  startNotice?: React.ReactNode;
  sessionHeader: (splitControls?: React.ReactNode, groupSwitcher?: React.ReactNode) => React.ReactNode;
  secondaryContent: React.ReactNode;
  tavernSpace: boolean;
  stagePresentation: ConversationPresentation | null;
  activeStagePanel: Exclude<WorkbenchPanel, "chat"> | null;
  activeStagePanelLabel: string | null;
  tavernPanel: React.ReactNode;
  openTavernSession: (id: string, modelId?: string | null) => void;
  receiveFocusedIdentity: (identity: PaneIdentity | null) => void;
  activity: SessionActivity;
  sessionCore: SessionCoreState;
  workspace: WorkspaceSelection;
  filesPanel: ReturnType<typeof useWorkbenchFiles>;
  shareDialogOpen: boolean;
  setShareDialogOpen: (open: boolean) => void;
  goalEditorOpen: boolean;
  setGoalEditorOpen: (open: boolean) => void;
  deliveryEditorRequest: { id: string; version: number } | null;
  contextSidepaneOpen: boolean;
  setContextSidepaneOpen: (open: boolean) => void;
};

/** Primary workspace surface when `sessions` is effective and settings is not active. */
export function WorkbenchPrimaryStage({
  panel, setPanel, openSettings, activeId, locale, isPluginEffective, effectivePluginIds, isSessionsEffective, settingsValues, shortcutBindings,
  lightweightLayout, claudexAppearance, composerShared, composerModelRecovery, hydrateEmptyPrimaryDraftScope, onConfigureModels,
  workspaceContext, startNotice, sessionHeader, secondaryContent, tavernSpace, stagePresentation, activeStagePanel, activeStagePanelLabel, tavernPanel, openTavernSession,
  receiveFocusedIdentity, activity, sessionCore, workspace, filesPanel, shareDialogOpen, setShareDialogOpen, goalEditorOpen,
  setGoalEditorOpen, deliveryEditorRequest, contextSidepaneOpen, setContextSidepaneOpen,
}: WorkbenchPrimaryStageProps): React.JSX.Element {
  const { busy, runError, stoppingSessions } = activity;
  const {
    data, composer, appendTextToComposer, fork, panes, selectSession, runActions, handleSend, handleCreate, queue,
    listActions, activeSessionRunning, composerDisabled, startNewTask, selectedComposerModel, composerModelReady,
    activeRuntimeProfile, livePermissions,
  } = sessionCore;
  const { session, liveSessions, sessionCommands } = data;
  const { choices, updateChoices, composerCatalog, composerCatalogLoading, composerCatalogError, refreshComposerCatalog, draftRoot,
    preserveDefaultDraftScope, commandRoot } = composer;
  const { remoteAdapter, setRemoteDialogOpen, chooseWorkspace } = workspace;
  const { handleStop } = runActions;
  const { handleRefreshAll } = listActions;

  const activeMonitorSource = session?.id === activeId ? session : null;
  const runtimeMonitorSession: LocalRuntimeSession | null = activeMonitorSource ? {
    status: activeMonitorSource.status,
    runtime_profile: activeRuntimeProfile,
    runtime_budget: activeMonitorSource.runtime_budget,
    runtime_activity: activeMonitorSource.runtime_activity,
    runtime_activity_history: activeMonitorSource.runtime_activity_history,
    tool_timings: activeMonitorSource.tool_timings,
  } : null;

  if (tavernSpace) {
    return (
      <div className="xn-plugin-space">
        {stagePresentation && session ? (
          <PluginChatStage
            session={session}
            presentation={stagePresentation}
            settingsValues={settingsValues}
            effectivePluginIds={effectivePluginIds}
            isSessionsEffective={isSessionsEffective}
            activity={activity}
            data={data}
            runActions={runActions}
            running={activeSessionRunning}
            disabled={composerDisabled}
            sendDisabled={!composerModelReady || composerCatalogLoading}
            modelLabel={selectedComposerModel?.name ?? null}
            onSend={(text, accepted) => handleSend(text, undefined, accepted)}
            openSession={openTavernSession}
            openLibrary={() => { if (activeStagePanel) setPanel(activeStagePanel); }}
            exit={startNewTask}
          />
        ) : activeStagePanel && panel === activeStagePanel ? tavernPanel : (
          <p role="status" className="xn-view-loading">
            {tr("正在加载界面…")} {activeStagePanel && <button type="button" className="xn-zc-retry" onClick={() => setPanel(activeStagePanel)}>{activeStagePanelLabel ?? tr("返回酒馆大厅")}</button>}
          </p>
        )}
      </div>
    );
  }

  return (
    <SessionPaneWorkbench
      renderHeader={sessionHeader}
      auxiliaryView={secondaryContent}
      enabled={isPluginEffective('sessions')}
      onFocusedIdentity={receiveFocusedIdentity}
      onConfigureModels={onConfigureModels}
      hydrateEmptyPrimaryDraftScope={hydrateEmptyPrimaryDraftScope}
      remoteSessions={remoteAdapter?.sessions}
      resolveRemoteAdapter={scope => isPluginEffective('remote') && remoteAdapter?.isCurrent() && scope.remoteConnectionId === remoteAdapter.owner.connectionId && scope.workspaceIdentity === JSON.stringify(['remote', remoteAdapter.owner.connectionId, remoteAdapter.owner.workspaceIdentity]) ? remoteAdapter : undefined}
      resolveRemoteSafetyStopAdapter={scope => isPluginEffective('remote') && remoteAdapter?.isSafetyStopAvailable() && scope.remoteConnectionId === remoteAdapter.owner.connectionId && scope.workspaceIdentity === JSON.stringify(['remote', remoteAdapter.owner.connectionId, remoteAdapter.owner.workspaceIdentity]) ? remoteAdapter : undefined}
      onRemoteReconnected={workspace.setRemoteAdapter}
      primaryBinding={{ sessionId: activeId, scope: { ...(choices.remote ? { remoteConnectionId: choices.remote, workspaceIdentity: remoteAdapter?.owner.connectionId === choices.remote ? JSON.stringify(['remote', remoteAdapter.owner.connectionId, remoteAdapter.owner.workspaceIdentity]) : `remote:unconfirmed:${choices.remote}` } : {}), workspaceRoot: (session?.id === activeId ? session.root : liveSessions.find(item => item.id === activeId)?.root) ?? composer.primaryPaneRoot } }}
      initialRunOptions={choices}
      filesEffective={isPluginEffective('files')}
      settingsEffective={isPluginEffective('settings')}
      effectivePluginIds={effectivePluginIds}
      sendShortcut={settingsValues.sendShortcut === 'mod-enter' ? 'mod-enter' : 'enter'}
      shortcutBindings={shortcutBindings}
      sessions={liveSessions}
      onSelectPrimary={panes.selectPrimaryPaneSession}
      registerSelection={panes.registerPaneSelection}
      registerCreation={panes.registerPaneCreation}
      consumeSelectionIntent={panes.consumePaneSelectionIntent}
    >
      {activeId && session?.id !== activeId ? (
        <div role="status" aria-label={tr("正在加载任务…")} className="xn-session-skeleton"><span className="xn-session-skeleton__user" /><span /><span /><span /></div>
      ) : session ? (
        <div className="xn-conversation-container">
          <Suspense fallback={<p role="status" className="xn-view-loading">{tr("正在加载对话…")}</p>}>
            <WorkbenchConversation
              session={session} activeId={activeId} isPluginEffective={isPluginEffective} effectivePluginIds={effectivePluginIds}
              isSessionsEffective={isSessionsEffective} settingsValues={settingsValues} lightweightLayout={lightweightLayout} activeRuntimeProfile={activeRuntimeProfile}
              runtimeMonitorSession={runtimeMonitorSession} choices={choices} selectedComposerModel={selectedComposerModel} activeSessionRunning={activeSessionRunning}
              activity={activity} data={data} runActions={runActions} queue={queue} livePermissions={livePermissions} setPanel={setPanel} selectSession={selectSession}
              handleRefreshAll={handleRefreshAll} handleSelectFile={filesPanel.handleSelectFile} workspaceFiles={filesPanel.files} loadWorkspaceFiles={filesPanel.loadFileCandidates} beginFork={fork.beginFork}
              onAddSelection={fork.handleAddSelectionToCurrentTask} onAskSelection={fork.handleAskSelectionInSideChat} appendTextToComposer={appendTextToComposer}
              shareDialogOpen={shareDialogOpen} setShareDialogOpen={setShareDialogOpen} goalEditorOpen={goalEditorOpen} setGoalEditorOpen={setGoalEditorOpen}
              deliveryEditorRequest={deliveryEditorRequest} contextSidepaneOpen={contextSidepaneOpen} setContextSidepaneOpen={setContextSidepaneOpen}
              commandRoot={commandRoot} workspaceRoot={draftRoot ?? composerCatalog.root} composer={composerShared} composerDisabled={composerDisabled}
              sendDisabled={!composerModelReady || composerCatalogLoading} modelRecovery={composerModelRecovery} onSend={handleSend} openSettings={openSettings}
            />
          </Suspense>
        </div>
      ) : (
        <div className="xn-empty-state-shell" data-testid="xn-hero">
          <WorkbenchStartView
            isPluginEffective={isPluginEffective} lightweightLayout={lightweightLayout} claudexAppearance={claudexAppearance} locale={locale}
            workspaceContext={workspaceContext} composerCatalog={composerCatalog} draftRoot={draftRoot} choices={choices}
            selectedComposerModel={selectedComposerModel} startPageActions={workspace.startPageActions} recentProjects={workspace.recentProjects} liveSessions={liveSessions}
            selectSession={selectSession} chooseWorkspace={chooseWorkspace} remoteDialogOpen={workspace.remoteDialogOpen} setRemoteDialogOpen={setRemoteDialogOpen}
            setRemoteAdapter={workspace.setRemoteAdapter} updateChoices={updateChoices} setPanel={setPanel} busy={busy} runError={runError}
            creatingSession={activity.creatingSession} activeId={activeId} stoppingSessions={stoppingSessions} handleStop={handleStop} sessionCommands={sessionCommands}
            handleRefreshAll={handleRefreshAll} composer={composerShared} workspaceKey={!activeId && preserveDefaultDraftScope ? 'default' : commandRoot || 'default'}
            commandRoot={commandRoot} starterWorkspaceKey={preserveDefaultDraftScope ? 'default' : commandRoot || 'default'} composerModelReady={composerModelReady}
            composerCatalogLoading={composerCatalogLoading} composerCatalogError={composerCatalogError} refreshComposerCatalog={refreshComposerCatalog}
            onSend={(text, input, onAccepted) => handleCreate(text, input, onAccepted)} appendTextToComposer={appendTextToComposer} notice={startNotice}
          />
        </div>
      )}
    </SessionPaneWorkbench>
  );
}
