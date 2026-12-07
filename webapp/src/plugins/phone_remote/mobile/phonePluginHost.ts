/**
 * What the phone page lends the Tavern plugin's phone views (`MobileTavern`, `MobileChatStage`), which live in the
 * marketplace Tavern package. `extendOptionalHost("phone", ...)` publishes the page's own helpers on the plugin host
 * (`@xueness/host`.phone); the loaders below fetch the views from the downloaded package. Import this module only
 * lazily: it pulls in the conversation renderer, which the phone's first chunk must not carry.
 */
import { createElement, type ComponentType, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr, useLocale } from "../../../i18n";
import { MarkdownRenderOptionsContext, SimpleMarkdown } from "../../../XuenessShell";
import { loadOlderConversationPage, mergeTimelineRowsByIdentity } from "../../../xuenessWorkbench";
import { extendOptionalHost, loadOptionalFrontend } from "../../extensions/optionalFrontend";
import { createSessionCommandId } from "../../sessions/commandReceipt";
import { buildConversationFindMatches } from "../../sessions/ConversationFind";
import { ConversationTimelineViewport } from "../../sessions/ConversationTimelineViewport";
import { settledMarkdown } from "../../sessions/conversationRows";
import type { ConversationPresentation, ReplyAction } from "../../sessions/conversationTypes";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { reasoningEffortLabel } from "../../sessions/reasoningLevels";
import { parseRoleplayReply, roleplayMarkdown } from "../../sessions/roleplayReply";
import { requestGet, requestMutation, requestPost, sessionPath } from "../../sessions/sessionHttp";
import { createSession, deleteSession, renameSession } from "../../sessions/sessionWriteApi";
import type { SessionSummary, TimelineRow, WorkbenchSession } from "../../sessions/workbenchTypes";
import { ZCodeConversation } from "../../sessions/ZCodeConversation";
import {
  detectPhoneAuthBlock, formatMobileAgo, loadMobileSnapshot, localizeMobileError, runChoices, setSessionModel,
  type ComposerCatalog, type MobileChoices, type PhoneAuthBlock,
} from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import { isNativeDownloadBridge, saveMobileFile } from "./mobileDownload";
import { MobileErrorBoundary } from "./MobileControls";

export type TavernTab = "stories" | "lobby" | "transfer";

/** Props of the Tavern package's `MobileTavern` (the Tavern space on the phone). */
export type MobileTavernProps = {
  tab: TavernTab; onTabChange(next: TavernTab): void;
  sessions: SessionSummary[]; sessionsLoaded: boolean;
  catalog: ComposerCatalog | null; choices: MobileChoices | null;
  onExitWork(): void; onOpenSession(id: string, modelId?: string | null): void;
  onRefreshSessions?: () => void; onAuthBlock?: (block: PhoneAuthBlock) => void;
};

/** Props of the Tavern package's `MobileChatStage` (one roleplay story on the phone). */
export type MobileChatStageProps = {
  session: WorkbenchSession; rows: TimelineRow[]; presentation: ConversationPresentation; notices: ReactNode;
  effectivePluginIds: ReadonlySet<string>; pendingToolIds: ReadonlySet<string>;
  running: boolean; stopping: boolean; disabled: boolean; sendDisabled: boolean;
  modelLabel: string | null; modelId?: string | null; error: string;
  hasOlder: boolean; loadingOlder: boolean; olderError: string;
  stories?: SessionSummary[]; catalog?: ComposerCatalog | null; choices?: MobileChoices | null;
  onUpdateChoices?(next: MobileChoices): void; onRefreshSessions?(): void; onRefreshSnapshot?(): void;
  onAuthBlock?(block: PhoneAuthBlock): void; onLoadOlder(): void;
  send(text: string): Promise<boolean>; onContinue?(): Promise<boolean>; stop(): void;
  onReplyAction(action: ReplyAction, row: Extract<TimelineRow, { kind: "assistant" }>): Promise<boolean>;
  onEdit(row: Extract<TimelineRow, { kind: "user" }>, text: string, onAccepted: () => void): Promise<boolean>;
  onRewind(row: Extract<TimelineRow, { kind: "user" }>): Promise<boolean>;
  onFork?(row: Extract<TimelineRow, { kind: "assistant" }>): Promise<void> | void;
  onBack(): void; onSwitchStory(id: string, modelId?: string | null): void;
  onOpenLibrary(): void; onExitTavern(): void;
};

const host = Object.freeze({
  requestGet, requestPost, requestMutation, sessionPath, createSessionCommandId,
  createSession, renameSession, deleteSession, reasoningEffortLabel, parseRoleplayReply, roleplayMarkdown,
  SimpleMarkdown, MarkdownRenderOptionsContext, settledMarkdown, buildConversationFindMatches,
  ConversationTimelineViewport, ZCodeConversation, projectSnapshotTimelineRows,
  loadOlderConversationPage, mergeTimelineRowsByIdentity,
  detectPhoneAuthBlock, localizeMobileError, formatMobileAgo, runChoices, setSessionModel, loadMobileSnapshot,
  isNativeDownloadBridge, saveMobileFile, useBackHandler, MobileErrorBoundary,
});
/** What the Tavern package reads from `@xueness/host`.phone. */
export type PhonePluginHost = typeof host;
extendOptionalHost("phone", host);

/** Shown when the installed Tavern package predates the phone views. */
function OutdatedTavern({ onBack, onExitWork }: { onBack?(): void; onExitWork?(): void }): ReturnType<typeof createElement> {
  useLocale();
  const back = onBack ?? onExitWork;
  return createElement("div", { className: "xn-m-chat" },
    createElement("header", { className: "xn-m-bar" }, back && createElement("button", {
      type: "button", className: "xn-m-icon", onClick: back, "aria-label": tr("返回"),
    }, createElement(ChevronLeft, { size: 22, "aria-hidden": true }))),
    createElement("p", { className: "xn-m-error", role: "alert" }, tr("酒馆插件版本过旧，请在插件市场更新酒馆后再试。")));
}

async function loadTavernView<P extends object>(name: "MobileTavern" | "MobileChatStage"): Promise<ComponentType<P>> {
  const view = (await loadOptionalFrontend("tavern"))[name];
  return (typeof view === "function" || (view && typeof view === "object") ? view : OutdatedTavern) as ComponentType<P>;
}

export const loadMobileTavern = (): Promise<ComponentType<MobileTavernProps>> => loadTavernView<MobileTavernProps>("MobileTavern");
export const loadMobileChatStage = (): Promise<ComponentType<MobileChatStageProps>> => loadTavernView<MobileChatStageProps>("MobileChatStage");
