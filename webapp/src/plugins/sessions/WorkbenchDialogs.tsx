import React, { lazy, Suspense, useCallback, useRef } from "react";
import { t as tr } from "../../i18n";
import type { CapabilityItem, CapabilityKind } from "../../xuenessCapabilities";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { SessionSummary } from "../../xuenessWorkbench";
import { shouldDismissModalOnEscape, useModalFocusScope } from "../shared";
import type { WorkspaceSelection } from "../sessions/useWorkspaceSelection";
import type { useSessionListActions } from "../sessions/useSessionListActions";
import type { usePrimaryFork } from "../sessions/primaryForkCommand";
import type { useCommandPaletteState } from "../sessions/commandPaletteState";
import {
  ForkSessionDialog, XuenessCapabilityDialog, XuenessCloneDialog, XuenessRenameDialog, XuenessWorkspacePickerDialog,
} from "../settings/workbenchSettingsViews";

const CommandPalette = lazy(() => import("./CommandPalette").then(module => ({ default: module.CommandPalette })));

export function WorkbenchCommandPalette({
  palette, sessions, busy, isPluginEffective, startNewTask, setPanel, handleRefreshAll, selectSession, setConversationFindRequest,
}: {
  palette: ReturnType<typeof useCommandPaletteState>;
  sessions: SessionSummary[];
  busy: boolean;
  isPluginEffective: (id: string) => boolean;
  startNewTask: () => void;
  setPanel: (panel: WorkbenchPanel) => void;
  handleRefreshAll: () => Promise<void>;
  selectSession: (id: string) => void;
  setConversationFindRequest: (req: { sessionId: string; id: string; query: string } | null) => void;
}) {
  const { setCommandOpen } = palette;
  const runPaletteCommand = useCallback((id: string) => {
    setCommandOpen(false);
    if (id === "new-task") startNewTask();
    else if (id === "open-settings" && isPluginEffective("settings")) setPanel("settings");
    else if (id === "refresh") void handleRefreshAll();
  }, [setCommandOpen, startNewTask, handleRefreshAll, isPluginEffective, setPanel]);
  if (!palette.commandPaletteEnabled) return null;
  return (
    <Suspense fallback={null}>
      <CommandPalette
        dialogRef={palette.commandDialogRef}
        inputRef={palette.commandRef}
        returnFocusTo={palette.commandOpenerRef.current}
        sessions={sessions}
        busy={busy}
        sessionsEnabled={isPluginEffective("sessions")}
        settingsEnabled={isPluginEffective("settings")}
        onClose={() => setCommandOpen(false)}
        onRunCommand={runPaletteCommand}
        onSelectSession={(id, query) => {
          selectSession(id);
          setConversationFindRequest(query ? { sessionId: id, id: crypto.randomUUID(), query } : null);
        }}
      />
    </Suspense>
  );
}

type WorkbenchDialogsProps = {
  workspace: WorkspaceSelection;
  chooseWorkspace: (root: string) => void;
  draftRoot: string | undefined;
  catalogRoot: string | null | undefined;
  isPluginEffective: (id: string) => boolean;
  listActions: ReturnType<typeof useSessionListActions>;
  capDialog: { mode: "create" | "edit"; kind: CapabilityKind; initial: CapabilityItem | null } | null;
  setCapDialog: (next: null) => void;
  capDialogBusy: boolean;
  capDialogError: string;
  handleCapSubmit: (payload: { id: string; fields: Record<string, unknown> }) => Promise<void>;
  permissionDialog: React.ReactNode;
  fork: ReturnType<typeof usePrimaryFork>;
};

function SessionArchiveConfirmDialog({
  open,
  returnFocusTo,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  returnFocusTo?: HTMLElement | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  useModalFocusScope({ open, dialogRef, initialFocusRef: confirmRef, returnFocusTo });
  if (!open) return null;
  return (
    <div className="xn-dialog-overlay" role="presentation" data-testid="xn-archive-confirm-dialog" onClick={onCancel}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="xn-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("移除")}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (shouldDismissModalOnEscape(event)) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <h2 className="xn-dialog__title">{tr("移除")}</h2>
        <p>{tr("从列表移除该任务？会话记录会归档，工作区文件不会删除。")}</p>
        <div className="xn-dialog__actions">
          <button type="button" className="xn-btn xn-btn--md xn-btn--secondary" data-testid="xn-archive-cancel" onClick={onCancel}>
            {tr("取消")}
          </button>
          <button ref={confirmRef} type="button" className="xn-btn xn-btn--md xn-btn--primary" data-testid="xn-archive-confirm" onClick={onConfirm}>
            {tr("移除")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function WorkbenchDialogs({
  workspace, chooseWorkspace, draftRoot, catalogRoot, isPluginEffective, listActions,
  capDialog, setCapDialog, capDialogBusy, capDialogError, handleCapSubmit, permissionDialog, fork,
}: WorkbenchDialogsProps) {
  return (
    <>
      {workspace.workspacePicking && (
        <Suspense fallback={null}>
          <XuenessWorkspacePickerDialog
            open
            currentRoot={draftRoot ?? catalogRoot ?? undefined}
            returnFocusTo={workspace.workspacePickerOpener.current}
            mode={workspace.workspacePickerMode}
            onChoose={chooseWorkspace}
            onCancel={() => workspace.setWorkspacePicking(false)}
          />
        </Suspense>
      )}
      {workspace.cloneOpen && isPluginEffective("git") && (
        <Suspense fallback={null}>
          <XuenessCloneDialog
            open
            defaultParent={(draftRoot ?? catalogRoot) ?? null}
            returnFocusTo={workspace.cloneOpener.current}
            onCancel={() => workspace.setCloneOpen(false)}
            onCloned={root => {
              workspace.setCloneOpen(false);
              void workspace.refreshRecentProjects();
              chooseWorkspace(root);
            }}
          />
        </Suspense>
      )}
      {listActions.renameRequest !== null && (
        <Suspense fallback={null}>
          <XuenessRenameDialog
            open
            initialValue={listActions.renameRequest.initialValue}
            returnFocusTo={listActions.renameOpenerRef.current}
            onCancel={() => listActions.setRenameRequest(null)}
            onConfirm={value => {
              const request = listActions.renameRequest;
              listActions.setRenameRequest(null);
              if (request) void listActions.renameById(request.id, value);
            }}
          />
        </Suspense>
      )}
      {listActions.deleteRequest !== null && (
        <SessionArchiveConfirmDialog
          open
          returnFocusTo={listActions.deleteOpenerRef.current}
          onCancel={() => listActions.setDeleteRequest(null)}
          onConfirm={() => {
            const request = listActions.deleteRequest;
            if (request) void listActions.confirmDeleteById(request.id);
          }}
        />
      )}
      {capDialog !== null && (
        <Suspense fallback={null}>
          <XuenessCapabilityDialog
            open
            mode={capDialog.mode}
            kind={capDialog.kind}
            initial={capDialog.initial ?? null}
            busy={capDialogBusy}
            error={capDialogError || undefined}
            onCancel={() => setCapDialog(null)}
            onSubmit={payload => void handleCapSubmit(payload)}
          />
        </Suspense>
      )}
      {permissionDialog}
      {fork.forkSource !== null && (
        <Suspense fallback={null}>
          <ForkSessionDialog
            open
            sourceId={fork.forkSource.id}
            sourceTitle={fork.forkSource.title}
            initialTurn={fork.forkSource.turn}
            createFork={fork.createPrimaryFork}
            onCancel={() => fork.setForkSource(null)}
            onFork={fork.completeFork}
          />
        </Suspense>
      )}
    </>
  );
}
