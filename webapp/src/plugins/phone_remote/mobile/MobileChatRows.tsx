/**
 * Work-chat timeline row & approval card components for MobileChat.
 */
import React from "react";
import { t as tr, tf } from "../../../i18n";
import { LongText } from "../../sessions/LongText";
import type { TimelineRow } from "../../../xuenessWorkbench";
import type { PendingApproval } from "../../sessions/approvalTypes";
import { completionPresentation, isDuplicateCompletionAnswer, shouldHideCompletionCard } from "../../sessions/completionPresentation";
import { cachedMarkdownElements } from "../../sessions/markdownRenderer";
import { ContinuationLine } from "../../sessions/ContinuationLine";
import { formatSubject } from "../../sessions/diffPreview";
import { CommandText } from "../../sessions/CommandText";
import { commandSummary } from "../../sessions/commandLines";
import { guardedReason } from "../../sessions/guardedReasons";
import { toolKindLabel, toolTarget } from "../../sessions/toolLabels";

const TOOL_STATUS: Record<string, string> = {
  queued: "…", running: "…", pending: "…", completed: "✓", ok: "✓",
  failed: "✗", error: "✗", denied: "⊘", rejected: "⊘", cancelled: "⊘", stopped: "■",
};
const APPROVAL_LABELS: Record<string, string> = { exec: "执行命令", write: "写入文件", edit: "修改文件" };

export function MobileChatRow({
  row, pendingToolIds, pending = [], turnAnswer,
}: {
  row: TimelineRow; pendingToolIds: ReadonlySet<string>; pending?: readonly PendingApproval[]; turnAnswer: string;
}): React.JSX.Element | null {
  if (row.kind === "user" && row.continuation) return <ContinuationLine value={row.continuation} />;
  if (row.kind === "user") return <LongText className="xn-m-msg xn-m-msg--user" text={row.displayText ?? row.text} />;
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
    const waitingApproval = pendingToolIds.has(row.toolCallId), waiting = waitingApproval ? pending.find(item => item.tool_call_id === row.toolCallId) : undefined;
    // A call that waits has not reported its own target yet; the approval request already has it.
    const target = toolTarget(row).text || (waiting ? formatSubject(waiting.kind ?? waiting.name, waiting.subject ?? "") : "");
    const displayStatus = waitingApproval ? "pending" : row.status, { first, more } = commandSummary(target);
    return <div className="xn-m-tool" data-status={displayStatus}>
      <span>{TOOL_STATUS[displayStatus] ?? "·"}</span><strong>{toolKindLabel(row.name)}</strong><span className="xn-m-tool__subject">{first}{more > 0 && <small> {tf("+{0} 行", [more])}</small>}</span>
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
        ? <p className="xn-m-note">{view.title}</p> : null;
    }
    return view.summary ? <p className="xn-m-note">{view.summary}</p> : null;
  }
  return null;
}

export function MobileApprovalCard({
  item, busy, onAnswer,
}: {
  item: PendingApproval; busy: boolean; onAnswer(decision: "approve" | "reject", scope?: "session"): void;
}): React.JSX.Element {
  const canAllowSession = Boolean(item.waiting && !item.oneShot);
  const reason = guardedReason(item.guardedRule);
  const label = APPROVAL_LABELS[item.name] ? tr(APPROVAL_LABELS[item.name]) : toolKindLabel(item.name);
  return <section className="xn-m-card xn-m-card--approval" aria-label={tr("需要你批准")}>
    <strong>{tf("需要批准：{0}", [label])}</strong>
    {item.preview ? <pre>{item.preview}</pre> : <CommandText text={formatSubject(item.kind ?? item.name, item.subject)} />}
    {reason && <p className="xn-m-note">{tf("守护执行要你确认：{0}", [tr(reason)])}</p>}
    <div className="xn-m-card__actions">
      <button type="button" className="xn-m-primary" disabled={busy} onClick={() => onAnswer("approve")}>{tr("允许这一次")}</button>
      {canAllowSession && <button type="button" disabled={busy} onClick={() => onAnswer("approve", "session")}>{tr("本会话都允许")}</button>}
      <button type="button" disabled={busy} onClick={() => onAnswer("reject")}>{tr("拒绝")}</button>
    </div>
  </section>;
}
