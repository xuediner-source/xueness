/**
 * Workbench sidebar: the action lists (sidebar, Claudex rail and its menus)
 * and the session list with its archive. Each entry appears only while the
 * plugin behind it is effective. Moved unchanged out of
 * XuenessWorkbenchContainer.
 */
import React, { lazy, Suspense, useRef } from "react";
import { Aperture, Beer, Blocks, Bot, CalendarClock, CircleHelp, Folder, GitBranch, House, Library, MessagesSquare, Spline, SquarePen } from "lucide-react";
import { t as tr } from "../../i18n";
import type { ComposerCatalog } from "../../xuenessComposer";
import type { SessionSummary } from "../../xuenessWorkbench";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import { resolveShortcutBinding } from "../../xuenessShortcutCommands";
import { resolveHostPlatform } from "../../xuenessShortcutDisplay";
import { SidebarActions, type ShellProps, type SidebarAction } from "../../XuenessShell";
import { IconGear, IconNewTask, IconSearch } from "../../ui/icons";
import { hasProjectExplorer, openProjectExplorer } from '../desktop/projectExplorer';
import { normalizeColorPalette } from "../settings/themeBoot";
import type { WorkbenchSettings } from "../settings/useWorkbenchSettings";
import { BotsInSidebar, listedElsewhere } from "./BotsSlot";
import { ClaudexSidebarHeader, ClaudexSidebarRail } from "./ClaudexSidebar";
import { SidebarResizeHandle, useSessionSidebarWidth } from "./SidebarResizeHandle";
import { XuenessTaskList, type SidebarPreferences } from "./XuenessTaskList";
import type { SessionListActions } from "./useSessionListActions";
import type { WorkspaceSelection } from "./useWorkspaceSelection";

const ArchivedSessions = lazy(() => import('./ArchivedSessions').then(module => ({ default: module.ArchivedSessions })));

type SidebarActionInput = {
  isPluginEffective: (id: string) => boolean;
  claudexAppearance: boolean;
  shortcutBindings: Record<string, string>;
  allowedPanels: WorkbenchPanel[];
  canShowPanel: (panel: WorkbenchPanel) => boolean;
  panelLabels: Record<WorkbenchPanel, string>;
  setPanel: (panel: WorkbenchPanel) => void;
  startNewTask: () => void;
  openCommandPalette: (returnFocusTo?: HTMLElement | null) => void;
};

export function buildSidebarActions({ isPluginEffective, claudexAppearance, shortcutBindings, allowedPanels, canShowPanel, panelLabels, setPanel, startNewTask, openCommandPalette }: SidebarActionInput) {
  const sidebarActions: SidebarAction[] = [
    ...(isPluginEffective("sessions") ? [
      { id: "new-task", icon: claudexAppearance ? <SquarePen size={16} /> : <IconNewTask size={16} />, label: tr(claudexAppearance ? "新聊天" : "新建任务"), shortcut: resolveShortcutBinding("new-session", shortcutBindings), onClick: startNewTask },
      { id: "search", icon: <IconSearch size={15} />, label: tr("搜索"), shortcut: resolveShortcutBinding("command-palette", shortcutBindings), onClick: (event: React.MouseEvent<HTMLButtonElement>) => openCommandPalette(event.currentTarget) },
    ] : []),
    // The downloaded Tavern takes this place on the home page; without it the home page keeps its basic entries.
    // Context Lens stays in the top bar's views.
    ...(isPluginEffective("tavern") && canShowPanel("tavern") ? [{ id: "tavern", icon: <Beer size={16} />, label: tr("酒馆"), onClick: () => setPanel("tavern") }] : []),
    ...(isPluginEffective("comfyui") && canShowPanel("comfyui") ? [{ id: "comfyui", icon: <Aperture size={16} />, label: tr("画室"), onClick: () => setPanel("comfyui") }] : []),
    ...(isPluginEffective("geodesic") && canShowPanel("geodesic") ? [{ id: "geodesic", icon: <Spline size={16} />, label: tr("测地线"), onClick: () => setPanel("geodesic") }] : []),
    ...(isPluginEffective("automation") ? [{ id: "automations", icon: <CalendarClock size={16} />, label: tr("自动化"), onClick: () => setPanel("automations") }] : []),
    // Memory Ocean and Swarm are tabs in the top bar (WorkbenchViewSwitcher), in both appearances.
    ...(isPluginEffective("extensions") ? [{ id: "marketplace", icon: <Blocks size={16} />, label: tr("插件市场"), onClick: () => setPanel("marketplace") }] : []),
  ];

  const railActions: SidebarAction[] = [
    { id: 'home', icon: <House size={18} />, label: tr('首页'), onClick: startNewTask },
    ...(isPluginEffective('sessions') ? [{ id: 'chat', icon: <MessagesSquare size={18} />, label: tr('搜索会话'), onClick: (event: React.MouseEvent<HTMLButtonElement>) => openCommandPalette(event.currentTarget) }] : []),
    ...sidebarActions.filter(action => action.id === 'automations'),
    ...(canShowPanel('capabilities') ? [{ id: 'capabilities', icon: <Library size={18} />, label: tr('能力'), onClick: () => setPanel('capabilities') }] : []),
  ];
  const railSecondaryActions: SidebarAction[] = [
    ...(isPluginEffective('git') ? [{ id: 'git', icon: <GitBranch size={18} />, label: tr('Git'), onClick: () => setPanel('git') }] : []),
    ...sidebarActions.filter(action => action.id === 'marketplace'),
  ];
  const railMoreActions: SidebarAction[] = allowedPanels.filter(id => !['chat','capabilities','memory','swarm','git','automations','marketplace','settings'].includes(id)).map(id => ({
    id, icon: id === 'files' || id === 'directory' ? <Folder size={16} /> : id === 'subagents' ? <Bot size={16} /> : <CircleHelp size={16} />,
    label: panelLabels[id], onClick: () => setPanel(id),
  }));
  const sidebarMenuActions: SidebarAction[] = [...sidebarActions.filter(action => action.id !== 'search'),
    ...(isPluginEffective('settings') ? [{ id: 'settings', icon: <IconGear size={16} />, label: tr('设置'), onClick: () => setPanel('settings') }] : []),
    { id: 'plugins', icon: <Blocks size={16} />, label: tr('插件管理'), onClick: () => setPanel('plugins') },
  ];
  return { sidebarActions, railActions, railSecondaryActions, railMoreActions, sidebarMenuActions };
}

type WorkbenchSidebarProps = {
  sidebarActions: SidebarAction[];
  claudexAppearance: boolean;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  liveSessions: SessionSummary[];
  activeId: string | null;
  busy: boolean;
  composerCatalog: ComposerCatalog;
  workspace: WorkspaceSelection;
  settings: WorkbenchSettings;
  listActions: SessionListActions;
  selectSession: (id: string) => void;
  setError: (message: string) => void;
  refreshList: () => Promise<void>;
  /** The bots of the ensemble plugin, above everything else that was talked about. */
  bots?: { page: boolean; onOpen: (id: string) => void; onPage: () => void };
};

/** Where tasks and projects are kept. Folding and sorting are ways of looking and need no undo. */
const placement = ({ groups, hiddenProjectRoots, pinnedProjectRoots, projectLabels, projectSections }: SidebarPreferences): Partial<SidebarPreferences> =>
  ({ groups, hiddenProjectRoots, pinnedProjectRoots, projectLabels, projectSections });

/** Sidebar body outside settings: actions, the session list and the archive. */
export function WorkbenchSidebar({ sidebarActions, claudexAppearance, isPluginEffective, pluginEffectiveRef, liveSessions, activeId, busy, composerCatalog,
  workspace, settings, listActions, selectSession, setError, refreshList, bots }: WorkbenchSidebarProps) {
  const { workspacePickerOpener, setWorkspacePickerMode, setWorkspacePicking, chooseWorkspace } = workspace;
  const { settingsValues, setSettingsValues, handleUpdateSetting } = settings;
  const { archiveProject, requestRename, deleteById, togglePin, archivedOpen, setArchivedOpen, archivedRevision, history } = listActions;
  const preferences = useRef<SidebarPreferences>({});
  preferences.current = (settingsValues.sidebarPreferences as SidebarPreferences | undefined) ?? {};
  const savePreferences = (value: SidebarPreferences) => {
    if (pluginEffectiveRef.current('settings')) void handleUpdateSetting('sidebarPreferences', value);
    else setSettingsValues(previous => ({ ...previous, sidebarPreferences: value }));
  };
  return (
        <>
          <SidebarActions
            actions={claudexAppearance ? sidebarActions.filter(action => action.id === 'new-task') : sidebarActions}
          />
          {isPluginEffective("sessions") && <>
          {bots && <BotsInSidebar sessions={liveSessions} activeId={activeId} page={bots.page} onOpen={bots.onOpen} onPage={bots.onPage} />}
          {/* Tavern chats live in the Tavern's own space and bots above while those plugins are on; with them off the chats stay reachable here. */}
          <XuenessTaskList sessions={liveSessions.filter(item => !listedElsewhere(item, isPluginEffective))} activeId={activeId} busy={busy} compact={claudexAppearance}
            changesEnabled={isPluginEffective('files')}
            remoteEnabled={isPluginEffective('remote')}
            projectRoots={composerCatalog.roots.filter(root => root.path !== composerCatalog.isolatedRoot)}
            onAddProject={isPluginEffective("files") && isPluginEffective("settings") ? trigger => {
              if (busy) return;
              workspacePickerOpener.current = trigger;
              setWorkspacePickerMode("project");
              setWorkspacePicking(true);
            } : undefined}
            onStartProject={root => { chooseWorkspace(root, false, true); }}
            onOpenProjectExplorer={isPluginEffective('desktop') && isPluginEffective('files') && isPluginEffective('settings') && hasProjectExplorer()
              ? root => { void openProjectExplorer(root).catch(error => setError(error.message)); } : undefined}
            onArchiveProjectSessions={(root, ids) => { void archiveProject(root, ids); }}
            preferences={settingsValues.sidebarPreferences as SidebarPreferences | undefined}
            onPreferences={value => {
              if (!pluginEffectiveRef.current('sessions')) return;
              const before = placement(preferences.current), after = placement(value);
              savePreferences(value);
              if (JSON.stringify(before) === JSON.stringify(after)) return;
              const place = async (kept: Partial<SidebarPreferences>) => { savePreferences({ ...preferences.current, ...kept }); return true; };
              history.record({ done: tr('已调整侧栏的分组和项目'), undo: () => place(before), redo: () => place(after) });
            }}
            onSelect={selectSession}
            onRename={requestRename} onArchive={id => { void deleteById(id); }}
            onPin={(id, pinned) => { void togglePin(id, pinned); }}
            onOpenArchived={() => setArchivedOpen(previous => !previous)} />
          {archivedOpen && <Suspense fallback={null}><ArchivedSessions open disabled={busy} reloadKey={archivedRevision}
            onClose={() => setArchivedOpen(false)} onRestored={refreshList} /></Suspense>}
          </>}
        </>
  );
}

type WorkbenchSidebarSlotsInput = {
  panel: WorkbenchPanel;
  tavernSpace: boolean;
  activeId: string | null;
  busy: boolean;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  settings: WorkbenchSettings;
  allowedPanels: WorkbenchPanel[];
  canShowPanel: (panel: WorkbenchPanel) => boolean;
  panelLabels: Record<WorkbenchPanel, string>;
  setPanel: (panel: WorkbenchPanel) => void;
  startNewTask: () => void;
  openCommandPalette: (returnFocusTo?: HTMLElement | null) => void;
  liveSessions: SessionSummary[];
  composerCatalog: ComposerCatalog;
  workspace: WorkspaceSelection;
  listActions: SessionListActions;
  selectSession: (id: string) => void;
  /** Opens a conversation a plugin started, also one the list does not have yet. */
  openPluginSession: (id: string) => void;
  setError: (message: string) => void;
  refreshList: () => Promise<void>;
};

/** Sessions-owned Shell sidebar slots: appearance, sizing, rail, header and body. */
export function useWorkbenchSidebarSlots({
  panel, tavernSpace, activeId, busy, isPluginEffective, pluginEffectiveRef, settings, allowedPanels, canShowPanel, panelLabels,
  setPanel, startNewTask, openCommandPalette, liveSessions, composerCatalog, workspace, listActions, selectSession, openPluginSession, setError, refreshList,
}: WorkbenchSidebarSlotsInput): {
  claudexAppearance: boolean;
  shellSidebarProps: Pick<ShellProps, "sidebarWidth" | "sidebarResize" | "sidebarRail" | "sidebarHeader" | "sidebar">;
} {
  const { settingsLoading, settingsValues, shortcutBindings } = settings;
  const claudexAppearance = normalizeColorPalette(settingsLoading && typeof document !== 'undefined'
    ? document.documentElement.dataset.xnPalette : settingsValues.colorPalette) === 'claudex';
  const sidebarAppearance = claudexAppearance ? 'claudex' : 'xueness';
  const sidebarSizing = useSessionSidebarWidth(sidebarAppearance, isPluginEffective('sessions'));
  const { sidebarActions, railActions, railSecondaryActions, railMoreActions, sidebarMenuActions } = buildSidebarActions({
    isPluginEffective, claudexAppearance, shortcutBindings, allowedPanels, canShowPanel, panelLabels, setPanel, startNewTask, openCommandPalette,
  });
  const showClaudexChrome = claudexAppearance && panel !== 'settings' && !tavernSpace;
  const shellSidebarProps: Pick<ShellProps, "sidebarWidth" | "sidebarResize" | "sidebarRail" | "sidebarHeader" | "sidebar"> = {
    sidebarWidth: sidebarSizing.width,
    sidebarResize: isPluginEffective('sessions') && sidebarSizing.width !== undefined ? (
      <SidebarResizeHandle
        appearance={sidebarAppearance}
        width={sidebarSizing.width}
        min={sidebarSizing.limits.min}
        max={sidebarSizing.limits.max}
        onChange={sidebarSizing.onChange}
      />
    ) : undefined,
    sidebarRail: showClaudexChrome ? (
      <ClaudexSidebarRail
        actions={railActions}
        secondaryActions={railSecondaryActions}
        moreActions={railMoreActions}
        activeId={panel === 'chat' && !activeId ? 'home' : panel}
        platform={resolveHostPlatform()}
      />
    ) : undefined,
    sidebarHeader: showClaudexChrome ? (
      <ClaudexSidebarHeader
        search={sidebarActions.find(action => action.id === 'search')}
        platform={resolveHostPlatform()}
        menuActions={sidebarMenuActions}
        activity={liveSessions.filter(item => ['running', 'stopping', 'awaiting_user', 'needs_review', 'failed', 'provider_error'].includes(item.status)).slice(0, 12)}
        onSelectSession={selectSession}
      />
    ) : undefined,
    sidebar: panel === "settings" || tavernSpace ? null : (
      <WorkbenchSidebar
        sidebarActions={sidebarActions}
        claudexAppearance={claudexAppearance}
        isPluginEffective={isPluginEffective}
        pluginEffectiveRef={pluginEffectiveRef}
        liveSessions={liveSessions}
        activeId={activeId}
        busy={busy}
        composerCatalog={composerCatalog}
        workspace={workspace}
        settings={settings}
        listActions={listActions}
        selectSession={selectSession}
        setError={setError}
        refreshList={refreshList}
        bots={isPluginEffective("ensemble") && canShowPanel("ensemble") ? { page: panel === "ensemble", onOpen: openPluginSession, onPage: () => setPanel("ensemble") } : undefined}
      />
    ),
  };
  return { claudexAppearance, shellSidebarProps };
}
