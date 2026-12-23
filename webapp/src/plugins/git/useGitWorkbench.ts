import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceRefresh } from "../files/useWorkspaceRefresh";
import { gitErrorText, isNotRepository } from "./gitMessages";
import { gitRequests, type GitOverview } from "./gitWorkbenchApi";

export type GitNotice = { tone: "ok" | "error"; text: string };
export type GitWorkbench = {
  overview: GitOverview | null;
  /** The workspace is not a repository; `error` holds any other failure to read it. */
  notRepository: boolean;
  error: string;
  loading: boolean;
  /** The action under way, so its button can show it and the others wait. */
  busy: string;
  notice: GitNotice | null;
  /** Goes up whenever the repository may have changed; the tabs reload with it. */
  version: number;
  refresh: () => Promise<void>;
  dismissNotice: () => void;
  /** Runs one action at a time and reloads afterwards. Resolves to undefined when it failed. */
  act: <T>(name: string, action: () => Promise<T>, done?: (value: T) => string | null) => Promise<T | undefined>;
};

/** The panel's shared state: what the repository looks like now, and the one action that may be changing it. */
export function useGitWorkbench(sessionId: string | null, running: boolean): GitWorkbench {
  const [overview, setOverview] = useState<GitOverview | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<GitNotice | null>(null);
  const [version, setVersion] = useState(0);
  const request = useRef<AbortController | null>(null);
  const current = useRef(sessionId);
  current.current = sessionId;

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    request.current?.abort();
    const own = new AbortController();
    request.current = own;
    setLoading(true);
    try {
      const value = await gitRequests.overview(sessionId, own.signal);
      if (own.signal.aborted) return;
      setOverview(value); setFailure(null);
    } catch (error) {
      if (own.signal.aborted) return;
      setOverview(null); setFailure(error);
    }
    setLoading(false);
    setVersion((value) => value + 1);
  }, [sessionId]);

  useEffect(() => {
    setOverview(null); setFailure(null); setNotice(null); setBusy("");
    void refresh();
    return () => request.current?.abort();
  }, [refresh]);
  useWorkspaceRefresh(running, refresh);

  const working = useRef(false);
  const act: GitWorkbench["act"] = useCallback(async (name, action, done) => {
    if (working.current) return undefined;
    working.current = true;
    const owner = current.current;
    setBusy(name); setNotice(null);
    try {
      const value = await action();
      if (current.current !== owner) return value;
      const text = done?.(value);
      if (text) setNotice({ tone: "ok", text });
      return value;
    } catch (error) {
      if (current.current === owner) setNotice({ tone: "error", text: gitErrorText(error) });
      return undefined;
    } finally {
      working.current = false;
      if (current.current === owner) { setBusy(""); void refresh(); }
    }
  }, [refresh]);

  const notRepository = isNotRepository(failure);
  return {
    overview, notRepository, error: failure && !notRepository ? gitErrorText(failure) : "", loading, busy, notice, version,
    refresh, act, dismissNotice: useCallback(() => setNotice(null), []),
  };
}
