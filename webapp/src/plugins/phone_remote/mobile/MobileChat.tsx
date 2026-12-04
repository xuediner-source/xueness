/**
 * One conversation on the phone: the live transcript (the desktop's own snapshot stream), approvals and
 * questions the run waits on, and the composer. A new conversation starts in the desktop's default workspace.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { parseConversationSnapshot, withAssistantStream, type ConversationSnapshot, type TimelineRow } from "../../../xuenessWorkbench";
import { startConversationUpdates } from "../../sessions/LiveConversation";
import { cachedMarkdownElements } from "../../sessions/markdownRenderer";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { completionPresentation, isDuplicateCompletionAnswer, shouldHideCompletionCard } from "../../sessions/completionPresentation";
import { PendingQuestion, QuestionResume } from "../../sessions/PendingQuestion";
import { SessionRequestError } from "../../sessions/sessionRequestErrors";
import { approvePending, createSession, runSession, sendTurn, stopSession } from "../../sessions/sessionWriteApi";
import type { PendingApproval } from "../../sessions/approvalTypes";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import {
  createMobileQuestionTransport, detectPhoneAuthBlock, loadMobileSnapshot, localizeMobileError, preparePhotos, runChoices,
  type ComposerCatalog, type MobileChoices, type PhoneAuthBlock,
} from "./mobileApi";
import { MobileComposer } from "./MobileComposer";
import { MobileErrorBoundary } from "./MobileControls";
import { MobileStage, type StagePresentation } from "./MobileStage";

type Props = {
  sessionId: string | null; catalog: ComposerCatalog | null; choices: MobileChoices | null; yoloConfirmed: boolean;
  modelLabel: string | null; tavernEffective: boolean; filesEffective: boolean;
  onBack(): void; onCreated(id: string): void; onControls(): void; onTavern(): void;
  onSessionPermission(id: string, mode: PermissionMode): void; onAuthBlock(block: PhoneAuthBlock): void;
};

const TOOL_STATUS: Record<string, string> = {
  queued: "…", running: "…", pending: "…", completed: "✓", ok: "✓",
  failed: "✗", error: "✗", denied: "⊘", rejected: "⊘", cancelled: "⊘", stopped: "■",
};
const APPROVAL_LABELS: Record<string, string> = { exec: "执行命令", write: "写入文件", edit: "修改文件" };

function Row({ row, pendingToolIds, turnAnswer }: { row: TimelineRow; pendingToolIds: ReadonlySet<string>; turnAnswer: string }): React.JSX.Element | null {
  if (row.kind === "user") return <div className="xn-m-msg xn-m-msg--user">{row.displayText ?? row.text}</div>;
  if (row.kind === "assistant") {
    const content = row.displayText ?? row.text;
    if (!content.trim() && !row.reasoning) return null;
    return <div className="xn-m-msg xn-m-msg--assistant">
      {row.reasoning && <details className="xn-m-reasoning"><summary>{tr("思考过程")}</summary><div>{row.reasoning}</div></details>}
      {content.trim() && <div className="xn-md xn-markdown">{cachedMarkdownElements(content, !row.streaming, !!row.streaming)}</div>}
      {row.interrupted && <p className="xn-m-note">{tr("这次回复已中断，收到的内容已保留。")}</p>}
    </div>;
  }
  if (row.kind === "tool") {
    const waitingApproval = pendingToolIds.has(row.toolCallId);
    const displayStatus = waitingApproval ? "pending" : row.status;
    return <div className="xn-m-tool" data-status={displayStatus}>
      <span>{TOOL_STATUS[displayStatus] ?? "·"}</span><strong>{row.name}</strong><span className="xn-m-tool__subject">{row.subject}</span>
      {waitingApproval ? <span className="xn-m-tool__waiting">{tr("等待批准")}</span> : row.error && <em>{row.error}</em>}
    </div>;
  }
  if (row.kind === "subagent") {
    return <div className="xn-m-tool"><span>⧉</span><strong>{row.agent || tr("子代理")}</strong><span className="xn-m-tool__subject">{row.label}</span></div>;
  }
  if (row.kind === "completion") {
    const hasAssistant = Boolean(turnAnswer.trim());
    if (hasAssistant && (shouldHideCompletionCard(row, turnAnswer, false) || isDuplicateCompletionAnswer(row.summary, turnAnswer, false))) return null;
    const view = completionPresentation(row, false);
    if (hasAssistant) {
      return row.status === "incomplete" || row.deliveryStatus === "failed" || row.toolExecutionStatus === "failed"
        ? <p className="xn-m-note">{view.title}</p>
        : null;
    }
    return view.summary ? <p className="xn-m-note">{view.summary}</p> : null;
  }
  return null;
}

function ApprovalCard({ item, busy, onAnswer }: {
  item: PendingApproval; busy: boolean; onAnswer(decision: "approve" | "reject", scope?: "session"): void;
}): React.JSX.Element {
  const canAllowSession = Boolean(item.waiting && !item.oneShot);
  const label = APPROVAL_LABELS[item.name] ? tr(APPROVAL_LABELS[item.name]) : item.name;
  return <section className="xn-m-card xn-m-card--approval" aria-label={tr("需要你批准")}>
    <strong>{tf("需要批准：{0}", [label])}</strong>
    <pre>{item.preview || item.subject}</pre>
    <div className="xn-m-card__actions">
      <button type="button" className="xn-m-primary" disabled={busy} onClick={() => onAnswer("approve")}>{tr("允许这一次")}</button>
      {canAllowSession && <button type="button" disabled={busy} onClick={() => onAnswer("approve", "session")}>{tr("本会话都允许")}</button>}
      <button type="button" disabled={busy} onClick={() => onAnswer("reject")}>{tr("拒绝")}</button>
    </div>
  </section>;
}

export function MobileChat({
  sessionId, catalog, choices, yoloConfirmed, modelLabel, tavernEffective, filesEffective,
  onBack, onCreated, onControls, onTavern, onSessionPermission, onAuthBlock,
}: Props): React.JSX.Element {
  useLocale();
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [live, setLive] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [pollStopped, setPollStopped] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; uploadAbortRef.current?.abort(); uploadAbortRef.current = null; };
  }, []);

  const applySnapshot = useCallback((next: ConversationSnapshot) => {
    if (!mountedRef.current) return;
    setSnapshot(next);
    setPollStopped(false);
    const mode = next.session.permission_mode;
    if (isPermissionMode(mode)) onSessionPermission(next.session.id, mode);
  }, [onSessionPermission]);

  const fetchSnapshot = useCallback(async (sid: string, signal?: AbortSignal) => {
    try {
      const parsed = await loadMobileSnapshot(sid, signal);
      if (signal?.aborted || !mountedRef.current) return;
      applySnapshot(parsed);
    } catch (cause) {
      if (signal?.aborted || !mountedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block) { onAuthBlock(block); return; }
      if (cause instanceof SessionRequestError && cause.status === 404) {
        setPollStopped(true);
        setError(tr("找不到这个会话，可能已被删除。"));
        return;
      }
      if (cause instanceof SessionRequestError && (cause.status === 401 || cause.status === 403 || cause.status === 429)) {
        setPollStopped(true);
      }
      setError(localizeMobileError(cause));
    }
  }, [applySnapshot, onAuthBlock]);

  // Subscribe to SSE updates (validating every snapshot) + fetch initial snapshot on open/reconnect.
  useEffect(() => {
    setLive(false);
    if (!sessionId) { setSnapshot(null); setPollStopped(false); return undefined; }
    const controller = new AbortController();
    void fetchSnapshot(sessionId, controller.signal);
    const stopSse = typeof EventSource === "undefined"
      ? undefined
      : startConversationUpdates(
          sessionId,
          value => applySnapshot(parseConversationSnapshot(sessionId, value)),
          connected => { if (mountedRef.current) setLive(connected); },
        );
    return () => { controller.abort(); stopSse?.(); };
  }, [sessionId, sseEpoch, fetchSnapshot, applySnapshot]);

  // Polling fallback when SSE is disconnected & visible; reconnect SSE on visibility/online.
  useEffect(() => {
    if (!sessionId || pollStopped) return undefined;
    const onResume = () => {
      if (document.visibilityState !== "visible") return;
      if (!live) setSseEpoch(current => current + 1);
      else void fetchSnapshot(sessionId);
    };
    window.addEventListener("online", onResume);
    document.addEventListener("visibilitychange", onResume);
    if (live) {
      return () => { window.removeEventListener("online", onResume); document.removeEventListener("visibilitychange", onResume); };
    }
    const controller = new AbortController();
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void fetchSnapshot(sessionId, controller.signal).finally(() => { inFlight = false; });
    }, 2500);
    return () => {
      clearInterval(timer);
      controller.abort();
      window.removeEventListener("online", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [sessionId, live, pollStopped, fetchSnapshot]);

  const rows = useMemo(() => (snapshot ? withAssistantStream(projectSnapshotTimelineRows(snapshot, filesEffective), snapshot.session.streaming) : []), [snapshot, filesEffective]);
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
    busyRef.current = true;
    setBusy(true);
    setError("");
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
      setError(localizeMobileError(cause));
      return undefined;
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [onAuthBlock]);

  const activePermission: PermissionMode = choices?.permission
    ?? (isPermissionMode(session?.permission_mode) ? session.permission_mode : "build");
  const effectiveChoicesForRun = useMemo(() => (choices ? { ...choices, permission: activePermission } : null), [choices, activePermission]);

  const send = async (text: string, photos: File[]): Promise<boolean> => {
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
        const opts = runChoices(effectiveChoicesForRun, yoloConfirmed);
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

  const retryRun = async () => {
    if (!sessionId || !effectiveChoicesForRun) return;
    await act(() => runSession(sessionId, runChoices(effectiveChoicesForRun, yoloConfirmed)));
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

  const yoloActive = activePermission === "yolo";
  const showFailureBanner = Boolean(sessionId && !running && !pending.length && !session?.pending_question
    && (session?.pause_reason || session?.status === "failed" || session?.status === "provider_error"));

  const timeline = <>{rows.map(row => <Row key={`${row.kind}-${row.seq}`} row={row} pendingToolIds={pendingToolIds}
    turnAnswer={row.kind === "completion" ? (row.turnId ? turnAnswers.map.get(row.turnId) ?? "" : turnAnswers.lastAssistantText) : ""} />)}</>;

  const notices = <>
    {pending.map(item => <ApprovalCard key={item.tool_call_id} item={item} busy={busy}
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

  const presentation = (session as { presentation?: StagePresentation | null } | undefined)?.presentation;
  if (sessionId && tavernEffective && presentation?.plugin === "tavern") {
    return <MobileErrorBoundary resetKey={sessionId} onBack={handleBack}>
      <MobileStage sessionId={sessionId} title={session?.title || session?.task || ""} presentation={presentation}
        timeline={timeline} notices={notices} running={running} stopping={stopping} disabled={busy}
        sendDisabled={!effectiveChoicesForRun} modelLabel={modelLabel} error={error} send={text => send(text, [])}
        stop={handleStop} openSession={id => onCreated(id)} openLibrary={onTavern} exit={handleBack}
        fallback={<p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p>} />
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
      {timeline}
      {notices}
    </div>
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    <MobileComposer running={running} stopping={stopping} busy={busy} onSend={send} onStop={handleStop} />
  </div>;
}
