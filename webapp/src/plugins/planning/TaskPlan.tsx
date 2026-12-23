import React, { useState } from "react";
import { ChevronRight } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import "./task-plan.css";

export type PlanStep = { id: string; text: string; status: string };
export function planSteps(todos: readonly unknown[]): PlanStep[] {
  return todos.filter((item): item is PlanStep => Boolean(item && typeof item === "object" && "id" in item && "text" in item && "status" in item
    && typeof item.id === "string" && typeof item.text === "string" && typeof item.status === "string"));
}

const LABELS: Record<string, string> = { done: "已完成", in_progress: "正在做", pending: "还没开始" };
/** Done is settled and solid, the current step is an electron on its orbit, a step still open is dotted. */
function StepMark({ status }: { status: string }) {
  return <svg className="xn-task-plan__mark" viewBox="0 0 20 20" width="18" height="18" role="img" aria-label={tr(LABELS[status] ?? LABELS.pending!)}>
    {status === "done" ? <><circle cx="10" cy="10" r="9" className="is-disc" /><path d="M6 10.3 8.8 13 14 7.4" className="is-check" /></>
      : status === "in_progress" ? <><circle cx="10" cy="10" r="8" className="is-orbit" /><circle cx="10" cy="10" r="2.4" className="is-core" /><circle cx="10" cy="2" r="2.2" className="is-electron" /></>
      : <circle cx="10" cy="10" r="8" className="is-open" />}
  </svg>;
}

/** Beyond this many steps the finished ones fold into one line. */
const FOLD_FROM = 10;

/** The steps of the current task under the latest message (planning.todos). */
export function TaskPlan({ todos, intro, running }: { todos: readonly unknown[]; intro?: string | null; running?: boolean }): React.JSX.Element | null {
  const [open, setOpen] = useState(false), steps = planSteps(todos);
  if (!steps.length) return null;
  const done = steps.filter(step => step.status === "done"), fold = steps.length > FOLD_FROM && done.length > 2 && done.length < steps.length;
  const shown = fold && !open ? steps.filter(step => step.status !== "done") : steps;
  return <section className="xn-task-plan" aria-label={tr("任务清单")} data-running={running || undefined} data-testid="task-plan">
    <header><p>{intro || tr("任务清单")}</p><span aria-label={tf("{0} / {1} 步", [done.length, steps.length])}>{done.length}/{steps.length}</span></header>
    <ol>
      {fold && <li className="xn-task-plan__fold"><button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}><StepMark status="done" /><span>{tf("已完成 {0} 步", [done.length])}</span><ChevronRight size={14} aria-hidden="true" /></button></li>}
      {shown.map(step => <li key={step.id} data-status={step.status} aria-current={step.status === "in_progress" ? "step" : undefined}><StepMark status={step.status} /><span>{step.text}</span></li>)}
    </ol>
  </section>;
}
