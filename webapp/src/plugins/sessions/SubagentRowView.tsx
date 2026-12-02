import React from "react";
import { ChevronRight } from "lucide-react";
import { getLocale, t as tr } from "../../i18n";
import { conversationFindRowKey } from "./ConversationFind";
import { formatConversationWorkDuration } from "./conversationWorkDuration";
import { LiveElapsed } from "./SessionMotion";
import { subagentDetailAllowed, subagentSymbol, type SubagentRow, type SubagentRowStatus } from "./subagentRows";

const Transcript = React.lazy(() => import("../subagents/SubagentTranscript").then(module => ({ default: module.SubagentTranscript })));
// Step wording stays out of the startup graph until a row actually has a count.
const StepProgress = React.lazy(() => import("./subagentRowProgress").then(module => ({ default: module.SubagentStepProgress })));
const STATUS_LABELS: Record<SubagentRowStatus, string> = {
  running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消", paused: "已暂停 · 可继续", unknown: "状态未知",
};

/**
 * Where a collected result came from: one chip per child (symbol + task) after the
 * collect step; clicking scrolls to that child's card and opens it.
 */
export function SubagentSources({ rows }: { rows: readonly SubagentRow[] }): React.JSX.Element | null {
  if (!rows.length) return null;
  const jump = (taskId: string) => {
    const card = document.querySelector<HTMLDetailsElement>(`[data-testid="timeline-item-subagent-${CSS.escape(taskId)}"]`);
    if (!card) return;
    card.open = true;
    card.scrollIntoView({ block: "center", behavior: "smooth" });
    card.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  };
  return <div className="xn-zc-subagent-sources" data-testid="subagent-sources"><span>{tr("结果来源")}</span>
    {rows.map(row => <button type="button" key={row.taskId} className="xn-zc-subagent-source" onClick={() => jump(row.taskId)} title={tr("查看这个子代理")}>
      <span className="xn-zc-subagent__symbol" data-task-status={row.status} aria-hidden="true">{subagentSymbol(row.taskId)}</span>{row.label}</button>)}
  </div>;
}

/**
 * A delegated child reads as its own small card: a math/physics symbol in a
 * hairline circle (the brand orbit circles it while it works), the task as the
 * title, the agent type as a tag, and status · time · steps underneath. Opening
 * it shows the latest summary and the read-only child transcript.
 */
export function SubagentRowView({ row, sessionId, effectivePluginIds, findActive = false }: {
  row: SubagentRow;
  sessionId?: string;
  effectivePluginIds?: ReadonlySet<string>;
  findActive?: boolean;
}): React.JSX.Element | null {
  const [expanded, setExpanded] = React.useState(false);
  const [showTranscript, setShowTranscript] = React.useState(false);
  const allowed = subagentDetailAllowed(row, sessionId, effectivePluginIds);
  const open = expanded || findActive;
  React.useEffect(() => { if (!allowed || !open) setShowTranscript(false); }, [allowed, open]);
  if (!effectivePluginIds?.has("sessions")) return null;
  const duration = row.status !== "running" && row.startedAt !== undefined && row.endedAt !== undefined && row.endedAt - row.startedAt >= 1000
    ? formatConversationWorkDuration(row.endedAt - row.startedAt, getLocale() === "en" ? "en" : "zh") : null;
  return <details className="xn-zc-subagent" open={open} onToggle={event => setExpanded(event.currentTarget.open)}
    data-zcode-row-key={conversationFindRowKey(row)} data-zcode-row-kind="subagent" data-zcode-row-seq={row.seq}
    data-testid={`timeline-item-subagent-${row.taskId}`} data-task-status={row.status}
    data-task-steps={row.steps}>
    <summary>
      <span className="xn-zc-subagent__symbol" aria-hidden="true">{subagentSymbol(row.taskId)}</span>
      <span className="xn-zc-subagent__text">
        <span className="xn-zc-subagent__title">
          <span className="xn-zc-subagent__label">{row.label}</span>
          {row.agent && row.agent !== row.label && <span className="xn-zc-subagent__agent">{row.agent}</span>}
        </span>
        <span className="xn-zc-subagent__meta">
          <span className="xn-zc-subagent__status">{tr(STATUS_LABELS[row.status])}</span>
          {row.status === "running" ? <LiveElapsed since={row.startedAt} className="xn-zc-subagent__time" />
            : duration && <span className="xn-zc-subagent__time">{duration}</span>}
          {typeof row.steps === "number" ? <React.Suspense fallback={null}><StepProgress steps={row.steps} /></React.Suspense> : null}
        </span>
      </span>
      <ChevronRight size={14} className="xn-zc-chevron" aria-hidden="true" />
    </summary>
    {open && <div className="xn-zc-subagent__body">
      <p>{row.summary || tr("暂无进展摘要")}</p>
      {allowed && !showTranscript && <button type="button" className="xn-zc-text-button"
        data-testid={`subagent-row-detail-${row.taskId}`} onClick={() => { if (allowed) setShowTranscript(true); }}>{tr("查看子会话记录")}</button>}
      {allowed && showTranscript && <React.Suspense fallback={<p role="status">{tr("正在加载子会话记录…")}</p>}>
        <Transcript key={`${sessionId}:${row.taskId}:${row.childSessionId}`} parentSessionId={sessionId!}
          taskId={row.taskId} childSessionId={row.childSessionId!} onClose={() => setShowTranscript(false)} />
      </React.Suspense>}
    </div>}
  </details>;
}
