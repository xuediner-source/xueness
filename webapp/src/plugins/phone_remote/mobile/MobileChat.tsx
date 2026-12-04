/**
 * One conversation on the phone: the live transcript (the desktop's own snapshot stream), approvals and
 * questions the run waits on, and the composer. A new conversation starts in the desktop's default workspace.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr, tf } from "../../../i18n";
import type { ConversationSnapshot, TimelineRow } from "../../../xuenessWorkbench";
import { useConversationUpdates } from "../../sessions/LiveConversation";
import { cachedMarkdownElements } from "../../sessions/markdownRenderer";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { answerQuestion, approvePending, createSession, sendTurn, stopSession } from "../../sessions/sessionWriteApi";
import type { PendingApproval } from "../../sessions/approvalTypes";
import { preparePhotos, runChoices, type ComposerCatalog, type MobileChoices } from "./mobileApi";
import { MobileComposer } from "./MobileComposer";
import { MobileStage, type StagePresentation } from "./MobileStage";

type Props = { sessionId: string | null; catalog: ComposerCatalog | null; choices: MobileChoices | null; modelLabel: string | null;
  onBack(): void; onCreated(id: string): void; onControls(): void; onTavern(): void };
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
const TOOL_STATUS: Record<string, string> = { running: "…", completed: "✓", ok: "✓", failed: "✗", error: "✗", denied: "⊘", rejected: "⊘", pending: "…" };

function Row({ row }: { row: TimelineRow }): React.JSX.Element | null {
  if (row.kind === "user") return <div className="xn-m-msg xn-m-msg--user">{row.displayText ?? row.text}</div>;
  if (row.kind === "assistant") return <div className="xn-m-msg xn-m-msg--assistant">
    {row.reasoning && <details className="xn-m-reasoning"><summary>{tr("思考过程")}</summary><div>{row.reasoning}</div></details>}
    <div className="xn-markdown">{cachedMarkdownElements(row.displayText ?? row.text, !row.streaming, !!row.streaming)}</div>
  </div>;
  if (row.kind === "tool") return <div className="xn-m-tool" data-status={row.status}>
    <span>{TOOL_STATUS[row.status] ?? "·"}</span><strong>{row.name}</strong><span className="xn-m-tool__subject">{row.subject}</span>
    {row.error && <em>{row.error}</em>}
  </div>;
  if (row.kind === "subagent") return <div className="xn-m-tool"><span>⧉</span><strong>{row.agent || tr("子代理")}</strong><span className="xn-m-tool__subject">{row.label}</span></div>;
  if (row.kind === "completion") return <p className="xn-m-note">{row.summary}</p>;
  return null;
}

function ApprovalCard({ item, busy, onAnswer }: { item: PendingApproval; busy: boolean; onAnswer(decision: "approve" | "reject", scope?: "session"): void }): React.JSX.Element {
  return <section className="xn-m-card xn-m-card--approval" aria-label={tr("需要你批准")}>
    <strong>{tf("需要批准：{0}", [item.name])}</strong>
    <pre>{item.preview || item.subject}</pre>
    <div className="xn-m-card__actions">
      <button type="button" className="xn-m-primary" disabled={busy} onClick={() => onAnswer("approve")}>{tr("允许这一次")}</button>
      <button type="button" disabled={busy} onClick={() => onAnswer("approve", "session")}>{tr("本会话都允许")}</button>
      <button type="button" disabled={busy} onClick={() => onAnswer("reject")}>{tr("拒绝")}</button>
    </div>
  </section>;
}

export function MobileChat({ sessionId, catalog, choices, modelLabel, onBack, onCreated, onControls, onTavern }: Props): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const live = useConversationUpdates(sessionId, !!sessionId, value => setSnapshot(value as ConversationSnapshot));
  const rows = useMemo(() => snapshot ? projectSnapshotTimelineRows(snapshot, true) : [], [snapshot]);
  const session = snapshot?.session;
  const running = session?.status === "running" || session?.status === "pending";
  const streaming = running && session?.streaming?.text && !rows.some(row => row.kind === "assistant" && row.streaming) ? session.streaming.text : "";
  const pending = (session?.pending ?? []).filter(item => !item.granted);

  // Keep the newest message in view while the reader is near the bottom.
  useEffect(() => {
    const node = scroller.current;
    if (node && node.scrollHeight - node.scrollTop - node.clientHeight < 240) node.scrollTop = node.scrollHeight;
  }, [rows.length, streaming, pending.length]);

  const act = async (work: () => Promise<{ ok: boolean; error?: string } | void>) => {
    setBusy(true); setError("");
    try { const result = await work(); if (result && !result.ok) setError(result.error ?? tr("操作没有完成")); }
    catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  };
  const send = async (text: string, photos: File[]): Promise<boolean> => {
    if (!choices) { setError(tr("电脑上还没有可用的模型，请先在电脑上配置模型。")); return false; }
    const root = session?.root ?? catalog?.root ?? undefined;
    if (!root) { setError(tr("电脑上还没有选择工作区。")); return false; }
    let ok = false;
    await act(async () => {
      const controller = new AbortController();
      const prepared = await preparePhotos(text, photos, { root, ...(sessionId ? { sessionId } : {}) }, choices, controller.signal);
      const result = sessionId
        ? await sendTurn(sessionId, prepared.text, runChoices(choices), prepared.token)
        : await createSession(prepared.text, runChoices(choices), { root, ...(prepared.token ? { prepared_token: prepared.token } : {}) }, onCreated);
      ok = result.ok;
      return result;
    });
    return ok;
  };

  const timeline = <>
    {rows.map(row => <Row key={`${row.kind}-${row.seq}`} row={row} />)}
    {streaming && <div className="xn-m-msg xn-m-msg--assistant"><div className="xn-markdown">{cachedMarkdownElements(streaming, false, true)}</div></div>}
  </>;
  const notices = <>
    {pending.map(item => <ApprovalCard key={item.tool_call_id} item={item} busy={busy}
      onAnswer={(decision, scope) => void act(() => approvePending(sessionId!, item, undefined, decision, scope ? { scope } : {}))} />)}
    {session?.pending_question && <section className="xn-m-card" aria-label={tr("需要你回答")}>
      <strong>{tr("需要你回答")}</strong><p>{session.pending_question}</p>
      <textarea value={answer} rows={3} onChange={event => setAnswer(event.currentTarget.value)} />
      <button type="button" className="xn-m-primary" disabled={busy || !answer.trim()} onClick={() => void act(async () => { const result = await answerQuestion(sessionId!, answer.trim()); if (result.ok) setAnswer(""); return result; })}>{tr("回答")}</button>
    </section>}
  </>;
  const presentation = (session as { presentation?: StagePresentation | null } | undefined)?.presentation;
  if (sessionId && presentation?.plugin === "tavern") {
    return <MobileStage sessionId={sessionId} title={session?.title || session?.task || ""} presentation={presentation} timeline={timeline} notices={notices}
      running={running} stopping={false} disabled={busy} sendDisabled={!choices} modelLabel={modelLabel} error={error}
      send={text => send(text, [])} stop={() => void act(() => stopSession(sessionId, session?.active_turn_id ?? null))}
      openSession={id => onCreated(id)} openLibrary={onTavern} exit={onBack} fallback={<p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p>} />;
  }

  return <div className="xn-m-chat">
    <header className="xn-m-bar">
      <button type="button" className="xn-m-icon" onClick={onBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
      <div className="xn-m-bar__title"><strong>{session?.title || session?.task || tr("新对话")}</strong>
        <small>{[running ? tr("运行中") : "", modelLabel ?? "", sessionId && !live ? tr("正在重连…") : ""].filter(Boolean).join(" · ")}</small></div>
      <button type="button" className="xn-m-chip" onClick={onControls}>{tr("模型")}</button>
    </header>
    <div className="xn-m-scroll" ref={scroller}>
      {!sessionId && <p className="xn-m-muted">{tr("说说你想让电脑上的 Xueness 做什么。可以附上照片。")}</p>}
      {timeline}
      {notices}
    </div>
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    <MobileComposer running={running} busy={busy} onSend={send}
      onStop={() => void act(() => stopSession(sessionId!, session?.active_turn_id ?? null))} />
  </div>;
}
