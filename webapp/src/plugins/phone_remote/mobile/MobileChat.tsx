/**
 * One conversation on the phone: the live transcript (the desktop's own snapshot stream), approvals and
 * questions the run waits on, and the composer. Tavern stories lazy-load the Tavern package's MobileChatStage
 * (full desktop roleplay parity) while work chats stay lightweight.
 */
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, Copy } from "lucide-react";
import { t as tr, useLocale } from "../../../i18n";
import {
  loadOlderConversationPage, mergeTimelineRowsByIdentity, parseConversationSnapshot, withAssistantStream,
  type ConversationSnapshot, type TimelineRow,
} from "../../../xuenessWorkbench";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import { startConversationUpdates } from "../../sessions/LiveConversation";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { PendingQuestion, QuestionResume } from "../../sessions/PendingQuestion";
import { SessionRequestError } from "../../sessions/sessionRequestErrors";
import {
  approvePending, createSession, rewindConversation, runSession, sendTurn, stopSession,
  updateConversationMessage, updateReplyVersion,
} from "../../sessions/sessionWriteApi";
import type { ReplyAction } from "../../sessions/conversationTypes";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import {
  createMobileQuestionTransport, detectPhoneAuthBlock, loadMobileSnapshot, localizeMobileError, preparePhotos, runChoices,
  type ComposerCatalog, type MobileChoices, type PhoneAuthBlock,
} from "./mobileApi";
import { MobileApprovalCard, MobileChatRow } from "./MobileChatRows";
import { MobileComposer } from "./MobileComposer";
import { MobileErrorBoundary } from "./MobileControls";

// The Tavern package draws the story; the host module (conversation renderer included) loads with it, not with the phone's first chunk.
const MobileChatStage = lazy(() => import("./phonePluginHost").then(host => host.loadMobileChatStage()).then(component => ({ default: component })));

type Props = {
  space: "work" | "tavern";
  sessionId: string | null; catalog: ComposerCatalog | null; choices: MobileChoices | null; yoloConfirmed: boolean;
  modelLabel: string | null; effectivePluginIds: ReadonlySet<string>; stories?: SessionSummary[];
  onBack(): void; onCreated(id: string): void; onControls(): void;
  onOpenTavernSession(id: string, modelId?: string | null): void;
  onTavernLibrary(): void; onExitTavern(): void;
  onSessionPermission(id: string, mode: PermissionMode): void;
  onUpdateChoices?(next: MobileChoices): void; onRefreshSessions?(): void;
  onAuthBlock(block: PhoneAuthBlock): void;
};

export function MobileChat({
  space, sessionId, catalog, choices, yoloConfirmed, modelLabel, effectivePluginIds, stories,
  onBack, onCreated, onControls, onOpenTavernSession, onTavernLibrary, onExitTavern,
  onSessionPermission, onUpdateChoices, onRefreshSessions, onAuthBlock,
}: Props): React.JSX.Element {
  useLocale();
  const tavernEffective = effectivePluginIds.has("tavern");
  const filesEffective = effectivePluginIds.has("files");
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [olderPrefix, setOlderPrefix] = useState<{ sessionId: string; rows: TimelineRow[]; before: number; hasOlder: boolean } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const [live, setLive] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [pollStopped, setPollStopped] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [copiedSeq, setCopiedSeq] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const olderAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; uploadAbortRef.current?.abort(); uploadAbortRef.current = null; olderAbortRef.current?.abort(); olderAbortRef.current = null; };
  }, []);

  useEffect(() => { setOlderPrefix(null); setOlderError(""); setLoadingOlder(false); }, [sessionId]);

  const applySnapshot = useCallback((next: ConversationSnapshot) => {
    if (!mountedRef.current) return;
    setSnapshot(next); setPollStopped(false);
    const mode = next.session.permission_mode;
    if (isPermissionMode(mode)) onSessionPermission(next.session.id, mode);
  }, [onSessionPermission]);

  const fetchSnapshot = useCallback(async (sid: string, signal?: AbortSignal) => {
    try {
      const parsed = await loadMobileSnapshot(sid, signal);
      if (!signal?.aborted && mountedRef.current) applySnapshot(parsed);
    } catch (cause) {
      if (signal?.aborted || !mountedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block) { onAuthBlock(block); return; }
      if (cause instanceof SessionRequestError && cause.status === 404) { setPollStopped(true); setError(tr("找不到这个会话，可能已被删除。")); return; }
      if (cause instanceof SessionRequestError && (cause.status === 401 || cause.status === 403 || cause.status === 429)) setPollStopped(true);
      setError(localizeMobileError(cause));
    }
  }, [applySnapshot, onAuthBlock]);

  useEffect(() => {
    setLive(false);
    if (!sessionId) { setSnapshot(null); setPollStopped(false); return undefined; }
    const controller = new AbortController();
    void fetchSnapshot(sessionId, controller.signal);
    const stopSse = typeof EventSource === "undefined" ? undefined : startConversationUpdates(
      sessionId, value => applySnapshot(parseConversationSnapshot(sessionId, value)), connected => { if (mountedRef.current) setLive(connected); },
    );
    return () => { controller.abort(); stopSse?.(); };
  }, [sessionId, sseEpoch, fetchSnapshot, applySnapshot]);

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

  const rows = useMemo(() => {
    if (!snapshot) return [];
    const base = projectSnapshotTimelineRows(snapshot, filesEffective);
    const merged = olderPrefix?.sessionId === snapshot.session.id ? mergeTimelineRowsByIdentity(olderPrefix.rows, base) : base;
    return withAssistantStream(merged, snapshot.session.streaming);
  }, [snapshot, filesEffective, olderPrefix]);

  const session = snapshot?.session;
  const running = session?.status === "running" || session?.status === "pending" || session?.streaming?.status === "streaming";
  useEffect(() => { if (!running) setStopping(false); }, [running]);

  const pending = (session?.pending ?? []).filter(item => !item.granted);
  const pendingToolIds = useMemo(() => new Set(pending.map(item => item.tool_call_id)), [pending]);
  const turnAnswers = useMemo(() => {
    const map = new Map<string, string>();
    let lastAssistantText = "";
    for (const row of rows) {
      if (row.kind !== "assistant") continue;
      const text = (row.displayText ?? row.text).trim();
      if (text) { lastAssistantText = text; if (row.turnId) map.set(row.turnId, text); }
    }
    return { map, lastAssistantText };
  }, [rows]);

  const lastRow = rows.at(-1);
  const lastRowSize = !lastRow ? 0
    : lastRow.kind === "assistant" ? (lastRow.displayText ?? lastRow.text).length + (lastRow.reasoning?.length ?? 0)
    : lastRow.kind === "user" ? (lastRow.displayText ?? lastRow.text).length
    : lastRow.kind === "tool" ? lastRow.subject.length + lastRow.error.length : 0;
  useEffect(() => {
    const node = scroller.current;
    if (node && node.scrollHeight - node.scrollTop - node.clientHeight < 240) node.scrollTop = node.scrollHeight;
  }, [rows.length, lastRowSize, pending.length, session?.pending_question]);

  const act = useCallback(async <T extends { ok: boolean; error?: string } | void>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return undefined;
    busyRef.current = true; setBusy(true); setError("");
    try {
      const result = await work();
      if (result && !result.ok) {
        const block = detectPhoneAuthBlock(result.error);
        if (block) { onAuthBlock(block); return result; }
        setError(localizeMobileError(result.error ?? tr("操作没有完成")));
      }
      return result;
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return undefined;
      const block = detectPhoneAuthBlock(cause);
      if (block) { onAuthBlock(block); return undefined; }
      setError(localizeMobileError(cause)); return undefined;
    } finally {
      busyRef.current = false; if (mountedRef.current) setBusy(false);
    }
  }, [onAuthBlock]);

  const activePermission: PermissionMode = choices?.permission
    ?? (isPermissionMode(session?.permission_mode) ? session.permission_mode : "build");
  const effectiveChoicesForRun = useMemo(() => (choices ? { ...choices, permission: activePermission } : null), [choices, activePermission]);
  const tavernRunChoices = useMemo(() => {
    if (!effectiveChoicesForRun) return null;
    const safe: MobileChoices = effectiveChoicesForRun.permission === "yolo" ? { ...effectiveChoicesForRun, permission: "build" } : effectiveChoicesForRun;
    return runChoices(safe, false);
  }, [effectiveChoicesForRun]);

  const send = async (text: string, photos: File[], isTavern = false): Promise<boolean> => {
    if (!effectiveChoicesForRun) { setError(tr("电脑上还没有可用的模型，请先在电脑上配置模型。")); return false; }
    const root = session?.root ?? catalog?.root ?? undefined;
    if (!root) { setError(tr("电脑上还没有选择工作区。")); return false; }
    let cleared = false;
    await act(async () => {
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      try {
        const prepared = await preparePhotos(text, photos, { root, ...(sessionId ? { sessionId } : {}) }, effectiveChoicesForRun, controller.signal);
        controller.signal.throwIfAborted();
        const opts = isTavern && tavernRunChoices ? tavernRunChoices : runChoices(effectiveChoicesForRun, yoloConfirmed);
        const result = sessionId
          ? await sendTurn(sessionId, prepared.text, opts, prepared.token)
          : await createSession(prepared.text, opts, { root, ...(prepared.token ? { prepared_token: prepared.token } : {}) }, onCreated);
        cleared = Boolean(result.ok || result.accepted);
        return result;
      } finally {
        if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      }
    });
    return cleared;
  };

  const retryRun = async (): Promise<boolean> => {
    if (!sessionId || !effectiveChoicesForRun) return false;
    const opts = isTavernView && tavernRunChoices ? tavernRunChoices : runChoices(effectiveChoicesForRun, yoloConfirmed);
    const res = await act(() => runSession(sessionId, opts));
    return Boolean(res?.ok);
  };
  const handleContinue = async (): Promise<boolean> => {
    const st = session?.status;
    if (st === "pending" || st === "paused" || st === "interrupted" || st === "failed" || st === "provider_error") return retryRun();
    return send(tr("（继续）"), [], true);
  };
  const copyAssistant = (seq: number, text: string) => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text).then(() => {
      if (!mountedRef.current) return;
      setCopiedSeq(seq);
      window.setTimeout(() => { if (mountedRef.current) setCopiedSeq(cur => (cur === seq ? null : cur)); }, 1600);
    }).catch(() => undefined);
  };
  const handleStop = () => {
    if (!sessionId || stopping) return;
    void act(async () => {
      const result = await stopSession(sessionId, session?.active_turn_id ?? null);
      if (result.ok && result.value.stopping) setStopping(true);
      return result;
    });
  };
  const handleBack = () => { uploadAbortRef.current?.abort(); uploadAbortRef.current = null; onBack(); };
  const questionTransport = useMemo(() => createMobileQuestionTransport(onAuthBlock), [onAuthBlock]);

  const handleLoadOlder = useCallback(async () => {
    const win = snapshot?.window;
    if (!sessionId || !win || loadingOlder) return;
    const before = olderPrefix?.sessionId === sessionId ? olderPrefix.before : win.start;
    if (before <= 0) return;
    olderAbortRef.current?.abort();
    const controller = new AbortController();
    olderAbortRef.current = controller;
    setLoadingOlder(true); setOlderError("");
    try {
      const result = await loadOlderConversationPage(sessionId, before, win.messageRevision, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      if (!result.ok || !result.value.window) {
        setOlderError(result.ok ? tr("无法读取更早的会话记录，请刷新后重试。") : localizeMobileError(result.error));
        return;
      }
      const pageRows = projectSnapshotTimelineRows(result.value, filesEffective);
      setOlderPrefix(prev => ({
        sessionId,
        rows: mergeTimelineRowsByIdentity(pageRows, prev?.sessionId === sessionId ? prev.rows : []),
        before: result.value.window!.start,
        hasOlder: result.value.window!.hasOlder,
      }));
    } catch (cause) {
      if (!controller.signal.aborted && mountedRef.current) setOlderError(localizeMobileError(cause));
    } finally {
      if (mountedRef.current) setLoadingOlder(false);
    }
  }, [snapshot?.window, sessionId, loadingOlder, olderPrefix, filesEffective]);

  const handleReplyAction = useCallback(async (action: ReplyAction, row: Extract<TimelineRow, { kind: "assistant" }>): Promise<boolean> => {
    if (!sessionId) return false;
    const res = await act(async () => {
      if (action.kind !== "regenerate") {
        const updated = await updateReplyVersion(sessionId, row, action.kind === "select" ? { action: "select_version", version: action.version } : { action: "edit_reply", text: action.text });
        await fetchSnapshot(sessionId);
        return updated;
      }
      const updated = await updateReplyVersion(sessionId, row, { action: "regenerate" });
      if (!updated.ok) return updated;
      await fetchSnapshot(sessionId);
      if (!tavernRunChoices) return updated;
      return runSession(sessionId, tavernRunChoices);
    });
    return Boolean(res?.ok);
  }, [sessionId, act, fetchSnapshot, tavernRunChoices]);

  const handleEditMessage = useCallback(async (row: Extract<TimelineRow, { kind: "user" }>, text: string, onAccepted: () => void): Promise<boolean> => {
    if (!sessionId) return false;
    let accepted = false;
    const res = await act(async () => {
      const updated = await updateConversationMessage(sessionId, row, { action: "edit", text });
      if (!updated.ok) return updated;
      accepted = true; onAccepted();
      await fetchSnapshot(sessionId);
      if (!tavernRunChoices) return updated;
      return runSession(sessionId, tavernRunChoices);
    });
    return Boolean(res?.ok || accepted);
  }, [sessionId, act, fetchSnapshot, tavernRunChoices]);

  const handleRewindMessage = useCallback(async (row: Extract<TimelineRow, { kind: "user" }>): Promise<boolean> => {
    if (!sessionId) return false;
    const res = await act(async () => {
      const rewound = await rewindConversation(sessionId, row);
      await fetchSnapshot(sessionId);
      return rewound;
    });
    return Boolean(res?.ok);
  }, [sessionId, act, fetchSnapshot]);

  const yoloActive = activePermission === "yolo";
  const showFailureBanner = Boolean(sessionId && !running && !pending.length && !session?.pending_question
    && (session?.pause_reason || session?.status === "failed" || session?.status === "provider_error"));

  const timeline = <>{rows.map(row => {
    const copyText = row.kind === "assistant" && !row.streaming ? (row.displayText ?? row.text).trim() : "";
    return <React.Fragment key={`${row.kind}-${row.seq}`}>
      <MobileChatRow row={row} pendingToolIds={pendingToolIds}
        turnAnswer={row.kind === "completion" ? (row.turnId ? turnAnswers.map.get(row.turnId) ?? "" : turnAnswers.lastAssistantText) : ""} />
      {copyText && <div className="xn-m-msg__foot">
        <button type="button" className="xn-m-copy-btn" onClick={() => copyAssistant(row.seq, copyText)}>
          {copiedSeq === row.seq ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span>{tr(copiedSeq === row.seq ? "已复制" : "复制")}</span>
        </button>
      </div>}
    </React.Fragment>;
  })}</>;

  const notices = <>
    {pending.map(item => <MobileApprovalCard key={item.tool_call_id} item={item} busy={busy}
      onAnswer={(decision, scope) => void act(async () => {
        const result = await approvePending(sessionId!, item, undefined, decision, scope ? { scope } : {});
        if (!result.ok) return result;
        if (!result.resumed && effectiveChoicesForRun) return runSession(sessionId!, runChoices(effectiveChoicesForRun, yoloConfirmed));
        return result;
      })} />)}
    {sessionId && session?.pending_question && <PendingQuestion sessionId={sessionId} pendingQuestion={session.pending_question}
      enabled={Boolean(sessionId && session.pending_question)} disabled={busy} transport={questionTransport}
      onSubmitted={async (sid, continueRun, questionCurrent) => {
        if (!questionCurrent()) return;
        if (continueRun && effectiveChoicesForRun) {
          const rerun = await act(() => runSession(sid, runChoices(effectiveChoicesForRun, yoloConfirmed)));
          if (rerun && !rerun.ok) throw new Error(localizeMobileError(rerun.error));
        }
        await fetchSnapshot(sid);
      }} />}
    {sessionId && session && <QuestionResume enabled resumeBudgetEnabled pauseCode={session.pause_code}
      status={session.status} pendingQuestion={session.pending_question} disabled={busy || running} onResume={retryRun} />}
    {showFailureBanner && <section className="xn-m-card xn-m-card--danger" role="alert">
      <strong>{session?.status === "provider_error" ? tr("模型连接失败") : session?.status === "failed" ? tr("运行失败") : tr("运行已暂停")}</strong>
      <p>{session?.pause_reason ? localizeMobileError(session.pause_reason) : tr(session?.status === "provider_error" ? "模型连接失败，可以重试。" : "这一轮运行没有完成，可以重试。")}</p>
      {effectiveChoicesForRun && <div className="xn-m-card__actions"><button type="button" className="xn-m-primary" disabled={busy} onClick={() => void retryRun()}>{tr("重试运行")}</button></div>}
    </section>}
  </>;

  const presentation = session?.presentation ?? null;
  const isTavernView = Boolean(sessionId && tavernEffective && (presentation?.plugin === "tavern" || (space === "tavern" && !session)));
  const hasOlder = olderPrefix?.sessionId === sessionId ? olderPrefix.hasOlder : Boolean(snapshot?.window?.hasOlder);

  if (isTavernView) {
    if (!session || !presentation || presentation.plugin !== "tavern") {
      return <div className="xn-m-chat" data-testid="mobile-tavern-loading">
        <header className="xn-m-bar">
          <button type="button" className="xn-m-icon" onClick={handleBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
          <strong className="xn-m-bar__title">{tr("酒馆")}</strong>
        </header>
        {error ? <p className="xn-m-error" role="alert">{error}</p> : <p className="xn-m-muted" role="status">{tr("正在加载酒馆故事…")}</p>}
      </div>;
    }
    return <MobileErrorBoundary resetKey={sessionId!} onBack={handleBack}>
      <Suspense fallback={<div className="xn-m-chat"><p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p></div>}>
        <MobileChatStage
          session={session} rows={rows} presentation={presentation} notices={notices}
          effectivePluginIds={effectivePluginIds} pendingToolIds={pendingToolIds}
          running={running} stopping={stopping} disabled={busy} sendDisabled={!effectiveChoicesForRun}
          modelLabel={modelLabel} modelId={choices?.providerId ?? null} error={error}
          stories={stories} catalog={catalog} choices={choices}
          onUpdateChoices={onUpdateChoices} onRefreshSessions={onRefreshSessions}
          onRefreshSnapshot={() => { if (sessionId) void fetchSnapshot(sessionId); }} onAuthBlock={onAuthBlock}
          hasOlder={hasOlder} loadingOlder={loadingOlder} olderError={olderError}
          onLoadOlder={() => void handleLoadOlder()} send={text => send(text, [], true)}
          onContinue={handleContinue} stop={handleStop}
          onReplyAction={handleReplyAction} onEdit={handleEditMessage} onRewind={handleRewindMessage}
          onBack={handleBack} onSwitchStory={onOpenTavernSession} onOpenLibrary={onTavernLibrary} onExitTavern={onExitTavern}
        />
      </Suspense>
    </MobileErrorBoundary>;
  }

  return <div className="xn-m-chat">
    <header className="xn-m-bar">
      <button type="button" className="xn-m-icon" onClick={handleBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
      <div className="xn-m-bar__title">
        <strong>{session?.title || session?.task || tr("新对话")}</strong>
        <small>{[stopping ? tr("正在停止…") : running ? tr("运行中") : "", modelLabel ?? "", sessionId && !live && !pollStopped ? tr("正在重连…") : ""].filter(Boolean).join(" · ")}</small>
      </div>
      <div className="xn-m-bar__actions">
        {yoloActive && <span className="xn-m-yolo-badge" role="status">{tr("完全访问")}</span>}
        <button type="button" className="xn-m-chip" onClick={onControls}>{tr("模型")}</button>
      </div>
    </header>
    <div className="xn-m-scroll" ref={scroller}>
      {!sessionId && <p className="xn-m-muted">{tr("说说你想让电脑上的 Xueness 做什么。可以附上照片。")}</p>}
      {hasOlder && <div className="xn-m-stage__older">
        <button type="button" className="xn-m-chip" disabled={loadingOlder} onClick={() => void handleLoadOlder()}>
          {tr(loadingOlder ? "正在加载更早的消息…" : "加载更早的消息")}
        </button>
      </div>}
      {timeline}
      {notices}
    </div>
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    <MobileComposer running={running} stopping={stopping} busy={busy} onSend={(text, photos) => send(text, photos, false)} onStop={handleStop} />
  </div>;
}
