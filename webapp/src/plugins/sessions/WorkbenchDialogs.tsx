import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { t as tr } from "../../i18n";
import type { CapabilityItem, CapabilityKind } from "../../xuenessCapabilities";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { SessionSummary } from "../../xuenessWorkbench";
import { ListUndoNote } from "./ListUndo";
import type { WorkspaceSelection } from "../sessions/useWorkspaceSelection";
import type { useSessionListActions } from "../sessions/useSessionListActions";
import type { usePrimaryFork } from "../sessions/primaryForkCommand";
import type { useCommandPaletteState } from "../sessions/commandPaletteState";
import {
  ForkSessionDialog, XuenessCapabilityDialog, XuenessCloneDialog, XuenessRenameDialog, XuenessWorkspacePickerDialog,
} from "../settings/workbenchSettingsViews";

type Palette = typeof import("./CommandPalette").CommandPalette;
let readyPalette: Palette | null = null;
const loadPalette = async () => { readyPalette = (await import("./CommandPalette")).CommandPalette; return { default: readyPalette }; };
const LazyPalette = lazy(loadPalette);

export function WorkbenchCommandPalette({
  palette, sessions, busy, isPluginEffective, startNewTask, setPanel, handleRefreshAll, selectSession, setConversationFindRequest, views, files, loadFiles, onOpenFile,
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
  views: readonly { id: WorkbenchPanel; label: string }[];
  files: readonly { path: string }[];
  /** Fetches the listing when the palette opens: it is not kept up to date before that. */
  loadFiles?: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const opened = palette.commandPaletteEnabled, load = useRef(loadFiles);
  load.current = loadFiles;
  useEffect(() => { if (opened) load.current?.(); }, [opened]);
  // Fetched before it is asked for, and then used directly: React holds a lazy part back for a moment even when it
  // is there already, and what is typed right after the shortcut belongs in the search, not in the message.
  const CommandPalette = useMemo(() => readyPalette ?? LazyPalette, [opened]);
  useEffect(() => {
    const timer = setTimeout(() => { void loadPalette().catch(() => undefined); }, 1200);
    return () => clearTimeout(timer);
  }, []);
  const filePaths = useMemo(() => files.map(file => file.path), [files]);
  const { setCommandOpen } = palette;
  const runPaletteCommand = useCallback((id: string) => {
    setCommandOpen(false);
    if (id === "new-task") startNewTask();
    else if (id === "open-settings" && isPluginEffective("settings")) setPanel("settings");
    else if (id === "refresh") void handleRefreshAll();
    else if (id.startsWith("view:")) setPanel(id.slice(5) as WorkbenchPanel);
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
        views={views}
        files={filePaths}
        onOpenFile={onOpenFile}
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
  sessionTitles: readonly string[];
};

export function WorkbenchDialogs({
  workspace, chooseWorkspace, draftRoot, catalogRoot, isPluginEffective, listActions,
  capDialog, setCapDialog, capDialogBusy, capDialogError, handleCapSubmit, permissionDialog, fork, sessionTitles,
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
      <ListUndoNote history={listActions.history} />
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
            titles={sessionTitles}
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
