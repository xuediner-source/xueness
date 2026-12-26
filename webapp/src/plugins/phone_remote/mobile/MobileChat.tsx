/**
 * One conversation on the phone: the live transcript (the desktop's own snapshot stream), approvals and
 * questions the run waits on, and the composer. Tavern stories lazy-load the Tavern package's MobileChatStage
 * (full desktop roleplay parity) while work chats stay lightweight.
 */
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { pauseReasonText } from "../../sessions/plainWords";
import { runFailureText } from "../../sessions/runFailure";
import {
  loadOlderConversationPage, mergeTimelineRowsByIdentity, withAssistantStream,
  type TimelineRow,
} from "../../../xuenessWorkbench";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import { useMobileConversation } from "./useMobileConversation";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { TaskPlan } from "../../planning/TaskPlan";
import { PendingQuestion, QuestionResume } from "../../sessions/PendingQuestion";
import {
  approvePending, createSession, rewindConversation, runSession, sendTurn, stopSession,
  updateConversationMessage, updateReplyVersion,
} from "../../sessions/sessionWriteApi";
import type { ReplyAction } from "../../sessions/conversationTypes";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import {
  createMobileQuestionTransport, detectPhoneAuthBlock, localizeMobileError, preparePhotos, runChoices,
  type ComposerCatalog, type MobileChoices, type PhoneAuthBlock,
} from "./mobileApi";
import { isConnectionLost } from "../../sessions/sessionRequestErrors";
import { untilAccepted, type RunOutcome } from "./mobileRun";
import { MobileApprovalCard } from "./MobileChatRows";
import { MobileTurns } from "./MobileTurns";
import { projectOf } from "./mobileOverview";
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
  const { snapshot, live, pollStopped, networkError, fetchSnapshot } = useMobileConversation(
    effectivePluginIds.has("sessions") ? sessionId : null, onSessionPermission, onAuthBlock);
  const [olderPrefix, setOlderPrefix] = useState<{ sessionId: string; rows: TimelineRow[]; before: number; hasOlder: boolean } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const [actionError, setError] = useState("");
  const error = actionError || networkError;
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

  /** The end of a run nobody waits for: only a refusal is worth a word, a failed run says so in the conversation itself. */
  const runEnded = useCallback((result: RunOutcome) => {
    if (!mountedRef.current || result.ok || isConnectionLost(result.error)) return;
    const block = detectPhoneAuthBlock(result.error);
    if (block) onAuthBlock(block); else setError(localizeMobileError(result.error ?? tr("操作没有完成")));
  }, [onAuthBlock]);
  const follow = useCallback((sid: string, opts: ReturnType<typeof runChoices>) => {
    void runSession(sid, opts).then(runEnded, (cause: unknown) => runEnded({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }));
  }, [runEnded]);

  const activePermission: PermissionMode = choices?.permission
    ?? (isPermissionMode(session?.permission_mode) ? session.permission_mode : "build");
  const effectiveChoicesForRun = useMemo(() => (choices ? { ...choices, permission: activePermission } : null), [choices, activePermission]);
  const tavernRunChoices = useMemo(() => {
    if (!effectiveChoicesForRun) return null;
    const safe: MobileChoices = effectiveChoicesForRun.permission === "yolo" ? { ...effectiveChoicesForRun, permission: "build" } : effectiveChoicesForRun;
    return runChoices(safe, false);
  }, [effectiveChoicesForRun]);

  const send = async (text: string, photos: File[], isTavern = false): Promise<boolean> => {
    if (!effectiveChoicesForRun) { setError(tr(catalog ? "电脑上还没有可用的模型，请先在电脑上配置模型。" : "还在读取电脑上的模型，稍等一下再发。")); return false; }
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
        const result = await untilAccepted(accepted => sessionId
          ? sendTurn(sessionId, prepared.text, opts, prepared.token, accepted)
          : createSession(prepared.text, opts, { root, ...(prepared.token ? { prepared_token: prepared.token } : {}) }, id => { accepted(); onCreated(id); }), runEnded);
        cleared = Boolean(result.ok || result.accepted);
        if (cleared && sessionId) await fetchSnapshot(sessionId);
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
    const res = await act(async () => { follow(sessionId, opts); await fetchSnapshot(sessionId); return { ok: true }; });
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
      if (tavernRunChoices) follow(sessionId, tavernRunChoices);
      return updated;
    });
    return Boolean(res?.ok);
  }, [sessionId, act, fetchSnapshot, tavernRunChoices, follow]);

  const handleEditMessage = useCallback(async (row: Extract<TimelineRow, { kind: "user" }>, text: string, onAccepted: () => void): Promise<boolean> => {
    if (!sessionId) return false;
    let accepted = false;
    const res = await act(async () => {
      const updated = await updateConversationMessage(sessionId, row, { action: "edit", text });
      if (!updated.ok) return updated;
      accepted = true; onAccepted();
      await fetchSnapshot(sessionId);
      if (tavernRunChoices) follow(sessionId, tavernRunChoices);
      return updated;
    });
    return Boolean(res?.ok || accepted);
  }, [sessionId, act, fetchSnapshot, tavernRunChoices, follow]);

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

  const timeline = <MobileTurns rows={rows} sessionId={sessionId} root={session?.root} running={running} waiting={pending.length > 0 || Boolean(session?.pending_question)} files={filesEffective}
    pending={pending} pendingToolIds={pendingToolIds} copied={copiedSeq} onCopy={copyAssistant}
    answerOf={row => row.kind === "completion" ? (row.turnId ? turnAnswers.map.get(row.turnId) ?? "" : turnAnswers.lastAssistantText) : ""} />;

  const notices = <>
    {session && <TaskPlan todos={session.todos ?? []} intro={session.todo_intro} running={running} />}
    {pending.map(item => <MobileApprovalCard key={item.tool_call_id} item={item} busy={busy}
      onAnswer={(decision, scope) => void act(async () => {
        const result = await approvePending(sessionId!, item, undefined, decision, scope ? { scope } : {});
        if (!result.ok) return result;
        if (!result.resumed && effectiveChoicesForRun) follow(sessionId!, runChoices(effectiveChoicesForRun, yoloConfirmed));
        return result;
      })} />)}
    {sessionId && session?.pending_question && <PendingQuestion sessionId={sessionId} pendingQuestion={session.pending_question}
      enabled={Boolean(sessionId && session.pending_question)} disabled={busy} transport={questionTransport}
      onSubmitted={async (sid, continueRun, questionCurrent) => {
        if (!questionCurrent()) return;
        if (continueRun && effectiveChoicesForRun) follow(sid, runChoices(effectiveChoicesForRun, yoloConfirmed));
        await fetchSnapshot(sid);
      }} />}
    {sessionId && session && <QuestionResume enabled resumeBudgetEnabled pauseCode={session.pause_code}
      status={session.status} pendingQuestion={session.pending_question} disabled={busy || running} onResume={retryRun} />}
    {showFailureBanner && <section className="xn-m-card xn-m-card--danger" role="alert">
      <strong>{session?.status === "provider_error" ? tr("模型连接失败") : session?.status === "failed" ? tr("运行失败") : tr("运行已暂停")}</strong>
      <p>{session?.status === "provider_error" ? runFailureText(session) : session?.pause_reason ? localizeMobileError(pauseReasonText(session.pause_reason, session.pause_code)) : tr("这一轮运行没有完成，可以重试。")}</p>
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
        <strong>{session?.title || session?.task || tr("新任务")}</strong>
        <small>{[session?.root ? projectOf({ id: session.id, task: "", status: "", root: session.root }).name : "", stopping ? tr("正在停止…") : pending.length || session?.pending_question ? tr("等待你") : running ? tr("运行中") : "", modelLabel ?? "", sessionId && !live && !pollStopped ? tr("正在重连…") : ""].filter(Boolean).join(" · ")}</small>
      </div>
      <div className="xn-m-bar__actions">
        {yoloActive && <span className="xn-m-yolo-badge" role="status">{tr("完全访问")}</span>}
        <button type="button" className="xn-m-chip" onClick={onControls}>{tr("模型")}</button>
      </div>
    </header>
    <div className="xn-m-scroll" ref={scroller}>
      {!sessionId && <section className="xn-m-first"><strong>{tr("让电脑做什么？")}</strong><p>{tr("说说你想让电脑上的 Xueness 做什么。可以附上照片。")}</p>{catalog?.root && <small>{tf("在 {0} 里进行", [projectOf({ id: "", task: "", status: "", root: catalog.root }).name])}</small>}</section>}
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
