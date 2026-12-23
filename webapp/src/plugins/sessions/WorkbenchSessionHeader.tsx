/**
 * Header of the primary pane: the session's title bar with fork, session
 * info, pin / rename / archive and plugin menu actions, or a titled fallback
 * when no session is open. Moved unchanged out of XuenessWorkbenchContainer.
 */
import React from "react";
import { GitFork, ListChecks, PanelRight, Share2 } from "lucide-react";
import { t as tr } from "../../i18n";
import type { SessionSummary, WorkbenchSession } from "../../xuenessWorkbench";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import { HeaderMenuItem, WorkbenchHeader } from "./WorkbenchHeader";
import type { SessionListActions } from "./useSessionListActions";
import { canStartSubSession, NewSubSessionMenuItem, SubSessionOrigin } from "./SubSessionControls";

type WorkbenchSessionHeaderProps = {
  splitControls?: React.ReactNode;
  session: WorkbenchSession | null;
  activeId: string | null;
  panel: WorkbenchPanel;
  panelLabel: string;
  viewSwitcher: React.ReactNode;
  lightweightLayout: boolean;
  busy: boolean;
  activeSessionRunning: boolean;
  isPluginEffective: (id: string) => boolean;
  beginFork: (turn?: number) => void;
  contextSidepaneOpen: boolean;
  setContextSidepaneOpen: (update: (open: boolean) => boolean) => void;
  setDeliveryEditorRequest: (update: (previous: { id: string; version: number } | null) => { id: string; version: number }) => void;
  setShareDialogOpen: (open: boolean) => void;
  listActions: SessionListActions;
  /** Sub-sessions (`sessions.sub_sessions`): the list names a sub-session's parent; selecting opens it. */
  sessions?: readonly SessionSummary[];
  selectSession?: (id: string) => void;
};

export function WorkbenchSessionHeader({ splitControls, session, activeId, panel, panelLabel, viewSwitcher, lightweightLayout, busy,
  activeSessionRunning, isPluginEffective, beginFork, contextSidepaneOpen, setContextSidepaneOpen, setDeliveryEditorRequest, setShareDialogOpen, listActions,
  sessions = [], selectSession }: WorkbenchSessionHeaderProps) {
  const { togglePin, handleRefreshAll, requestRename, deleteById } = listActions;
  const subSessions = isPluginEffective('sessions');
  if (!session) return <WorkbenchHeader fallbackTitle={panel === 'chat' ? tr('新会话') : panelLabel} navigation={viewSwitcher} actions={splitControls} />;
  const resting = !busy && !activeSessionRunning;
  return <WorkbenchHeader
    session={session} navigation={viewSwitcher}
    provenance={subSessions && selectSession ? <SubSessionOrigin session={session} sessions={sessions} onOpen={selectSession} /> : undefined}
    showPermissionMode={lightweightLayout}
    actions={<>
      {splitControls}
      <button type="button" className="xn-topbar__icon" aria-label={tr("会话信息")} data-tip={tr("会话信息")} aria-pressed={contextSidepaneOpen}
        onClick={() => { setContextSidepaneOpen(value => !value); }}><PanelRight size={16} aria-hidden="true" /></button>
    </>}
    pinned={session.pinned === true} onTogglePin={() => activeId && void togglePin(activeId, session.pinned !== true)}
    onRefresh={() => void handleRefreshAll()}
    onRename={() => activeId && requestRename(activeId)}
    onDelete={() => activeId && void deleteById(activeId)}
    menuItems={<>
      {!lightweightLayout && <HeaderMenuItem icon={<GitFork size={15} aria-hidden="true" />} disabled={busy || session.status === "running" || session.streaming?.status === "streaming"} onClick={() => beginFork()}>{tr("分叉会话")}</HeaderMenuItem>}
      {subSessions && !lightweightLayout && canStartSubSession(session) && <NewSubSessionMenuItem session={session} disabled={busy} onCreated={() => void handleRefreshAll()} />}
      {isPluginEffective('planning') && <HeaderMenuItem icon={<ListChecks size={15} aria-hidden="true" />} disabled={!resting}
        onClick={() => setDeliveryEditorRequest(previous => ({id: session.id, version: (previous?.version ?? 0) + 1}))}>{tr('编辑交付清单')}</HeaderMenuItem>}
      {isPluginEffective('sessions') && <HeaderMenuItem icon={<Share2 size={15} aria-hidden="true" />} disabled={!resting} onClick={() => setShareDialogOpen(true)}>{tr('分享会话')}</HeaderMenuItem>}
    </>}
  />;
}
