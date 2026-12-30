/**
 * Desktop-host chrome and runtime bridges for the workbench container:
 * the Electron title bar when running in desktop mode, plus the tray and
 * system notification bridges. Moved unchanged out of XuenessWorkbenchContainer.
 */
import React, { lazy } from "react";
import type { Locale } from "../../i18n";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { SessionSummary } from "../../xuenessWorkbench";
import { DesktopNotificationsBridge } from "./DesktopNotificationsBridge";
import { DesktopTitlebar } from "./DesktopTitlebar";
import { DesktopTrayBridge } from "./DesktopTrayBridge";

declare global { interface Window { xuenessDesktopTalk?: { open(): void } } }
/** There is a talk bar to bring up: only in the desktop app, and in one that is new enough. The web page never loads the button. */
export const canTalk = (): boolean => typeof window !== "undefined" && typeof window.xuenessDesktopTalk?.open === "function";
export const TalkButton = lazy(() => import("./TalkButton").then(module => ({ default: module.TalkButton })));

type DesktopWorkbenchBridgesProps = {
  isPluginEffective: (id: string) => boolean;
  busy: boolean;
  activeId: string | null;
  locale: Locale;
  dark: boolean;
  sessions: SessionSummary[];
  onNew: () => void;
  onSession: (id: string) => void;
  onPanel?: (panel: 'geodesic') => void;
  /** The talk bar has nothing that writes down speech. */
  onVoiceSettings?: () => void;
};

/** Mount desktop tray and notification bridges; each bridge stays silent outside desktop mode. */
export function DesktopWorkbenchBridges({
  isPluginEffective, busy, activeId, locale, dark, sessions, onNew, onSession, onPanel, onVoiceSettings,
}: DesktopWorkbenchBridgesProps): React.JSX.Element {
  return (
    <>
      <DesktopTrayBridge
        enabled={isPluginEffective('desktop')}
        sessionsEnabled={isPluginEffective('sessions')}
        busy={busy}
        activeId={activeId}
        locale={locale}
        dark={dark}
        onNew={onNew}
        onSession={onSession}
        onPanel={onPanel}
        onVoiceSettings={onVoiceSettings}
      />
      <DesktopNotificationsBridge
        enabled={isPluginEffective('desktop')}
        sessions={sessions}
        activeId={activeId}
        locale={locale}
      />
    </>
  );
}

type DesktopTitlebarSlotInput = {
  isPluginEffective: (id: string) => boolean;
  busy: boolean;
  historyPosition: { cursor: number; length: number };
  navigateHistory: (delta: -1 | 1) => void;
  panel: WorkbenchPanel;
  tavernSpace: boolean;
  setSidebarToggleToken: (update: (value: number) => number) => void;
  setPanel: (panel: WorkbenchPanel) => void;
  viewSwitcher: React.ReactNode;
};

/** Render the native-aligned titlebar only inside the Electron desktop host window. */
export function buildDesktopTitlebar({
  isPluginEffective, busy, historyPosition, navigateHistory, panel, tavernSpace, setSidebarToggleToken, setPanel, viewSwitcher,
}: DesktopTitlebarSlotInput): React.ReactNode {
  if (typeof window === "undefined" || new URLSearchParams(window.location.search).get("xuenessDesktop") !== "1") {
    return undefined;
  }
  return (
    <DesktopTitlebar
      desktopEnabled={isPluginEffective('desktop')}
      canGoBack={isPluginEffective("sessions") && !busy && historyPosition.cursor > 0}
      canGoForward={isPluginEffective("sessions") && !busy && historyPosition.cursor < historyPosition.length - 1}
      onGoBack={() => navigateHistory(-1)}
      onGoForward={() => navigateHistory(1)}
      hasSidebar={panel !== "settings" && !tavernSpace && isPluginEffective("sessions")}
      onToggleSidebar={() => setSidebarToggleToken(value => value + 1)}
      terminalEnabled={isPluginEffective("terminal")}
      onOpenTerminal={() => { if (isPluginEffective("terminal")) setPanel("terminal"); }}
      helpContent={viewSwitcher}
    />
  );
}
