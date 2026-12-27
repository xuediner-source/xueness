/**
 * The conversation on the phone: one line runs down it, every request is a node on it, and the work between two
 * answers is folded into a spectrum. What a turn changed comes at its end, file by file, with its undo.
 */
import { ContinuationLine } from "../../sessions/ContinuationLine";
import React, { lazy, Suspense, useMemo, useState } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { t as tr, tf } from "../../../i18n";
import type { TimelineRow } from "../../../xuenessWorkbench";
import type { PendingApproval } from "../../sessions/approvalTypes";
import { spectrumLines, spectrumSummary } from "../../sessions/spectrumLines";
import { WorkSpectrum } from "../../sessions/WorkSpectrum";
import { summarizeTurnChanges } from "../../files/turnChangeSummary";
import { MobileChatRow } from "./MobileChatRows";
import "../../sessions/work-spectrum.css";

const TurnChanges = lazy(() => import("../../files/TurnChanges"));

type User = Extract<TimelineRow, { kind: "user" }>;
export type PhoneTurn = { key: string; ask: User | null; parts: PhonePart[]; work: TimelineRow[] };
export type PhonePart = { kind: "say"; row: TimelineRow } | { kind: "work"; key: string; rows: TimelineRow[] };

/** Rows as turns; neighbouring tool calls and the thinking before an answer become one piece of work. */
export function phoneTurns(rows: readonly TimelineRow[]): PhoneTurn[] {
  const turns: PhoneTurn[] = [];
  for (const row of rows) {
    if (row.kind === "user") { turns.push({ key: `u${row.seq}`, ask: row, parts: [], work: [] }); continue; }
    if (!turns.length) turns.push({ key: `s${row.seq}`, ask: null, parts: [], work: [] });
    const turn = turns.at(-1)!;
    const work = (step: TimelineRow): void => {
      const last = turn.parts.at(-1);
      turn.work.push(step);
      if (last?.kind === "work") last.rows.push(step); else turn.parts.push({ kind: "work", key: `w${step.seq}`, rows: [step] });
    };
    if (row.kind === "tool" || row.kind === "subagent") work(row);
    else if (row.kind !== "assistant" || !row.reasoning) turn.parts.push({ kind: "say", row });
    else {
      work({ ...row, text: "", displayText: "" });
      if ((row.displayText ?? row.text).trim()) turn.parts.push({ kind: "say", row: { ...row, reasoning: undefined } });
    }
  }
  return turns;
}

function Work({ rows, live, pending, pendingToolIds }: { rows: readonly TimelineRow[]; live: boolean; pending: readonly PendingApproval[]; pendingToolIds: ReadonlySet<string> }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const lines = spectrumLines(rows, { pendingToolIds }), total = spectrumSummary(lines), last = rows.at(-1)!;
  const words = [tf("{0} 步", [total.steps]), total.edit ? `${tr("修改")} ${total.edit}` : "", total.run ? `${tr("执行")} ${total.run}` : "", total.fail ? `${tr("失败")} ${total.fail}` : ""].filter(Boolean).join(" · ");
  return <div className="xn-m-work" data-open={open || undefined}>
    <button type="button" className="xn-m-work__head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <WorkSpectrum lines={lines} running={live} /><span>{total.steps ? words : tr("思考过程")}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {open ? rows.map(row => <MobileChatRow key={`${row.kind}-${row.seq}`} row={row} pending={pending} pendingToolIds={pendingToolIds} turnAnswer="" />)
      : live && last.kind !== "assistant" && <MobileChatRow row={last} pending={pending} pendingToolIds={pendingToolIds} turnAnswer="" />}
  </div>;
}

export function MobileTurns({ rows, sessionId, root, running, waiting, files, pending, pendingToolIds, answerOf, onCopy, copied }: {
  rows: readonly TimelineRow[]; sessionId: string | null; root?: string; running: boolean; waiting: boolean; files: boolean;
  pending: readonly PendingApproval[]; pendingToolIds: ReadonlySet<string>; answerOf(row: TimelineRow): string; onCopy(seq: number, text: string): void; copied: number | null;
}): React.JSX.Element {
  const turns = useMemo(() => phoneTurns(rows), [rows]);
  return <>{turns.map((turn, index) => {
    const latest = index === turns.length - 1, live = latest && running;
    const changes = !live && files ? summarizeTurnChanges(turn.work.flatMap(row => row.kind === "tool" ? [{ name: row.name, ok: row.status === "ok", input: row.input }] : [])) : [];
    return <section key={turn.key} className="xn-m-turn" data-state={live ? (waiting ? "wait" : "running") : "settled"}>
      {turn.ask?.continuation ? <ContinuationLine value={turn.ask.continuation} /> : turn.ask && <h2 className="xn-m-turn__ask">{turn.ask.displayText ?? turn.ask.text}{turn.ask.files?.length ? <span className="xn-m-turn__files">{turn.ask.files.map(file => file.name).join('、')}</span> : null}</h2>}
      {turn.parts.map((part, at) => {
        if (part.kind === "work") return <Work key={part.key} rows={part.rows} live={live && at === turn.parts.length - 1} pending={pending} pendingToolIds={pendingToolIds} />;
        const { row } = part, text = row.kind === "assistant" && !row.streaming ? (row.displayText ?? row.text).trim() : "";
        return <React.Fragment key={`${row.kind}-${row.seq}`}>
          <MobileChatRow row={row} pending={pending} pendingToolIds={pendingToolIds} turnAnswer={answerOf(row)} />
          {text && !turn.parts.slice(at + 1).some(next => next.kind === "say" && next.row.kind === "assistant") && <div className="xn-m-msg__foot">
            <button type="button" className="xn-m-copy-btn" onClick={() => onCopy(row.seq, text)}>
              {copied === row.seq ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}<span>{tr(copied === row.seq ? "已复制" : "复制")}</span>
            </button>
          </div>}
        </React.Fragment>;
      })}
      {live && !waiting && turn.parts.at(-1)?.kind !== "say" && <p className="xn-m-turn__live" role="status">{tr("正在运行…")}</p>}
      {changes.length > 0 && sessionId && <Suspense fallback={null}><TurnChanges sessionId={sessionId} messageId={turn.ask?.messageId} changes={changes} canUndo={latest} workspaceRoot={root} /></Suspense>}
    </section>;
  })}</>;
}
