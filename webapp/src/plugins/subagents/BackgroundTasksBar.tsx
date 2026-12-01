import React from "react";
import { ChevronRight } from "lucide-react";
import { tf } from "../../i18n";
import { subagentSymbol } from "../sessions/subagentRows";
import "./background-tasks.css";

/**
 * A one-line bar above the composer while delegated children run in the
 * background: their symbols, how many, and a way to open the subagent list.
 * Only shown while at least one child is running.
 */
export function BackgroundTasksBar({ tasks, onOpen }: {
  tasks: ReadonlyArray<{ taskId: string; label: string }>;
  onOpen?: () => void;
}): React.JSX.Element | null {
  if (!tasks.length) return null;
  const label = tf("后台子代理运行中 · {0}", [tasks.length]);
  const content = <>
    <span className="xn-background-tasks__symbols" aria-hidden="true">
      {tasks.slice(0, 4).map(task => <span key={task.taskId} className="xn-zc-subagent__symbol" data-task-status="running" title={task.label}>{subagentSymbol(task.taskId)}</span>)}
    </span>
    <span className="xn-background-tasks__label">{label}</span>
    <span className="xn-background-tasks__names">{tasks.map(task => task.label).join(" · ")}</span>
    {onOpen && <ChevronRight size={14} aria-hidden="true" />}
  </>;
  return onOpen
    ? <button type="button" className="xn-background-tasks" data-testid="background-tasks-bar" onClick={onOpen} aria-label={label}>{content}</button>
    : <div className="xn-background-tasks" data-testid="background-tasks-bar" role="status">{content}</div>;
}

export default BackgroundTasksBar;
