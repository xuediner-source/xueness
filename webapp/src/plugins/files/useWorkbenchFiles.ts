/**
 * Files plugin wiring for the workbench: the active session's file candidates
 * and preview, the journal-derived changes view, and the host-side directory
 * browser. Each request is scoped to the session that started it and is
 * dropped (or aborted) when the session changes. Moved unchanged out of
 * XuenessWorkbenchContainer.
 */
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { deriveFileChanges, loadFilePreview, loadFiles, loadJournal, type FileChangeSet, type FilePreview } from "../../xuenessWorkbench";
import { createFolder, type XuenessDirectoryListing } from "../../xuenessWorkspace";
import { getSystemHome, listDirectory } from "./directoryApi";
import { createCleanSessionTransientState, shouldIgnoreSessionResponse } from "../sessions/workbenchSessionState";

type WorkbenchFilesInput = {
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  panel: string;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
};

export function useWorkbenchFiles({ activeId, activeIdRef, panel, isPluginEffective, pluginEffectiveRef }: WorkbenchFilesInput) {
  const mountedRef = useRef(true);
  const filesAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const selectedPathRef = useRef<string | null>(null);
  const changesAbortRef = useRef<AbortController | null>(null);
  const dirAbortRef = useRef<AbortController | null>(null);
  const dirSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      filesAbortRef.current?.abort();
      previewAbortRef.current?.abort();
      changesAbortRef.current?.abort();
      dirAbortRef.current?.abort();
      dirSeqRef.current += 1;
    };
  }, []);

  // Files panel
  const [files, setFiles] = useState<{ path: string; size: number }[]>([]);
  const [filesTruncated, setFilesTruncated] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  selectedPathRef.current = selectedPath;
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [previewError, setPreviewError] = useState("");

  // Changes panel (journal-derived, not a disk diff)
  const [changeSet, setChangeSet] = useState<FileChangeSet | null>(null);
  const [changesError, setChangesError] = useState("");

  // Directory panel (host-side browse; the browser shell has no native folder dialog)
  const [dirListing, setDirListing] = useState<XuenessDirectoryListing | null>(null);
  const [dirError, setDirError] = useState("");
  const [dirLoading, setDirLoading] = useState(false);

  const filesEffective = isPluginEffective("files");

  // Disabling the files plugin aborts every in-flight file/preview/changes/directory read.
  useEffect(() => {
    if (filesEffective) return;
    filesAbortRef.current?.abort();
    filesAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    changesAbortRef.current?.abort();
    changesAbortRef.current = null;
    dirAbortRef.current?.abort();
    dirAbortRef.current = null;
    dirSeqRef.current += 1;
    setDirLoading(false);
  }, [filesEffective]);

  // A session switch drops every in-flight file request and the previous session's file state.
  useEffect(() => {
    filesAbortRef.current?.abort();
    filesAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    changesAbortRef.current?.abort();
    changesAbortRef.current = null;

    const clean = createCleanSessionTransientState();
    setFiles(clean.files);
    setFilesTruncated(clean.filesTruncated);
    setSelectedPath(clean.selectedPath);
    setPreview(clean.preview);
    setPreviewError(clean.previewError);
    setChangeSet(clean.changeSet);
    setChangesError(clean.changesError);
  }, [activeId]);

  /** File candidates for the composer and file views, refreshed with the active conversation. */
  const loadFileCandidates = useCallback(async (id: string) => {
    // File candidates keep their own cancellation scope: a conversation
    // delta must not repeatedly abort a file listing started by an action.
    filesAbortRef.current?.abort();
    const controller = new AbortController();
    filesAbortRef.current = controller;
    const listing = await loadFiles(id, controller.signal);
    if (shouldIgnoreSessionResponse(id, activeIdRef.current, mountedRef.current, controller.signal)
        || !pluginEffectiveRef.current('sessions') || !pluginEffectiveRef.current('files')) return;
    if (listing.ok) {
      setFiles(listing.value.files);
      setFilesTruncated(listing.value.truncated);
    }
  }, []);

  // -- files panel ---------------------------------------------------------
  const handleLoadFiles = useCallback(async () => {
    const currentId = activeId;
    if (!currentId || !isPluginEffective("files")) return;
    filesAbortRef.current?.abort();
    const controller = new AbortController();
    filesAbortRef.current = controller;
    const res = await loadFiles(currentId, controller.signal);
    if (shouldIgnoreSessionResponse(currentId, activeIdRef.current, mountedRef.current, controller.signal) || !pluginEffectiveRef.current("files")) return;
    if (res.ok) {
      setFiles(res.value.files);
      setFilesTruncated(res.value.truncated);
    } else {
      setPreviewError(res.error);
    }
  }, [activeId, isPluginEffective]);

  const handleSelectFile = useCallback(
    async (path: string | null, again = false) => {
      const currentId = activeId;
      if (!currentId || !isPluginEffective("files")) return;
      selectedPathRef.current = path;
      setSelectedPath(path);
      if (!again) { setPreview(null); setPreviewError(""); }
      previewAbortRef.current?.abort();
      if (path === null) return;
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const res = await loadFilePreview(currentId, path, controller.signal, true);
      if (shouldIgnoreSessionResponse(currentId, activeIdRef.current, mountedRef.current, controller.signal)
          || selectedPathRef.current !== path
          || !pluginEffectiveRef.current("files")) return;
      setPreview(res.ok ? res.value : null);
      setPreviewError(res.ok ? "" : res.error);
    },
    [activeId, isPluginEffective],
  );
  /** Reads the index and the open file again; what is on screen stays until the answer is there. */
  const refreshFiles = useCallback(() => {
    void handleLoadFiles();
    if (selectedPathRef.current) void handleSelectFile(selectedPathRef.current, true);
  }, [handleLoadFiles, handleSelectFile]);

  // -- changes panel -------------------------------------------------------
  const handleLoadChanges = useCallback(async () => {
    const currentId = activeId;
    if (!currentId || !isPluginEffective("files")) return;
    setChangesError("");
    changesAbortRef.current?.abort();
    const controller = new AbortController();
    changesAbortRef.current = controller;
    const res = await loadJournal(currentId, controller.signal);
    if (shouldIgnoreSessionResponse(currentId, activeIdRef.current, mountedRef.current, controller.signal) || !pluginEffectiveRef.current("files")) return;
    if (res.ok) setChangeSet(deriveFileChanges(res.value));
    else {
      setChangeSet(null);
      setChangesError(res.error);
    }
  }, [activeId, isPluginEffective]);

  // Load panel data when the panel opens, so each view has a real round trip.
  useEffect(() => {
    if (panel === "files" && isPluginEffective("files")) void handleLoadFiles();
    else if (panel === "changes" && isPluginEffective("files")) void handleLoadChanges();
  }, [panel, activeId, isPluginEffective, handleLoadFiles, handleLoadChanges]);

  // -- directory panel -----------------------------------------------------
  // The browser shell has no native folder dialog, so browsing goes through the
  // host-side directory API. Errors are shown, never swallowed into an empty tree.
  const browseDirectory = useCallback(async (path: string) => {
    if (!pluginEffectiveRef.current("files")) return;
    dirAbortRef.current?.abort();
    const controller = new AbortController();
    dirAbortRef.current = controller;
    const seq = ++dirSeqRef.current;
    setDirLoading(true);
    setDirError("");
    try {
      const value = await listDirectory(path, true, true, controller.signal);
      if (!mountedRef.current || controller.signal.aborted || seq !== dirSeqRef.current || !pluginEffectiveRef.current("files")) return;
      setDirListing({
        path: value.path,
        truncated: value.truncated,
        crumbs: (value.crumbs ?? []).map(({ name, path: at }) => ({ name, path: at })),
        entries: value.entries.map((entry) => {
          const raw = entry as { size?: unknown };
          return {
            name: entry.name,
            path: entry.path,
            isDir: entry.type === "directory",
            ...(typeof raw.size === "number" ? { size: raw.size } : {}),
          };
        }),
      });
    } catch (reason) {
      if (!mountedRef.current || controller.signal.aborted || seq !== dirSeqRef.current || !pluginEffectiveRef.current("files")) return;
      setDirError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current && seq === dirSeqRef.current) setDirLoading(false);
    }
  }, []);

  useEffect(() => {
    if (panel !== "directory" || !filesEffective || dirListing) return;
    dirAbortRef.current?.abort();
    const controller = new AbortController();
    dirAbortRef.current = controller;
    const seq = ++dirSeqRef.current;
    setDirLoading(true);
    setDirError("");
    void (async () => {
      try {
        const home = await getSystemHome(controller.signal);
        if (!mountedRef.current || controller.signal.aborted || seq !== dirSeqRef.current || !pluginEffectiveRef.current("files")) return;
        await browseDirectory(home.homedir);
      } catch (reason) {
        if (!mountedRef.current || controller.signal.aborted || seq !== dirSeqRef.current || !pluginEffectiveRef.current("files")) return;
        setDirLoading(false);
        setDirError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => {
      controller.abort();
      if (dirSeqRef.current === seq) dirSeqRef.current += 1;
    };
  }, [panel, dirListing, filesEffective, browseDirectory]);

  const handleCreateDir = useCallback(
    async (name: string) => {
      if (!dirListing || !pluginEffectiveRef.current("files")) return;
      const res = await createFolder(dirListing.path, name);
      if (!mountedRef.current || !pluginEffectiveRef.current("files")) return;
      if (res.ok) await browseDirectory(dirListing.path);
      else setDirError(res.error);
    },
    [dirListing, browseDirectory],
  );

  return {
    files, filesTruncated, selectedPath, preview, previewError, changeSet, changesError,
    dirListing, dirError, dirLoading, loadFileCandidates, handleSelectFile, refreshFiles, browseDirectory, handleCreateDir,
  };
}
