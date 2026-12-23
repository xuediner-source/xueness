import React, { useMemo, useState } from "react";
import { X } from "lucide-react";
import { t as tr } from "../../i18n";
import type { SessionSummary } from "../../xuenessWorkbench";
import { normalizePendingInteraction } from "./sessionsIndex";
import { sessionSidebarFields } from "./taskListModel";
import "./list-undo.css";

export type TaskFilterId = "waiting" | "unread" | "running";
const FILTERS: readonly { id: TaskFilterId; label: string; match: (session: SessionSummary) => boolean }[] = [
  { id: "waiting", label: "等你处理", match: (session) => Boolean(normalizePendingInteraction(sessionSidebarFields(session).pendingInteraction)) || session.status === "awaiting_user" },
  { id: "unread", label: "未读", match: (session) => sessionSidebarFields(session).unread === true },
  { id: "running", label: "运行中", match: (session) => session.status === "running" },
];

export const filterTasks = (sessions: readonly SessionSummary[], id: TaskFilterId): SessionSummary[] => sessions.filter(FILTERS.find((filter) => filter.id === id)!.match);

/**
 * Which tasks are shown. The choice is not saved: a list that quietly hides
 * tasks after a restart would look like lost work. The open task stays in
 * view, or reading an unread one would make it vanish under the pointer.
 */
export function useTaskFilter(sessions: SessionSummary[], activeId: string | null) {
  const [chosen, setChosen] = useState<TaskFilterId | null>(null);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((filter) => [filter.id, sessions.filter(filter.match).length])) as Record<TaskFilterId, number>, [sessions]);
  const shown = useMemo(() => {
    if (!chosen) return sessions;
    const match = FILTERS.find((filter) => filter.id === chosen)!.match;
    return sessions.filter((session) => match(session) || session.id === activeId && counts[chosen] > 0);
  }, [sessions, chosen, activeId, counts]);
  return { chosen, setChosen, counts, shown };
}

/** One button per kind there is something of; nothing at all while there is nothing to single out. */
export function TaskFilterBar({ filter }: { filter: ReturnType<typeof useTaskFilter> }): React.JSX.Element | null {
  const { chosen, setChosen, counts } = filter;
  const offered = FILTERS.filter(({ id }) => counts[id] > 0 || id === chosen);
  if (!offered.length) return null;
  return <>
    <div className="xn-task-filter" role="group" aria-label={tr("筛选任务")} data-testid="task-filter">
      {offered.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={chosen === id} onClick={() => setChosen(chosen === id ? null : id)}>
          {tr(label)}<b>{counts[id]}</b>{chosen === id && <X size={11} aria-hidden="true" />}
        </button>
      ))}
    </div>
    {chosen && !counts[chosen] && <p className="xn-task-filter__none" role="status">{tr("没有符合的任务了。")}</p>}
  </>;
}
