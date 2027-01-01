import { voiceFor } from "../voice/voiceFor";
import React, { Suspense } from "react";
import { t as tr, tf } from "../../i18n";
import { ViewLoading } from "../../ui/ViewLoading";
import { get, type MemoryTrack, type XuenessPlugin } from "../../xuenessApi";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { CapabilityKind } from "../../xuenessCapabilities";
import type { CapabilitySectionProps } from "../../XuenessCapabilitiesPanel";
import type { WorkbenchSession } from "../../xuenessWorkbench";
import type { RuntimeProfile } from "../../xuenessComposer";
import { usePanelResource } from "../shared";
import { canRevealFiles, revealFile } from "../desktop/projectExplorer";
import type { useWorkbenchFiles } from "../files/useWorkbenchFiles";
import type { useDefaultModelSelection } from "../providers/useDefaultModelSelection";
import type { useComposerCatalog } from "../sessions/useComposerCatalog";
import type { WorkbenchSettings } from "./useWorkbenchSettings";
import type { resolvePaneSidePanelBinding } from "../sessions/paneSidePanelBinding";
import {
  BrowserPanel, CapabilitiesPanel, ContextLensPanel, DiffView, DirectoryBrowser, FileBrowser,
  ColabPanel, ComfyuiStudio, EnsemblePage, GeodesicPage, LocalDeployPage, MagpiePanel, MemoryOcean, ModelManager, ModelMonitorPanel, RemoteConnections, SubagentSidePane,
  SwarmPanel, TavernPanel, TerminalPanel, WorkbenchSettingsPanel, WorkflowPanel,
  XuenessAutomationsPanel, XuenessDiagnosticsPanel, XuenessGitView, XuenessMarketplace, XuenessMcpTools,
  XuenessPluginManager, XuenessUsageSettings,
} from "./workbenchSettingsViews";

// Panel history stays in the startup bundle; this table loads when a secondary panel first opens.
export { usePanelHistory } from "./usePanelHistory";

export type SecondaryPanelsInput = {
  panel: WorkbenchPanel;
  setPanel: (panel: WorkbenchPanel) => void;
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  session: WorkbenchSession | null;
  busy: boolean;
  locale: "zh" | "en";
  isPluginEffective: (id: string) => boolean;
  settings: WorkbenchSettings;
  capabilityKinds: CapabilityKind[];
  capSections: CapabilitySectionProps[];
  loadCapSlot: (kind: CapabilityKind) => Promise<void>;
  pluginCatalog: XuenessPlugin[];
  pluginCatalogLoading: boolean;
  pluginCatalogError: string;
  refreshPluginCatalog: () => Promise<void>;
  togglePlugin: (id: string, enabled: boolean) => Promise<void>;
  composer: ReturnType<typeof useComposerCatalog>;
  defaultModel: ReturnType<typeof useDefaultModelSelection>;
  filesPanel: ReturnType<typeof useWorkbenchFiles>;
  memoryTracks: ReturnType<typeof usePanelResource<MemoryTrack[]>>;
  scopedSidePanel: ReturnType<typeof resolvePaneSidePanelBinding>;
  activeRuntimeProfile: RuntimeProfile | undefined;
  lightweightLayout: boolean;
  startNewTask: () => void;
  /** Starts a new task in this folder. */
  openWorkspace: (root: string) => void;
  appendTextToComposer: (targetSessionId: string | null, text: string, workspaceRoot?: string) => void;
  setRemoteDialogOpen: (open: boolean) => void;
  selectSession: (id: string) => void;
  handleCreate: (text: string, input?: never, onAccepted?: () => void, tavernRef?: { plugin: "tavern"; id: string }) => Promise<boolean>;
  handleStop: () => Promise<void>;
  /** Opens a Tavern chat (in the Tavern's own stage) with the model its playthrough chose. */
  openTavernSession: (id: string, modelId?: string | null) => void;
};

function renderSecondaryPanel({
  panel, setPanel, activeId, activeIdRef, session, busy, locale, isPluginEffective, settings, capabilityKinds, capSections,
  loadCapSlot, pluginCatalog, pluginCatalogLoading, pluginCatalogError, refreshPluginCatalog, togglePlugin, composer, defaultModel,
  filesPanel, memoryTracks, scopedSidePanel, activeRuntimeProfile, lightweightLayout, startNewTask, openWorkspace, appendTextToComposer,
  setRemoteDialogOpen, selectSession, handleCreate, handleStop, openTavernSession,
}: SecondaryPanelsInput): React.ReactNode {
  const { settingsValues } = settings;
  const { refreshComposerCatalog } = composer;

  switch (panel) {
    case "remote":
      return <RemoteConnections onUse={() => { startNewTask(); setRemoteDialogOpen(true); }} />;
    case "subagents":
      return (
        <Suspense fallback={<ViewLoading />}>
          <SubagentSidePane
            sessionId={activeId}
            isOpen={true}
            onClose={() => setPanel("chat")}
            activeRuntimeProfile={activeRuntimeProfile}
            subagentsEnabled={isPluginEffective("subagents")}
            cancelOneEnabled={settingsValues.subagentCancelOneEnabled === true}
            lightweight={lightweightLayout}
            mode="panel"
            onStopSession={handleStop}
            onRequestResumeChild={taskId => {
              if (!activeId || !isPluginEffective("sessions") || !isPluginEffective("subagents")) return;
              appendTextToComposer(activeId, tf("请恢复已保留的子任务 {0}，沿用它的历史与只读权限，继续处理并收集结果。", [taskId]));
              setPanel("chat");
            }}
          />
        </Suspense>
      );
    case "plugins":
      return <XuenessPluginManager plugins={pluginCatalog} loading={pluginCatalogLoading} error={pluginCatalogError} onRefresh={refreshPluginCatalog} onToggle={togglePlugin} />;
    case "workflows":
      return <WorkflowPanel sessionId={activeId} subagentsEnabled={isPluginEffective("subagents")} />;
    case "terminal":
      return <TerminalPanel {...scopedSidePanel} fontSize={Number(settingsValues.terminalFontSize ?? 13)} fontFamily={String(settingsValues.terminalFontFamily ?? "system")} />;
    case "browser":
      return <BrowserPanel {...scopedSidePanel} waiting={Boolean(session?.id && session.id === scopedSidePanel.sessionId && session.pending?.length)} onOpenChat={() => setPanel("chat")} />;
    case "automations":
      return <XuenessAutomationsPanel offPeakEnabled={isPluginEffective("automation")} />;
    case "marketplace":
      return <XuenessMarketplace onInstalled={() => void refreshPluginCatalog()} onManagePlugins={() => setPanel("plugins")} />;
    case "magpie":
      return <MagpiePanel onModelsChanged={() => void refreshComposerCatalog()} onSelectModel={id => { composer.selectProviderForCurrentRun(id); setPanel("chat"); }} />;
    case "colab":
      return <ColabPanel onModelsChanged={() => void refreshComposerCatalog()} onSelectModel={id => { composer.selectProviderForCurrentRun(id); setPanel("chat"); }} />;
    case "comfyui":
      // The studio is a space of its own, like the Tavern: leaving it goes back to the conversation.
      return <ComfyuiStudio onOpenModels={() => setPanel("providers")} onAskInChat={text => { startNewTask(); appendTextToComposer(null, text); }} onExit={() => setPanel("chat")} />;
    case "geodesic":
      return <GeodesicPage onOpenModels={() => setPanel("providers")} onOpenPlugins={() => setPanel("plugins")} liveVoice={isPluginEffective("voice") ? voiceFor(() => { settings.setSettingsSection("helpers"); setPanel("settings"); }) : undefined} />;
    case "ensemble":
      // A bot's conversation is an ordinary one; it opens like any other.
      return <EnsemblePage onOpenSession={id => openTavernSession(id)} onOpenModels={() => setPanel("providers")} liveVoice={isPluginEffective("voice") ? voiceFor(() => { settings.setSettingsSection("helpers"); setPanel("settings"); }) : undefined} />;
    case "model-monitor":
      return <ModelMonitorPanel />;
    case "diagnostics":
      return <XuenessDiagnosticsPanel />;
    case "files":
      return (
        <FileBrowser key={activeId ?? "none"}
          sessionId={activeId}
          remote={!!session?.remote_connection}
          running={busy}
          gitEnabled={isPluginEffective("git")}
          onRefresh={filesPanel.refreshFiles}
          onQuote={text => { appendTextToComposer(activeId, text); setPanel("chat"); }}
          onReveal={session?.root && isPluginEffective("desktop") && canRevealFiles() ? path => revealFile(session.root!, path) : undefined}
          onOpenGit={isPluginEffective("git") ? () => setPanel("git") : undefined}
          files={filesPanel.files}
          truncated={filesPanel.filesTruncated}
          selectedPath={filesPanel.selectedPath}
          preview={filesPanel.preview}
          previewError={filesPanel.previewError}
          officePreviewEnabled={isPluginEffective("office")}
          onSelect={filesPanel.handleSelectFile}
        />
      );
    case "changes":
      return <DiffView changeSet={filesPanel.changeSet} error={filesPanel.changesError} root={session?.root}
        onOpenGit={isPluginEffective("git") && !session?.remote_connection ? () => setPanel("git") : undefined}
        onOpenFile={session?.remote_connection ? undefined : path => { void filesPanel.handleSelectFile(path); setPanel("files"); }} />;
    case "git":
      return <XuenessGitView key={activeId ?? "none"} sessionId={activeId} running={busy} onOpenWorkspace={openWorkspace} />;
    case "directory":
      return <DirectoryBrowser currentPath={filesPanel.dirListing?.path ?? null} crumbs={filesPanel.dirListing?.crumbs} entries={filesPanel.dirListing?.entries ?? []}
        error={filesPanel.dirError} truncated={filesPanel.dirListing?.truncated ?? false} loading={filesPanel.dirLoading}
        onNavigate={filesPanel.browseDirectory} onCreateDir={filesPanel.handleCreateDir} />;
    case "providers":
      return (
        <ModelManager onOpenLocalDeploy={() => setPanel("local-deploy")} focusProviderId={defaultModel.providerFocusId} runtimeMonitorEnabled={isPluginEffective("providers") && isPluginEffective("diagnostics")} onSelect={id => { composer.selectProviderForCurrentRun(id); setPanel("chat"); }}
          onRefreshExternal={isPluginEffective("magpie") ? async () => { const s = await get<{ state?: string }>("/api/magpie/status").catch(() => null); if (s?.state === "running") await get("/api/magpie/models").catch(() => null); } : undefined}
          onManageSource={isPluginEffective("magpie") || isPluginEffective("colab") ? source => { if (source === "magpie" && isPluginEffective("magpie")) setPanel("magpie"); if (source === "colab" && isPluginEffective("colab")) setPanel("colab"); } : undefined} />
      );
    case "local-deploy":
      return <LocalDeployPage onModelsChanged={() => void refreshComposerCatalog()} onUse={id => { composer.selectProviderForCurrentRun(id); setPanel("chat"); }} />;
    case "context-lens":
      return <ContextLensPanel enabled={isPluginEffective("context_lens")} settingsEnabled={isPluginEffective("settings")} sessionId={activeId} onOpenSession={selectSession} onSelectSession={id => { selectSession(id); setPanel("context-lens"); }} />;
    case "usage":
      return <XuenessUsageSettings />;
    case "memory":
      return <MemoryOcean workspaceRoot={typeof session?.root === "string" ? session.root : undefined} tracks={memoryTracks} />;
    case "swarm":
      return <SwarmPanel enabled={isPluginEffective("swarm")} sessionId={activeId} />;
    case "tavern":
      // Roleplay chats start from here tagged with their Tavern playthrough; the conversation is an ordinary session
      // that the Tavern's own stage draws. The Tavern is a space of its own: leaving it goes back to the workbench.
      return <TavernPanel
        onStart={text => { startNewTask(); appendTextToComposer(null, text); }}
        onStartSession={(text, ref, modelId) => {
          if (modelId) composer.selectProviderForCurrentRun(modelId);
          // The lobby stays until the chat exists; then its stage opens (a refusal is explained in the lobby).
          return handleCreate(text, undefined, () => setPanel("chat"), ref);
        }}
        onOpenSession={openTavernSession}
        onExit={startNewTask}
      />;
    case "capabilities":
      return <><CapabilitiesPanel sections={capSections} />{isPluginEffective("mcp") && <XuenessMcpTools revision={capSections.filter(section => section.kind === "mcp").map(section => section.items.map(item => `${item.id}@${item.updatedAt ?? ""}@${item.enabled}`).join()).join()} />}</>;
    case "settings":
      return <WorkbenchSettingsPanel settings={settings} isPluginEffective={isPluginEffective} capabilityKinds={capabilityKinds} capSections={capSections}
        loadCapSlot={loadCapSlot} pluginCatalog={pluginCatalog} pluginCatalogLoading={pluginCatalogLoading} pluginCatalogError={pluginCatalogError}
        refreshPluginCatalog={refreshPluginCatalog} togglePlugin={togglePlugin} locale={locale} busy={busy} session={session} activeId={activeId} activeIdRef={activeIdRef}
        composer={composer} providerFocusId={defaultModel.providerFocusId} setPanel={setPanel} startNewTask={startNewTask} appendTextToComposer={appendTextToComposer} setRemoteDialogOpen={setRemoteDialogOpen} />;
    default:
      return null;
  }
}

/** Mount only the active secondary plugin panel on demand instead of constructing all 22 trees every render. */
export function buildSecondaryPanels(
  input: SecondaryPanelsInput,
): Record<Exclude<WorkbenchPanel, "chat">, React.ReactNode> {
  if (input.panel === "chat") return {} as Record<Exclude<WorkbenchPanel, "chat">, React.ReactNode>;
  return { [input.panel]: renderSecondaryPanel(input) } as Record<Exclude<WorkbenchPanel, "chat">, React.ReactNode>;
}

/** One secondary panel from `buildSecondaryPanels`; the workbench loads this module lazily and mounts it per panel. */
export function WorkbenchSecondaryPanel({ which, ...input }: SecondaryPanelsInput & { which: Exclude<WorkbenchPanel, "chat"> }): React.JSX.Element {
  return <>{buildSecondaryPanels(input)[which]}</>;
}
