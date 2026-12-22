import { useCallback, useEffect, useRef, useState } from "react";
import { t as tr } from "../../../i18n";
import { parseConversationSnapshot, type ConversationSnapshot } from "../../../xuenessWorkbench";
import { startConversationUpdates } from "../../sessions/LiveConversation";
import { SessionRequestError } from "../../sessions/sessionRequestErrors";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import { detectPhoneAuthBlock, loadMobileSnapshot, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";

export function useMobileConversation(sessionId: string | null, onSessionPermission: (id: string, mode: PermissionMode) => void,
  onAuthBlock: (block: PhoneAuthBlock) => void) {
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [live, setLive] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [pollStopped, setPollStopped] = useState(false);
  const [networkError, setNetworkError] = useState("");
  const generation = useRef(0);
  const latest = useRef(-1);
  const active = useRef<string | null>(null);

  useEffect(() => {
    active.current = sessionId;
    latest.current = -1;
    setSnapshot(null); setNetworkError(""); setPollStopped(false);
    return () => { active.current = null; generation.current++; };
  }, [sessionId]);

  const applySnapshot = useCallback((next: ConversationSnapshot) => {
    if (next.session.id !== active.current) return;
    const revision = next.window?.historyRevision ?? next.journal.history_revision;
    if (typeof revision === "number" && Number.isSafeInteger(revision)) {
      if (revision < latest.current) return;
      latest.current = revision;
    }
    generation.current++;
    setNetworkError("");
    setSnapshot(next); setPollStopped(false);
    const mode = next.session.permission_mode;
    if (isPermissionMode(mode)) onSessionPermission(next.session.id, mode);
  }, [onSessionPermission]);

  const fetchSnapshot = useCallback(async (sid: string, signal?: AbortSignal) => {
    if (active.current !== sid) return;
    const ticket = ++generation.current;
    const stale = () => signal?.aborted || ticket !== generation.current || active.current !== sid;
    try {
      const parsed = await loadMobileSnapshot(sid, signal);
      if (!stale()) applySnapshot(parsed);
    } catch (cause) {
      if (stale()) return;
      const block = detectPhoneAuthBlock(cause);
      if (block) { onAuthBlock(block); return; }
      if (cause instanceof SessionRequestError && cause.status === 404) { setPollStopped(true); setNetworkError(tr("找不到这个会话，可能已被删除。")); return; }
      if (cause instanceof SessionRequestError && (cause.status === 401 || cause.status === 403 || cause.status === 429)) setPollStopped(true);
      setNetworkError(localizeMobileError(cause));
    }
  }, [applySnapshot, onAuthBlock]);

  useEffect(() => {
    setLive(false);
    if (!sessionId || pollStopped) return undefined;
    const controller = new AbortController();
    // The bounded GET also acknowledges the viewed revision. SSE invalidates late responses.
    void fetchSnapshot(sessionId, controller.signal);
    const stopSse = typeof EventSource === "undefined" ? undefined : startConversationUpdates(
      sessionId, value => applySnapshot(parseConversationSnapshot(sessionId, value)), connected => { if (!controller.signal.aborted) setLive(connected); },
    );
    return () => { controller.abort(); stopSse?.(); };
  }, [sessionId, sseEpoch, pollStopped, fetchSnapshot, applySnapshot]);

  useEffect(() => {
    if (!sessionId || pollStopped) return undefined;
    const onResume = () => {
      if (document.visibilityState !== "visible") return;
      if (!live) setSseEpoch(current => current + 1); else void fetchSnapshot(sessionId);
    };
    window.addEventListener("online", onResume); document.addEventListener("visibilitychange", onResume);
    if (live) return () => { window.removeEventListener("online", onResume); document.removeEventListener("visibilitychange", onResume); };
    const controller = new AbortController();
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true; void fetchSnapshot(sessionId, controller.signal).finally(() => { inFlight = false; });
    }, 2500);
    return () => { clearInterval(timer); controller.abort(); window.removeEventListener("online", onResume); document.removeEventListener("visibilitychange", onResume); };
  }, [sessionId, live, pollStopped, fetchSnapshot]);

  return { snapshot, live, pollStopped, networkError, fetchSnapshot };
}
