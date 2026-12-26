/**
 * The settings view as the workbench mounts it: section navigation, the
 * account card, and the content of the selected section. A section owned by
 * a plugin that is not effective shows "unavailable" with a link to plugin
 * management. Moved unchanged out of XuenessWorkbenchContainer.
 */
import React, { lazy, Suspense } from "react";
import "../../styles/settings.css";
import { t as tr, type useLocale } from "../../i18n";
import { ViewLoading } from "../../ui/ViewLoading";
import { get, type XuenessPlugin } from "../../xuenessApi";
import { createCapabilityItem, type CapabilityKind } from "../../xuenessCapabilities";
import type { WorkbenchSession } from "../../xuenessWorkbench";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { CapabilitySectionProps } from "../../XuenessCapabilitiesPanel";
import { FeatureUnavailable } from "../shared";
import { RegionBoundary } from "../../ui/primitives";
import { PersistentSettings } from "../planning/PersistentSettings";
import { ToolExecutionSettings } from "../tools/ToolExecutionSettings";
import type { ComposerCatalogState } from "../sessions/useComposerCatalog";
import type { WorkbenchSettings } from "./useWorkbenchSettings";
import { CapabilitiesPanel, ColabPanel, ComfyuiStudio, DesktopUpdates, MagpiePanel, LocalDeployEntry, ModelManager, ModelMonitorPanel, RemoteConnections, TavernPanel,
  XuenessAutomationsPanel, XuenessDiagnosticsPanel, XuenessMarketplace, XuenessMcpTools, XuenessPluginManager,
  XuenessPluginSettingsPanel, XuenessUsageSettings, WhatsNewList } from "./workbenchSettingsViews";

const DesktopNotificationSettings = lazy(() => import('../desktop/DesktopNotificationSettings').then(module => ({ default: module.DesktopNotificationSettings })));
const SessionExperimentSettings = lazy(() => import('../sessions/SessionExperimentSettings').then(module => ({ default: module.SessionExperimentSettings })));
const SettingsSections = lazy(() => import("./SettingsSections").then(module => ({ default: module.SettingsSections })));
const DesktopAbout = lazy(() => import("../desktop/DesktopAbout").then(module => ({ default: module.DesktopAbout })));
const XuenessSettingsView = lazy(() => import("./XuenessSettingsView").then(module => ({ default: module.XuenessSettingsView })));
const ProjectHooks = lazy(() => import("../hooks/ProjectHooks").then(module => ({ default: module.ProjectHooks })));
const HelperSettings = lazy(() => import("./HelperSettings").then(module => ({ default: module.HelperSettings })));
const PluginProfilePicker = lazy(() => import("../extensions/PluginProfilePicker")
  .then(module => ({ default: module.PluginProfilePicker })));
const XuenessMemorySettings = lazy(() => import("../memory/MemorySettings").then(module => ({ default: module.XuenessMemorySettings })));
const BrowserSettings = lazy(() => import("../browser/BrowserSettings").then(module => ({ default: module.BrowserSettings })));
const XuenessSubagentSettings = lazy(() => import("../subagents/SubagentSettings").then(module => ({ default: module.XuenessSubagentSettings })));
const SubagentRunSettings = lazy(() => import("../subagents/SubagentRunSettings").then(module => ({ default: module.SubagentRunSettings })));
const SubSessionSettings = lazy(() => import("../sessions/SubSessionSettings").then(module => ({ default: module.SubSessionSettings })));
const XuenessWorkspaceSettings = lazy(() => import('./XuenessWorkspaceSettings').then(module => ({ default: module.XuenessWorkspaceSettings })));
const PackageImports = lazy(() => import('../extensions/PackageImports').then(module => ({ default: module.PackageImports })));
const SwarmSettings = lazy(() => import('../swarm/SwarmSettings').then(module => ({ default: module.SwarmSettings })));
const PhoneRemoteSettings = lazy(() => import('../phone_remote/PhoneRemoteSettings').then(module => ({ default: module.PhoneRemoteSettings })));

type WorkbenchSettingsPanelProps = {
  settings: WorkbenchSettings;
  isPluginEffective: (id: string) => boolean;
  capabilityKinds: CapabilityKind[];
  capSections: CapabilitySectionProps[];
  loadCapSlot: (kind: CapabilityKind) => Promise<void>;
  pluginCatalog: XuenessPlugin[];
  pluginCatalogLoading: boolean;
  pluginCatalogError: string;
  refreshPluginCatalog: () => Promise<void>;
  togglePlugin: (id: string, enabled: boolean) => Promise<void>;
  locale: ReturnType<typeof useLocale>;
  busy: boolean;
  session: WorkbenchSession | null;
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  composer: ComposerCatalogState;
  providerFocusId: string | undefined;
  setPanel: (panel: WorkbenchPanel) => void;
  startNewTask: () => void;
  appendTextToComposer: (targetSessionId: string | null, text: string, workspaceRoot?: string) => void;
  setRemoteDialogOpen: (open: boolean) => void;
};

export function WorkbenchSettingsPanel(props: WorkbenchSettingsPanelProps) {
  const { settings, session, composer, setPanel } = props;
  const { settingsSections, settingsSection, setSettingsSection, settingsDirty, settingsSaving, settingsLoading, settingsError, handleSaveSettings, handleLoadAllSettings } = settings;
  const { draftRoot, composerCatalog } = composer;
  // The settings sidebar card reuses data the workbench already loads; no extra request.
  const settingsRoot = session?.root ?? draftRoot ?? composerCatalog.root ?? undefined;
  const settingsAccount = {
    name: settingsRoot
      ? composerCatalog.roots.find(item => item.path === settingsRoot)?.name
        ?? settingsRoot.split(/[/\\]+/u).filter(Boolean).pop()
        ?? settingsRoot
      : tr("未选择工作区"),
    path: settingsRoot,
    subtitle: settingsRoot ? undefined : tr("选择项目目录后显示在这里"),
    badges: composerCatalog.git?.branch ? [{ label: composerCatalog.git.branch, title: tr("当前 Git 分支") }] : [],
  };
  return <XuenessSettingsView sections={settingsSections} activeSection={settingsSection} onSelect={setSettingsSection}
      dirty={settingsDirty} saving={settingsSaving} loading={settingsLoading} error={settingsError} account={settingsAccount}
      onBack={() => setPanel("chat")} onRetry={() => settingsDirty ? handleSaveSettings() : handleLoadAllSettings()}>
      <RegionBoundary resetKey={settingsSection} onReload={() => window.location.reload()} onRecover={() => setPanel("plugins")}><Suspense fallback={<ViewLoading />}>{settingsContent(props)}</Suspense></RegionBoundary>
    </XuenessSettingsView>;
}

/** The selected section's content, rendered directly inside the section's suspense boundary. */
function settingsContent({ settings, isPluginEffective, capabilityKinds, capSections, loadCapSlot, pluginCatalog, pluginCatalogLoading, pluginCatalogError, refreshPluginCatalog,
  togglePlugin, locale, busy, session, activeId, activeIdRef, composer, providerFocusId, setPanel, startNewTask, appendTextToComposer, setRemoteDialogOpen }: WorkbenchSettingsPanelProps) {
  const { settingsValues, capabilities, settingsSections, settingsSection, setSettingsSection, settingsSaving, handleToggleCapability, handleUpdateSetting } = settings;
  const { draftRoot, composerCatalog, setDraftRoot, setIsolatedWorkspace, updateChoices, refreshComposerCatalog, selectProviderForCurrentRun } = composer;
  const inlineSettings = ["general", "appearance", "shortcuts", "agent"].includes(settingsSection);
  if (settingsSection === "about") return <DesktopAbout enabled={isPluginEffective("desktop")} onboardingEnabled={isPluginEffective("onboarding")} />;
  if (settingsSection === "helpers") return <HelperSettings isPluginEffective={isPluginEffective} disabled={busy || settingsSaving || pluginCatalogLoading} onManagePlugins={() => setSettingsSection("modules")} />;
  if (settingsSection === "swarm") return <SwarmSettings enabled={isPluginEffective('swarm')} disabled={busy || settingsSaving || pluginCatalogLoading} />;
  if (settingsSection === "phone-remote") {
    const phonePlugin = pluginCatalog.find(plugin => plugin.id === "phone_remote");
    return <PhoneRemoteSettings
      enabled={isPluginEffective("phone_remote")}
      pluginEnabled={phonePlugin?.enabled === true}
      blockedBy={phonePlugin?.blockedBy ?? []}
      disabled={busy || settingsSaving || pluginCatalogLoading}
      onEnable={async () => { await togglePlugin("phone_remote", true); }}
      onManage={() => setSettingsSection("plugins")}
    />;
  }
  if (settingsSection === 'updates') return <><DesktopUpdates embedded enabled={isPluginEffective('updates') && isPluginEffective('desktop')} />
    {isPluginEffective('updates') && <section className="xn-desktop-updates" data-embedded><h2>{tr('新增了什么')}</h2><WhatsNewList /></section>}</>;
  if (settingsSection === "browser") return <BrowserSettings enabled={isPluginEffective("browser")} disabled={busy || settingsSaving || pluginCatalogLoading}
    onEnabledChange={async enabled => {
      await togglePlugin("browser", enabled);
      if (!activeIdRef.current) updateChoices({ browser: enabled });
      await handleUpdateSetting("browserControlEnabled", enabled);
    }} />;
  const pluginId = ({
    providers: "providers", magpie: "magpie", colab: "colab", comfyui: "comfyui", "model-monitor": "model_monitor", tavern: "tavern",
    browser: "browser", memory: "memory", subagents: "subagents", mcp: "mcp", skills: "skills",
    commands: "commands", hooks: "hooks", usage: "usage", "package-imports": "extensions",
    marketplace: "extensions", automations: "automation", diagnostics: "diagnostics", remote: "remote", workspace: "files",
  } as Record<string, string>)[settingsSection];
  if (pluginId && !isPluginEffective(pluginId)) return <FeatureUnavailable feature={settingsSections.find(section => section.id === settingsSection)?.label ?? settingsSection} onManage={() => setSettingsSection("modules")} />;
  if (inlineSettings) return <SettingsSections embedded sections={[]} activeSection={settingsSection}
    values={{...settingsValues, language: settingsValues.language ?? locale}} capabilities={capabilities}
    sessionScopedCommands={isPluginEffective("sessions") && isPluginEffective("settings")}
    terminalEffective={isPluginEffective("terminal")} browserEffective={isPluginEffective("browser")}
    desktopEffective={isPluginEffective("desktop")} remoteEffective={isPluginEffective("remote")}
    leadingSettings={settingsSection === "general" && isPluginEffective("planning") ? <PersistentSettings values={settingsValues} disabled={settingsSaving} onUpdate={handleUpdateSetting} /> : undefined}
    onToggleCapability={handleToggleCapability} onUpdateSetting={handleUpdateSetting} saving={settingsSaving}
    pluginSettings={settingsSection === "general" ? <>
      {isPluginEffective("sessions") && <SessionExperimentSettings values={settingsValues} disabled={settingsSaving} onUpdate={handleUpdateSetting} />}
      {isPluginEffective("tools") && <ToolExecutionSettings values={settingsValues} disabled={settingsSaving} onUpdate={handleUpdateSetting} />}
      {isPluginEffective("desktop") && <DesktopNotificationSettings values={settingsValues} disabled={settingsSaving} onUpdate={handleUpdateSetting} />}
    </> : undefined} />;
  if (settingsSection === "workspace") return <><Suspense fallback={null}><XuenessWorkspaceSettings currentRoot={session?.root ?? draftRoot ?? composerCatalog.root}
    onDefaultChanged={() => { if (!activeId) { setDraftRoot(undefined); setIsolatedWorkspace(false); updateChoices({remote:undefined}); } void refreshComposerCatalog(); }} /></Suspense><SettingsSections embedded sections={[]} activeSection="workspace-display" values={settingsValues} capabilities={capabilities} onUpdateSetting={handleUpdateSetting} saving={settingsSaving} /></>;
  if (settingsSection === "providers") return <>
    <Suspense fallback={null}><LocalDeployEntry variant="band" onOpen={() => setPanel("local-deploy")} /></Suspense>
    <PluginProfilePicker enabled={isPluginEffective("extensions")} onCatalogChanged={() => void refreshPluginCatalog()} />
    <ModelManager focusProviderId={providerFocusId} runtimeMonitorEnabled={isPluginEffective("providers") && isPluginEffective("diagnostics")} onSelect={selectProviderForCurrentRun}
      onRefreshExternal={isPluginEffective("magpie") ? async () => { const s = await get<{ state?: string }>("/api/magpie/status").catch(() => null); if (s?.state === "running") await get("/api/magpie/models").catch(() => null); } : undefined}
      onManageSource={isPluginEffective("magpie") || isPluginEffective("colab") ? source => { if (source === "magpie" && isPluginEffective("magpie")) setSettingsSection("magpie"); if (source === "colab" && isPluginEffective("colab")) setSettingsSection("colab"); } : undefined} />
  </>;
  if (settingsSection === "mcp") return <><CapabilitiesPanel sections={capSections.filter(section => section.kind === "mcp")} /><XuenessMcpTools root={session?.root ?? draftRoot ?? composerCatalog.root} revision={capSections.filter(section => section.kind === "mcp").map(section => section.items.map(item => `${item.id}@${item.updatedAt ?? ""}@${item.enabled}`).join()).join()} /></>;
  if (settingsSection === "plugins") return <XuenessPluginSettingsPanel
    plugins={pluginCatalog} loading={pluginCatalogLoading} error={pluginCatalogError}
    onRefresh={refreshPluginCatalog} onToggle={togglePlugin}
    onBrowse={isPluginEffective("extensions") ? () => setSettingsSection("marketplace") : undefined}
    resourceContent={isPluginEffective("extensions") ? <CapabilitiesPanel sections={capSections.filter(section => section.kind === "plugins")}
      onImportPlugin={async ({id,fields}) => { const result = await createCapabilityItem("plugins", {id,...fields,createOnly:true}); if(result.ok) await loadCapSlot("plugins"); return result; }}
      onRefreshPlugins={() => void loadCapSlot("plugins")} onBrowsePlugins={() => setSettingsSection("marketplace")} /> : undefined} />;
  // The delegation switch (also under Agent 访问) and the per-child time budget live where subagents are configured.
  if (settingsSection === "subagents") return <>
    <SubagentRunSettings allowed={capabilities.allowSubagents} wallSeconds={settingsValues.subagentMaxWallSeconds} steps={settingsValues.subagentMaxSteps} disabled={settingsSaving}
      onAllowedChange={value => handleToggleCapability("allowSubagents", value)}
      onWallSecondsChange={value => void handleUpdateSetting("subagentMaxWallSeconds", value)}
      onStepsChange={value => void handleUpdateSetting("subagentMaxSteps", value)} />
    {isPluginEffective("sessions") && <SubSessionSettings allowed={capabilities.allowSubSessions} disabled={settingsSaving} onAllowedChange={value => handleToggleCapability("allowSubSessions", value)}
      autoContinue={settingsValues.autoContinueParent === true} onAutoContinueChange={value => void handleUpdateSetting("autoContinueParent", value)} />}
    <XuenessSubagentSettings
      providersEnabled={isPluginEffective("providers")}
      cancelOneEnabled={settingsValues.subagentCancelOneEnabled === true}
      settingsSaving={settingsSaving}
      onCancelOneEnabledChange={value => void handleUpdateSetting("subagentCancelOneEnabled", value)}
    />
  </>;
  if (settingsSection === "hooks" && capabilityKinds.includes("hooks")) return <><CapabilitiesPanel sections={capSections.filter(section => section.kind === "hooks")} />
    <Suspense fallback={null}><ProjectHooks root={session?.root ?? draftRoot ?? composerCatalog.root} /></Suspense></>;
  if (capabilityKinds.includes(settingsSection as CapabilityKind)) return <CapabilitiesPanel scopeLabel={settingsSection === 'skills' ? tr('内置与用户技能') : undefined} sections={capSections.filter(section => section.kind === settingsSection)} />;
  if (settingsSection === "modules") return <XuenessPluginManager embedded plugins={pluginCatalog} loading={pluginCatalogLoading} error={pluginCatalogError} onRefresh={refreshPluginCatalog} onToggle={togglePlugin} />;
  if (settingsSection === 'magpie') return <MagpiePanel embedded onModelsChanged={() => void refreshComposerCatalog()} onSelectModel={id => { selectProviderForCurrentRun(id); setPanel('chat'); }} />;
  if (settingsSection === 'colab') return <ColabPanel embedded onModelsChanged={() => void refreshComposerCatalog()} onSelectModel={id => { selectProviderForCurrentRun(id); setPanel('chat'); }} />;
  if (settingsSection === 'comfyui') return <ComfyuiStudio embedded onOpenStudio={() => setPanel('comfyui')} onOpenModels={() => setSettingsSection('providers')} />;
  if (settingsSection === 'model-monitor') return <ModelMonitorPanel embedded />;
  if (settingsSection === 'tavern') return <TavernPanel onStart={text => { startNewTask(); appendTextToComposer(null, text); }} onOpenPanel={() => setPanel('tavern')} />;
  if (settingsSection === 'package-imports') return <PackageImports onManagePlugins={() => setSettingsSection('modules')} />;
  if (settingsSection === "marketplace") return <XuenessMarketplace embedded onInstalled={() => void refreshPluginCatalog()} onManagePlugins={() => setSettingsSection('plugins')} />;
  if (settingsSection === "memory") return <XuenessMemorySettings enabled={settingsValues.memoryEnabled !== false} onEnabledChange={value => void handleUpdateSetting("memoryEnabled", value)} />;
  if (settingsSection === "usage") return <XuenessUsageSettings />;
  if (settingsSection === "automations") return <XuenessAutomationsPanel embedded offPeakEnabled={isPluginEffective("automation")} />;
  if (settingsSection === "diagnostics") return <XuenessDiagnosticsPanel embedded />;
  if (settingsSection === "remote") return <RemoteConnections onUse={() => { startNewTask(); setRemoteDialogOpen(true); }} />;
  return null;
}
