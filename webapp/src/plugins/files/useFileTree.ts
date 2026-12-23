import { useCallback, useEffect, useRef, useState } from "react";
import { loadFolder } from "../../xuenessWorkbench";
import { foldersAbove, type FolderState, type TreeState } from "./fileTree";

export type FileTreeControl = TreeState & {
  toggle: (path: string) => void;
  /** Opens the folders above `path`, and `path` itself when it is a folder. */
  reveal: (path: string, folder?: boolean) => void;
  collapse: () => void;
  refresh: () => void;
};

/** Which folders are open survives a look at another view; the least recently used session is forgotten first. */
const kept = new Map<string, TreeState>();
const MAX_KEPT = 12;

/** The tree of one session's workspace; mount it again (by `key`) for another session. */
export function useFileTree(sessionId: string | null): FileTreeControl {
  const [tree, setTree] = useState<TreeState>(() => (sessionId ? kept.get(sessionId) : undefined) ?? { folders: new Map(), open: new Set() });
  const latest = useRef(tree), life = useRef<AbortController | null>(null);
  latest.current = tree;
  useEffect(() => {
    if (!sessionId) return;
    kept.delete(sessionId); kept.set(sessionId, tree);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  }, [sessionId, tree]);

  const load = useCallback(async (path: string) => {
    const signal = life.current?.signal;
    if (!sessionId || !signal || signal.aborted) return;
    const result = await loadFolder(sessionId, path, signal);
    if (signal.aborted) return;
    const state: FolderState = result.ok ? { listing: result.value, error: "" } : { listing: null, error: result.error };
    setTree((now) => ({ ...now, folders: new Map(now.folders).set(path, state) }));
  }, [sessionId]);

  const refresh = useCallback(() => {
    // A folder is read again when it is opened, so the closed ones need no reading now.
    for (const path of ["", ...latest.current.open]) void load(path);
  }, [load]);
  useEffect(() => {
    const own = new AbortController();
    life.current = own;
    refresh();
    return () => own.abort();
  }, [refresh]);

  const toggle = useCallback((path: string) => {
    const opening = !latest.current.open.has(path);
    setTree((now) => { const open = new Set(now.open); if (opening) open.add(path); else open.delete(path); return { ...now, open }; });
    if (opening) void load(path);
  }, [load]);
  const reveal = useCallback((path: string, folder = false) => {
    const wanted = [...foldersAbove(path), ...folder ? [path] : []].filter((item) => !latest.current.open.has(item));
    if (!wanted.length) return;
    setTree((now) => ({ ...now, open: new Set([...now.open, ...wanted]) }));
    for (const item of wanted) void load(item);
  }, [load]);
  const collapse = useCallback(() => setTree((now) => ({ ...now, open: new Set() })), []);
  return { ...tree, toggle, reveal, collapse, refresh };
}
