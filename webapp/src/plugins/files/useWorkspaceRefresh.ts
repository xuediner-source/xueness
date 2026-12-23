import { useEffect, useRef } from "react";

const FOCUS_REFRESH_MS = 3000;

/** Calls `refresh` when the assistant has finished changing files, or the user comes back from an editor or a terminal. */
export function useWorkspaceRefresh(running: boolean, refresh: () => unknown): void {
  const wasRunning = useRef(running), calledAt = useRef(Date.now());
  useEffect(() => {
    if (wasRunning.current && !running) { calledAt.current = Date.now(); refresh(); }
    wasRunning.current = running;
  }, [running, refresh]);
  useEffect(() => {
    const onFocus = () => { if (Date.now() - calledAt.current > FOCUS_REFRESH_MS) { calledAt.current = Date.now(); refresh(); } };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
}
