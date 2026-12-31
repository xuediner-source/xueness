/**
 * Xueness workbench container — chat-first.
 *
 * Wires the data layer (xuenessWorkbench.ts) to the views. The view owns no
 * IO; this file owns no styling beyond structural seams. Every action here is
 * a real round trip through the Xueness API: a button only exists if it has a
 * handler, and a failed call renders the server's error instead of silently
 * doing nothing.
 *
 * Information architecture mirrors the inherited ZCode shell: a dark sidebar
 * (new-task / search actions, task list, footer) plus a chat-first main area —
 * a centered hero composer when no task is selected, the conversation when one
 * is. Secondary views (files/diff/directory/providers/usage/memory/settings)
 * hang off the conversation header switcher and the sidebar footer, not tabs.
 *
 * The container is a composition: state, effects and actions live in hooks
 * next to the plugin that owns them (sessions, settings, files, providers,
 * desktop), and the large view bodies are plugin components. What stays here
 * is panel / session navigation with its history, plugin slot wiring, and the
 * shell layout.
 */
// Stylesheet order. Within a cascade layer the later sheet wins ties, so the
// sheets of the components this container mounts keep a fixed order here
// (between styles.css and styles/workbench.css in App.tsx) instead of
// following whichever module happens to import them first.
import "./plugins/sessions/ContextUsageRing.css";
import "./ui/select.css";
import "./plugins/sessions/session-header.css";
import "./plugins/sessions/ApprovalChoiceMenu.css";
import "./plugins/desktop/desktop-titlebar.css";
import "./plugins/sessions/sessions.css";
import "./ui/code-preview.css";
import "./ui/code-content.css";
import "./plugins/sessions/CurrentTurnInput.css";
import "./plugins/sessions/ComposerCapabilityMenu.css";
import "./plugins/sessions/ComposerRecovery.css";
import "./styles/start-page.css";
import "./styles/usage-quick-card.css";
import "./plugins/sessions/task-list.css";
import "./plugins/sessions/sidebar-resize.css";
import "./plugins/sessions/chat-stage.css";
import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ChevronDown, UserRound } from "lucide-react";
import { t as tr, useLocale, setLocale } from './i18n';
import { loadMemoryTracks, type MemoryTrack } from "./xuenessWorkspace";
import { useCapabilitySections, useWorkbenchPanelNavigation, type WorkbenchPanel } from "./xuenessPluginRegistry";
import type { CapabilitySectionProps } from "./XuenessCapabilitiesPanel";
import { Shell } from "./XuenessShell";
import { IconBack, IconGear } from "./ui/icons";
import { Select } from "./ui/Select";
import { RegionBoundary } from "./ui/primitives";
import { CodeDisplayProvider } from "./ui/codeDisplaySettings";
import { FeatureUnavailable, ServiceUnavailable, usePanelResource, usePluginCatalog } from "./plugins/shared";
import { useWorkbenchSettings } from "./plugins/settings/useWorkbenchSettings";
import { useWorkbenchGlobalShortcuts } from './plugins/settings/workbenchShortcutActions';
import { DesktopPermissionOnboarding, DesktopUpdates, SkillsSection, StateRepairNotice, WhatsNewNotice } from "./plugins/settings/workbenchSettingsViews";
import { usePanelHistory } from "./plugins/settings/usePanelHistory";
import { useWorkbenchFiles } from "./plugins/files/useWorkbenchFiles";
import { useDefaultModelSelection } from "./plugins/providers/useDefaultModelSelection";
import { lightweightLayoutActive, useLightweightWorkbench } from "./plugins/providers/useLightweightWorkbench";
import { buildDesktopTitlebar, canTalk, DesktopWorkbenchBridges, TalkButton } from "./plugins/desktop/DesktopWorkbenchHost";
import { useTerminalLifecycle } from './plugins/terminal/terminalLifecycle';
import { useBrowserLifecycle } from './plugins/browser/browserLifecycle';
import { useComposerAttachmentLifecycle } from './plugins/sessions/composerAttachmentLifecycle';
import type { ComposerDraftState } from "./plugins/sessions/composerTypes";
import { useCommandPaletteState } from "./plugins/sessions/commandPaletteState";
import { WorkbenchViewSwitcher } from "./plugins/sessions/WorkbenchViewSwitcher";
import { usePrimarySidePanelBinding } from './plugins/sessions/paneSidePanelBinding';
import { useSessionActivity } from "./plugins/sessions/workbenchSessionState";
import { useSessionCoreHooks } from "./plugins/sessions/useSessionCoreHooks";
import { usePluginSpace } from "./plugins/sessions/usePluginSpace";
import { useWorkspaceSelection } from "./plugins/sessions/useWorkspaceSelection";
import { WorkbenchComposerControls, WorkbenchWorkspaceContext, useWorkbenchComposerProps } from "./plugins/sessions/WorkbenchComposerControls";
import { WorkbenchCommandPalette, WorkbenchDialogs } from "./plugins/sessions/WorkbenchDialogs";
import { WorkbenchPrimaryStage, preloadWorkbenchConversation } from "./plugins/sessions/WorkbenchPrimaryStage";
import { WorkbenchSessionHeader } from "./plugins/sessions/WorkbenchSessionHeader";
import { useWorkbenchSidebarSlots } from "./plugins/sessions/WorkbenchSidebar";
import { WorkbenchNotice } from "./plugins/sessions/WorkbenchNotice";
import { preloadViews } from "./plugins/settings/preloadViews";
import { ViewLoading } from "./ui/ViewLoading";
import { ContextMenuHost } from "./ui/contextMenu";
import { FileActionsContext, useFileMenus } from "./plugins/files/fileActions";
import { useFileActions } from "./plugins/files/useFileActions";
import { useActivityPolling } from "./plugins/sessions/running/activityStore";
export { evaluateWorkbenchGlobalKey, type WorkbenchGlobalKeyAction } from './plugins/settings/workbenchShortcutActions';
export { shouldIgnoreSessionResponse, createCleanSessionTransientState } from './plugins/sessions/workbenchSessionState';
export { composerModelRecoveryFor, shouldPreservePersistedDefaultDraftScope, shouldHydrateEmptyPrimaryDraftScope } from './plugins/sessions/workbenchDrafts';

const RunningNoteStack = lazy(() => import("./plugins/sessions/running/RunningNoteStack").then(module => ({ default: module.RunningNoteStack })));
const PictureViewer = lazy(() => import("./ui/PictureViewer").then(module => ({ default: module.PictureViewer })));
const WorkbenchSecondaryPanel = lazy(() => import("./plugins/settings/WorkbenchSecondaryPanels").then(module => ({ default: module.WorkbenchSecondaryPanel })));

export function XuenessWorkbenchContainer() {
  const locale = useLocale();
  useEffect(() => { document.documentElement.lang = locale === "zh" ? "zh-CN" : "en"; }, [locale]);
  const { pluginCatalog, pluginCatalogLoading, pluginCatalogReady, pluginCatalogError, serviceUnavailable, isPluginEffective, pluginEffectiveRef, isSessionsEffective,
    refreshPluginCatalog, togglePlugin } = usePluginCatalog();
  useComposerAttachmentLifecycle(isPluginEffective('sessions'));
  useTerminalLifecycle(isPluginEffective('terminal'), isPluginEffective('remote'));
  useBrowserLifecycle(isPluginEffective('browser'));
  const activity = useSessionActivity();
  const { error, setError, setRunError, busy, stoppingSessions } = activity;

  // -- navigation: the visible panel and the primary session, with back / forward history
  const [activeId, setActiveId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('session')?.trim() || '';
    return /^[0-9a-f]{32}$/i.test(raw) ? raw.toLowerCase() : null;
  });
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const composerDraftStore = useRef(new Map<string, ComposerDraftState>());
  const { panel, setPanel, historyPosition, navigateHistory } = usePanelHistory(activeId, setActiveId, busy);
  const { pluginAvailability, allowedPanels, canShowPanel, panelLabels, panelOptions } = useWorkbenchPanelNavigation({
    pluginCatalog, pluginCatalogReady, isPluginEffective, panel, setPanel,
  });
  const [sidebarToggleToken, setSidebarToggleToken] = useState(0);
  const [heroFocusTick, setHeroFocusTick] = useState(0);
  const [contextSidepaneOpen, setContextSidepaneOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  useEffect(() => { setShareDialogOpen(false); }, [activeId]);

  // -- plugin state, each in its owner's hook -------------------------------
  const settings = useWorkbenchSettings({ isPluginEffective, pluginEffectiveRef, pluginCatalog, effectiveIds: pluginAvailability.effectiveIds });
  const { settingsValues, settingsSection, shortcutBindings, handleUpdateSetting } = settings;
  const heroInputRef = useRef<HTMLElement | null>(null);
  const palette = useCommandPaletteState(isPluginEffective);
  const { setCommandOpen, openCommandPalette } = palette;
  const filesPanel = useWorkbenchFiles({ activeId, activeIdRef, panel, isPluginEffective, pluginEffectiveRef });
  const sessionCore = useSessionCoreHooks({
    activeId, activeIdRef, setActiveId, setPanel, locale, isPluginEffective, pluginEffectiveRef, pluginCatalogReady, pluginCatalog,
    activity, settings, loadFileCandidates: filesPanel.loadFileCandidates, composerDraftStore, heroInputRef, heroFocusTick,
    setHeroFocusTick, setCommandOpen,
  });
  const { data, composer, appendTextToComposer, fork, panes, selectSession, runActions, handleCreate, listActions,
    activeSessionRunning, startNewTask, composerModelReady, activeRuntimeProfile, contextReading, livePermissions } = sessionCore;
  const { session, dataErrors, sessions, liveSessions, refreshList } = data;
  const { choices, composerCatalog, draftRoot, loadedSessionChoices } = composer;
  const { handleStop, runPermission } = runActions;
  const { handleRefreshAll } = listActions;
  const defaultModel = useDefaultModelSelection({ choices, isPluginEffective, setPanel, setError });
  useWorkbenchGlobalShortcuts({ settingsValues, isPluginEffective, panel, busy, setPanel, startNewTask, openCommandPalette, setSidebarToggleToken, handleRefreshAll, handleUpdateSetting });

  // Panel summaries load each time their panel (or settings section) opens.
  const memoryTracks = usePanelResource<MemoryTrack[]>((panel === "memory" || (panel === "settings" && settingsSection === "memory")) && isPluginEffective("memory"), loadMemoryTracks, [], [panel, settingsSection, isPluginEffective]);

  const composerRunning = activeSessionRunning;
  // 轻量档极简布局由 providers 插件拥有：档位生效且插件可用才切换挂载。
  const lightweightLayout = lightweightLayoutActive(activeRuntimeProfile, isPluginEffective("providers"));
  useLightweightWorkbench({ lightweightLayout, panel, setPanel, isPluginEffective, composerRunning, activeId, stoppingSessions, handleStop, heroInputRef });
  const [goalEditorOpen, setGoalEditorOpen] = useState(false);
  const [deliveryEditorRequest, setDeliveryEditorRequest] = useState<{ id: string; version: number } | null>(null);
  useEffect(() => setGoalEditorOpen(false), [activeId]);
  const workspace = useWorkspaceSelection({ panel, setPanel, lightweightLayout, activeId, session, busy, isPluginEffective, pluginEffectiveRef, settings, composer,
    composerDraftStore, startNewTask, setHeroFocusTick });
  const { remoteAdapter, setRemoteDialogOpen, chooseWorkspace } = workspace;
  const { receiveFocusedIdentity, scopedSidePanel } = usePrimarySidePanelBinding({ activeId, remoteChoice: choices.remote, session, remoteAdapter, isPluginEffective });

  const openSettings = (section: string) => { settings.setSettingsSection(section); setPanel("settings"); };
  // -- primary composers & plugin slots --------------------------------------
  const { composerShared, composerStartActions, composerModelRecovery, hydrateEmptyPrimaryDraftScope } = useWorkbenchComposerProps({ composer, isPluginEffective, activeId,
    setPanel, setGoalEditorOpen, composerRunning, composerModelReady, composerDraftStore, heroInputRef, settingsValues, shortcutBindings, files: filesPanel.files,
    controls: <WorkbenchComposerControls composer={composer} defaultModel={defaultModel} isPluginEffective={isPluginEffective} setPanel={setPanel} activeId={activeId}
      session={session} busy={busy} branchBusy={workspace.branchBusy} composerRunning={composerRunning} livePermissions={livePermissions} contextReading={contextReading}
      settingsValues={settingsValues} openSettings={openSettings} /> });
  const workspaceContext = <WorkbenchWorkspaceContext composer={composer} workspace={workspace} isPluginEffective={isPluginEffective} busy={busy} setRunError={setRunError} />;

  const { capSections, loadCapSlot, capDialog, setCapDialog, capDialogError, capDialogBusy, handleCapSubmit } = useCapabilitySections({
    isPluginEffective, capabilityKinds: pluginAvailability.capabilityKinds, panel, settingsSection,
    renderers: { skills: (props: CapabilitySectionProps) => <Suspense fallback={null}><SkillsSection {...props} /></Suspense> },
  });

  const viewSwitcher = <WorkbenchViewSwitcher<WorkbenchPanel> value={panel} onChange={setPanel} options={panelOptions(lightweightLayout)} />;
  const sessionHeader = (splitControls?: React.ReactNode) => <WorkbenchSessionHeader splitControls={splitControls}
    session={session} activeId={activeId} panel={panel} panelLabel={panelLabels[panel]} viewSwitcher={viewSwitcher}
    lightweightLayout={lightweightLayout} busy={busy} activeSessionRunning={activeSessionRunning} isPluginEffective={isPluginEffective}
    beginFork={fork.beginFork} contextSidepaneOpen={contextSidepaneOpen} setContextSidepaneOpen={setContextSidepaneOpen}
    setDeliveryEditorRequest={setDeliveryEditorRequest} setShareDialogOpen={setShareDialogOpen} listActions={listActions} sessions={liveSessions} selectSession={selectSession}
    running={{ model: sessionCore.selectedComposerModel, setPanel, openSettings: isPluginEffective("settings") ? () => setPanel("settings") : undefined,
      info: { rows: data.displayTimelineRows, filesEnabled: isPluginEffective("files"), onOpenFile: path => { void filesPanel.handleSelectFile(path); setPanel("files"); }, ...isPluginEffective("files") ? { onBrowseFiles: () => setPanel("files") } : {} } }} />;

  // Optional plugins declaring `<id>.stage` own an independent space (their panel, and for the Tavern its stage-rendered chats).
  const stagePlugins = pluginCatalog.filter(plugin =>
    plugin.effective
    && plugin.features?.some(feature => feature.id === `${plugin.id}.stage`)
    && plugin.panels.some(item => canShowPanel(item as WorkbenchPanel)),
  );
  const activeStagePlugin = stagePlugins.find(plugin =>
    plugin.panels.includes(panel)
    || (session?.presentation?.stage === true && session.presentation.plugin === plugin.id),
  ) ?? stagePlugins[0] ?? null;
  const activeStagePanel = (activeStagePlugin?.panels.find(item => canShowPanel(item as WorkbenchPanel)) ?? null) as Exclude<WorkbenchPanel, "chat"> | null;
  const { space: tavernSpace, stage: stagePresentation } = usePluginSpace({
    panel, activeId, session, page: activeStagePanel,
    effective: isPluginEffective("sessions") && activeStagePlugin !== null && activeStagePanel !== null,
  });
  const openTavernSession = (id: string, modelId?: string | null) => { selectSession(id); if (!sessions.some(item => item.id === id)) void refreshList(); if (modelId) { loadedSessionChoices.current = id; composer.selectProviderForCurrentRun(modelId); } setPanel("chat"); };
  const secondaryPanel = (which: Exclude<WorkbenchPanel, "chat">) => <WorkbenchSecondaryPanel which={which}
    panel={panel} setPanel={setPanel} activeId={activeId} activeIdRef={activeIdRef} session={session} busy={busy} locale={locale} isPluginEffective={isPluginEffective} settings={settings}
    capabilityKinds={pluginAvailability.capabilityKinds} capSections={capSections} loadCapSlot={loadCapSlot} pluginCatalog={pluginCatalog} pluginCatalogLoading={pluginCatalogLoading}
    pluginCatalogError={pluginCatalogError} refreshPluginCatalog={refreshPluginCatalog} togglePlugin={togglePlugin} composer={composer} defaultModel={defaultModel} filesPanel={filesPanel} memoryTracks={memoryTracks}
    scopedSidePanel={scopedSidePanel} activeRuntimeProfile={activeRuntimeProfile} lightweightLayout={lightweightLayout} startNewTask={startNewTask} openWorkspace={root => chooseWorkspace(root, false, true)} appendTextToComposer={appendTextToComposer} setRemoteDialogOpen={setRemoteDialogOpen}
    selectSession={selectSession} handleCreate={handleCreate} handleStop={handleStop} openTavernSession={openTavernSession} />;

  const secondaryContent = panel !== 'chat' && panel !== 'settings' ? canShowPanel(panel) && (!lightweightLayout || panel !== 'subagents')
    ? secondaryPanel(panel) : <FeatureUnavailable feature={panelLabels[panel]} onManage={() => setPanel('plugins')} /> : null;

  const { claudexAppearance, shellSidebarProps } = useWorkbenchSidebarSlots({
    panel, tavernSpace, activeId, busy, isPluginEffective, pluginEffectiveRef, settings, allowedPanels, canShowPanel, panelLabels,
    setPanel, startNewTask, openCommandPalette, liveSessions, composerCatalog, workspace, listActions, selectSession, openPluginSession: openTavernSession, setError, refreshList,
  });
  useEffect(() => {
    if (activeId) preloadWorkbenchConversation();
  }, [activeId]);
  useEffect(() => pluginCatalogReady ? preloadViews() : undefined, [pluginCatalogReady]);
  const fileActions = useFileActions({ activeId, session, filesPanel, isPluginEffective, setPanel, appendTextToComposer });
  useFileMenus(fileActions);
  useActivityPolling(isPluginEffective("sessions") && pluginCatalogReady, activity.runRequestSessions.size > 0 || liveSessions.some(item => item.status === "running"));

  return (
    <CodeDisplayProvider settings={settingsValues.codePreviewSettings} dark={settings.darkTheme}>
      <FileActionsContext.Provider value={fileActions}>
      {isPluginEffective('onboarding') && isPluginEffective('desktop') && <Suspense fallback={null}>
        <DesktopPermissionOnboarding enabled={isPluginEffective('onboarding')} desktopEnabled={isPluginEffective('desktop')} />
      </Suspense>}
      <DesktopWorkbenchBridges isPluginEffective={isPluginEffective} busy={busy} activeId={activeId} locale={locale}
        dark={settings.darkTheme} sessions={liveSessions} onNew={startNewTask} onSession={panes.selectTraySession} onPanel={setPanel}
        onVoiceSettings={() => { void import('./plugins/settings/HelperSettings').then(({ showHelper }) => { showHelper('voice'); settings.setSettingsSection('helpers'); setPanel('settings'); }); }} />
      <Shell
        titlebar={buildDesktopTitlebar({ isPluginEffective, busy, historyPosition, navigateHistory, panel, tavernSpace, setSidebarToggleToken, setPanel,
          viewSwitcher: <WorkbenchViewSwitcher<WorkbenchPanel> layout="list" value={panel} onChange={setPanel} options={panelOptions(lightweightLayout)} /> })}
        visualizationsEnabled={isPluginEffective("skills")}
        navigationKey={`${panel}:${activeId ?? ""}:${palette.commandOpen}:${workspace.workspacePicking}:${heroFocusTick}`}
        sidebarToggleToken={sidebarToggleToken}
        initialSidebarCollapsed={lightweightLayout}
        sidebarPersistenceEnabled={isPluginEffective('sessions')}
        canGoBack={!busy && historyPosition.cursor > 0}
        canGoForward={!busy && historyPosition.cursor < historyPosition.length - 1}
        onGoBack={() => navigateHistory(-1)}
        onGoForward={() => navigateHistory(1)}
        {...shellSidebarProps}
        sidebarFooter={
          <>
            <DesktopUpdates compact enabled={isPluginEffective('updates') && isPluginEffective('desktop')} onManage={() => { settings.setSettingsSection('updates'); setPanel('settings'); }} />
            <details className="xn-sidebar-account">
              <summary aria-label={tr("账户菜单")} title={tr("账户菜单")}><span className="xn-sidebar-account__avatar" aria-hidden="true"><UserRound size={16} /></span><span>Xueness</span><ChevronDown size={12} /></summary>
              <div className="xn-sidebar-account__menu">
                <Select aria-label="Language / 语言" value={locale} onChange={e => { setLocale(e.target.value as "zh" | "en"); void handleUpdateSetting("language", e.target.value); }}><option value="zh">中文简体</option><option value="en">English</option></Select>
                <button type="button" onClick={() => setPanel("plugins")}>{tr("插件管理")}</button>
                {isPluginEffective("workflows") && <button type="button" onClick={() => setPanel("workflows")}>{tr("工作流与后台任务")}</button>}
              </div>
            </details>
            {isPluginEffective("geodesic") && isPluginEffective("desktop") && canTalk() && <Suspense fallback={null}><TalkButton /></Suspense>}
            {isPluginEffective("settings") && <button type="button" className="xn-sidebar-footer__action" aria-label={tr("打开设置")} title={tr("设置")} data-sidebar-navigate="true" onClick={() => setPanel("settings")}><IconGear size={16} /></button>}
          </>
        }
      >
        <WorkbenchCommandPalette palette={palette} sessions={sessions} busy={busy} isPluginEffective={isPluginEffective}
          startNewTask={startNewTask} setPanel={setPanel} handleRefreshAll={handleRefreshAll} selectSession={selectSession}
          setConversationFindRequest={data.setConversationFindRequest} views={panelOptions(lightweightLayout)} files={activeId ? filesPanel.files : []} loadFiles={activeId && isPluginEffective("files") ? () => { void filesPanel.loadFileCandidates(activeId); } : undefined}
          onOpenFile={activeId && isPluginEffective("files") ? path => { void filesPanel.handleSelectFile(path); setPanel("files"); } : undefined} />

        <WorkbenchNotice error={error} dataError={dataErrors.active || dataErrors.list} busy={busy} onRetry={() => { setError(""); void handleRefreshAll(); }} onClose={() => setError("")} />

        {isPluginEffective("settings") && <Suspense fallback={null}><StateRepairNotice /></Suspense>}

        <RegionBoundary resetKey={`${panel}:${activeId ?? "hero"}`} onReload={() => window.location.reload()} onRecover={() => setPanel("plugins")}>
          <Suspense fallback={<ViewLoading />}>
            {serviceUnavailable && panel !== "plugins" ? (
              <ServiceUnavailable detail={pluginCatalogError} busy={pluginCatalogLoading} onRetry={() => void refreshPluginCatalog()} />
            ) : !pluginCatalogReady && panel === "chat" ? (
              // Until the catalog arrives nobody knows what is switched off, so nothing may be called unavailable yet.
              <ViewLoading />
            ) : panel === "settings" ? secondaryPanel("settings") : !isPluginEffective("sessions") ? panel === 'chat' ? (
              <FeatureUnavailable feature={tr("会话")} onManage={() => setPanel("plugins")} />
            ) : (
              <div className="xn-secondary-view">
                <div className="xn-secondary-view__bar">
                  <button type="button" className="xn-secondary-view__back" onClick={() => setPanel("chat")}>
                    <IconBack size={14} />{tr("返回会话")}</button>
                  <span className="xn-secondary-view__title">{panelLabels[panel]}</span>
                  <div className="xn-secondary-view__switcher">{viewSwitcher}</div>
                </div>
                <div className="xn-secondary-view__body">{secondaryContent}</div>
              </div>
            ) : (
              <WorkbenchPrimaryStage
                panel={panel} setPanel={setPanel} openSettings={openSettings} activeId={activeId} locale={locale} isPluginEffective={isPluginEffective}
                effectivePluginIds={pluginAvailability.effectiveIds} isSessionsEffective={isSessionsEffective} settingsValues={settingsValues}
                shortcutBindings={shortcutBindings} lightweightLayout={lightweightLayout} claudexAppearance={claudexAppearance}
                composerShared={composerShared} composerModelRecovery={composerModelRecovery} hydrateEmptyPrimaryDraftScope={hydrateEmptyPrimaryDraftScope}
                onConfigureModels={composerStartActions.onModels} workspaceContext={workspaceContext}
                startNotice={isPluginEffective("updates") && isPluginEffective("settings") && settings.settingsHaveLoaded.current && liveSessions.length > 0
                  ? <Suspense fallback={null}><WhatsNewNotice seen={settingsValues.whatsNewSeen} onSeen={id => { void handleUpdateSetting("whatsNewSeen", id); }} onOpen={setPanel} canOpen={canShowPanel} /></Suspense> : null}
                sessionHeader={sessionHeader} secondaryContent={secondaryContent} tavernSpace={tavernSpace} stagePresentation={stagePresentation}
                activeStagePanel={activeStagePanel} activeStagePanelLabel={activeStagePanel ? panelLabels[activeStagePanel] : null}
                tavernPanel={tavernSpace && activeStagePanel && panel === activeStagePanel ? secondaryPanel(activeStagePanel) : null} openTavernSession={openTavernSession}
                receiveFocusedIdentity={receiveFocusedIdentity} activity={activity} sessionCore={sessionCore} workspace={workspace}
                filesPanel={filesPanel} shareDialogOpen={shareDialogOpen} setShareDialogOpen={setShareDialogOpen}
                goalEditorOpen={goalEditorOpen} setGoalEditorOpen={setGoalEditorOpen} deliveryEditorRequest={deliveryEditorRequest}
                contextSidepaneOpen={contextSidepaneOpen} setContextSidepaneOpen={setContextSidepaneOpen}
              />
            )}
          </Suspense>
        </RegionBoundary>

        <WorkbenchDialogs
          workspace={workspace} chooseWorkspace={chooseWorkspace} draftRoot={draftRoot} catalogRoot={composerCatalog.root}
          isPluginEffective={isPluginEffective} listActions={listActions} capDialog={capDialog} setCapDialog={setCapDialog}
          capDialogBusy={capDialogBusy} capDialogError={capDialogError} handleCapSubmit={handleCapSubmit}
          permissionDialog={runPermission.dialog} fork={fork} sessionTitles={sessions.map(item => item.title ?? "")}
        />
      </Shell>
      <ContextMenuHost />
      <Suspense fallback={null}><PictureViewer /></Suspense>
      <Suspense fallback={null}><RunningNoteStack enabled={isPluginEffective("sessions") && settingsValues.runningNoticesEnabled !== false} activeId={activeId} panel={panel} setPanel={setPanel} selectSession={selectSession} canShow={canShowPanel} /></Suspense>
      </FileActionsContext.Provider>
    </CodeDisplayProvider>
  );
}
