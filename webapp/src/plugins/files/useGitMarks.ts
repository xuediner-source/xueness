import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { changeMark, type ChangeMark } from "../git/gitMessages";
import { gitRequests, type ChangedFile } from "../git/gitWorkbenchApi";
import { foldersAbove } from "./fileTree";

export type GitMarks = {
  files: readonly ChangedFile[];
  of: ReadonlyMap<string, ChangeMark>;
  /** Folders with a changed file somewhere below them. */
  folders: ReadonlySet<string>;
  /** Goes up whenever the changes were read again. */
  version: number;
  refresh: () => void;
};

const NONE: readonly ChangedFile[] = [];

/** Uncommitted changes, to mark in the tree. Without the Git plugin or a repository there are none. */
export function useGitMarks(sessionId: string | null, enabled: boolean): GitMarks {
  const [state, setState] = useState<{ files: readonly ChangedFile[]; version: number }>({ files: NONE, version: 0 });
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    request.current?.abort();
    if (!sessionId || !enabled) return setState({ files: NONE, version: 0 });
    const own = new AbortController();
    request.current = own;
    const show = (files: readonly ChangedFile[]) => { if (!own.signal.aborted) setState((old) => ({ files, version: old.version + 1 })); };
    // The Git panel explains what is wrong with a repository; here the marks are simply missing.
    gitRequests.overview(sessionId, own.signal).then((overview) => show(overview.files), () => show(NONE));
  }, [sessionId, enabled]);
  useEffect(() => { refresh(); return () => request.current?.abort(); }, [refresh]);
  const { of, folders } = useMemo(() => ({
    of: new Map(state.files.map((file) => [file.path, changeMark(file)])),
    folders: new Set(state.files.flatMap((file) => foldersAbove(file.path))),
  }), [state.files]);
  return { files: state.files, of, folders, version: state.version, refresh };
}
