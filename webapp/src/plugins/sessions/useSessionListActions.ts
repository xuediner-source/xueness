/**
 * Sidebar session list actions: rename (with its dialog request), pin,
 * archive one task or a project's tasks, reopen the archive, and refresh.
 * Everything that changes a task can be taken back (ListUndo).
 */
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { deleteSession, pinSession, renameSession, restoreSession } from "../../xuenessWorkbench";
import { useListUndo } from "./ListUndo";
import { projectArchivePlan } from "./XuenessTaskList";
import { archiveProjectSessions } from './projectArchive';
import type { SessionActivity } from "./workbenchSessionState";
import type { WorkbenchSessionData } from "./useWorkbenchSessionData";

type SessionListActionsInput = {
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  activity: SessionActivity;
  data: WorkbenchSessionData;
};

export function useSessionListActions({ activeId, setActiveId, isPluginEffective, pluginEffectiveRef, activity, data }: SessionListActionsInput) {
  const { busy, setBusy, setError, run, runRequestSessions } = activity;
  const { sessions, setSession, setRows, loadActive, refreshList } = data;
  const history = useListUndo(isPluginEffective("sessions"));
  // An undo may come minutes later: it must act on the list and the open task of that moment.
  const latest = useRef({ activeId, sessions });
  latest.current = { activeId, sessions };
  const nameOf = (id: string): string => { const found = latest.current.sessions.find(item => item.id === id), name = found?.title || found?.task || tr("未命名任务"); return name.length > 40 ? `${name.slice(0, 40)}…` : name; };

  const renameById = useCallback(
    async (id: string, value: string) => {
      const target = sessions.find((s) => s.id === id);
      const current = target?.title || target?.task || "";
      const clean = value.trim();
      if (!clean || clean === current) return;
      const rename = async (title: string): Promise<boolean> => {
        if (!await run(() => renameSession(id, title))) return false;
        await refreshList();
        if (id === latest.current.activeId) await loadActive(id);
        return true;
      };
      if (await rename(clean)) history.record({ done: tf("已改名为「{0}」", [clean]), undo: () => rename(current), redo: () => rename(clean) });
    },
    [sessions, run, refreshList, loadActive, history.record],
  );

  const [renameRequest, setRenameRequest] = useState<{ id: string; initialValue: string } | null>(null);
  const renameOpenerRef = useRef<HTMLElement | null>(null);
  const requestRename = useCallback(
    (id: string, returnFocusTo?: HTMLElement | null) => {
      const target = sessions.find((s) => s.id === id);
      renameOpenerRef.current = returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setRenameRequest({ id, initialValue: target?.title || target?.task || "" });
    },
    [sessions],
  );

  // -- pin / archived --------------------------------------------------------
  const togglePin = useCallback(
    async (id: string, pinned: boolean) => {
      const pin = async (value: boolean): Promise<boolean> => {
        if (!await run(() => pinSession(id, value))) return false;
        await refreshList();
        if (id === latest.current.activeId) await loadActive(id);
        return true;
      };
      const name = nameOf(id);
      if (await pin(pinned)) history.record({ done: tf(pinned ? "已置顶「{0}」" : "已取消置顶「{0}」", [name]), undo: () => pin(!pinned), redo: () => pin(pinned) });
    },
    [run, refreshList, loadActive, history.record],
  );

  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedRevision, setArchivedRevision] = useState(0);

  /** After archiving: the open conversation closes if it is among them. */
  const leave = useCallback(async (ids: readonly string[]) => {
    setArchivedRevision(previous => previous + 1);
    if (latest.current.activeId && ids.includes(latest.current.activeId)) { setActiveId(null); setSession(null); setRows([]); }
    await refreshList();
  }, [refreshList, setActiveId, setSession, setRows]);
  const bringBack = useCallback(async (ids: readonly string[], reopen: string | null): Promise<boolean> => {
    let restored = 0;
    for (const id of ids) if (await run(() => restoreSession(id))) restored += 1;
    if (!restored) return false;
    setArchivedRevision(previous => previous + 1);
    await refreshList();
    // Back to where the person was, unless they have opened something else since.
    if (reopen && !latest.current.activeId) setActiveId(reopen);
    return true;
  }, [run, refreshList, setActiveId]);

  /** Nothing is lost by archiving, so it happens at once and offers to take itself back. */
  const deleteById = useCallback(
    async (id: string) => {
      if (busy) return;
      const name = nameOf(id), reopen = latest.current.activeId === id ? id : null;
      const archive = async (): Promise<boolean> => {
        if (!await run(() => deleteSession(id))) return false;
        await leave([id]);
        return true;
      };
      if (await archive()) history.record({ done: tf("已归档「{0}」", [name]), undo: () => bringBack([id], reopen), redo: archive });
    },
    [busy, run, leave, bringBack, history.record],
  );

  const archiveProject = useCallback(async (root: string, requestedIds: string[]) => {
    if (busy || !pluginEffectiveRef.current('sessions')) return;
    const eligible = new Set(projectArchivePlan(sessions, root).sessionIds);
    const ids = requestedIds.filter(id => eligible.has(id) && !runRequestSessions.has(id));
    if (!ids.length) return;
    setBusy(true); setError('');
    try {
      const reopen = activeId, result = await archiveProjectSessions(ids, () => pluginEffectiveRef.current('sessions')), done = result.archivedIds;
      if (done.length) {
        await leave(done);
        history.record({ done: tf("已归档 {0} 个任务", [done.length]), undo: () => bringBack(done, reopen && done.includes(reopen) ? reopen : null),
          redo: async () => { const again = await archiveProjectSessions(done, () => pluginEffectiveRef.current('sessions')); await leave(again.archivedIds); return again.archivedIds.length > 0; } });
      }
      if (result.error) setError(result.error);
    } finally { setBusy(false); }
  }, [busy, sessions, runRequestSessions, activeId, leave, bringBack, history.record]);

  const handleRefreshAll = useCallback(async () => {
    if (!isPluginEffective("sessions")) return;
    await refreshList();
    if (activeId) await loadActive(activeId);
  }, [isPluginEffective, refreshList, activeId, loadActive]);

  return {
    renameById, renameRequest, setRenameRequest, renameOpenerRef, requestRename, togglePin,
    archivedOpen, setArchivedOpen, archivedRevision, deleteById, archiveProject, handleRefreshAll, history,
  };
}

export type SessionListActions = ReturnType<typeof useSessionListActions>;
