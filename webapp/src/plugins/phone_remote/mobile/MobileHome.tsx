/** The first two tabs: what the computer is doing now, and every task by project. */
import React, { useDeferredValue, useMemo, useState } from "react";
import { BookHeart, ChevronRight, Pin, Search } from "lucide-react";
import { t as tr, tf } from "../../../i18n";
import { formatMobileAgo, type MobileChoices, type PhoneAuthBlock } from "./mobileApi";
import { WaitingTask } from "./MobileInbox";
import { MobileOrbit } from "./MobileOrbit";
import { matchesFilter, phoneOverview, projectOf, statusLabel, taskState, tasksByProject, taskTitle, type PhoneTask, type TaskFilter } from "./mobileOverview";

/** One task in a list: a mark for its state, what it is about, and where it stands. */
export function TaskRow({ item, project = true, onOpen }: { item: PhoneTask; project?: boolean; onOpen(item: PhoneTask): void }): React.JSX.Element {
  const state = taskState(item), story = item.plugin === "tavern";
  return <li><button type="button" className="xn-m-task" data-state={state} data-unread={item.unread || undefined} onClick={() => onOpen(item)}>
    <span className="xn-m-task__mark" aria-hidden="true">{story ? <BookHeart size={15} /> : null}</span>
    <span className="xn-m-task__text">
      <strong>{item.pinned && <Pin size={12} aria-label={tr("已置顶")} />}{taskTitle(item)}</strong>
      {item.preview && state === "done" && <span className="xn-m-task__preview">{item.preview}</span>}
      <small>{[state === "done" ? "" : statusLabel(item), story ? tr("酒馆") : project ? projectOf(item).name : "", formatMobileAgo(item.updatedAt)].filter(Boolean).join(" · ")}</small>
    </span>
    {item.unread && <span className="xn-m-task__new">{tr("未读")}</span>}
  </button></li>;
}

const INLINE = 3;

export function MobileNow({ tasks, loaded, offline, modelName, choices, onOpen, onNew, onAll, onAnswered, onAuthBlock }: {
  tasks: readonly PhoneTask[]; loaded: boolean; offline: boolean; modelName: string | null; choices: MobileChoices | null;
  onOpen(item: PhoneTask): void; onNew(): void; onAll(filter: TaskFilter): void; onAnswered(): void; onAuthBlock(block: PhoneAuthBlock): void;
}): React.JSX.Element {
  const { waiting, running, recent } = useMemo(() => phoneOverview(tasks), [tasks]);
  const line = offline ? tr("连不上电脑") : !loaded ? tr("正在连接电脑…") : waiting.length ? tf("{0} 件事等你决定", [waiting.length])
    : running.length ? tf("{0} 个任务正在运行", [running.length]) : tr("电脑在等你的下一件事");
  return <main className="xn-m-page" aria-label={tr("现在")} data-testid="mobile-now">
    <MobileOrbit waiting={waiting.length} running={running.length} recent={recent.length} line={line} note={modelName ? tf("用 {0}", [modelName]) : tr("还没有选择模型")} />
    {waiting.length > 0 && <section className="xn-m-group" aria-label={tr("等你")}>
      <h2>{tr("等你")}</h2>
      {waiting.slice(0, INLINE).map(item => <WaitingTask key={item.id} item={item} choices={choices} onOpen={() => onOpen(item)} onAnswered={onAnswered} onAuthBlock={onAuthBlock} />)}
      {waiting.length > INLINE && <button type="button" className="xn-m-more" onClick={() => onAll("waiting")}>{tf("还有 {0} 个", [waiting.length - INLINE])}<ChevronRight size={16} aria-hidden="true" /></button>}
    </section>}
    {running.length > 0 && <section className="xn-m-group" aria-label={tr("运行中")}>
      <h2>{tr("运行中")}</h2><ul>{running.map(item => <TaskRow key={item.id} item={item} onOpen={onOpen} />)}</ul>
    </section>}
    {recent.length > 0 && <section className="xn-m-group" aria-label={tr("最近")}>
      <h2>{tr("最近")}<button type="button" onClick={() => onAll("all")}>{tr("全部任务")}</button></h2>
      <ul>{recent.map(item => <TaskRow key={item.id} item={item} onOpen={onOpen} />)}</ul>
    </section>}
    {loaded && !offline && tasks.length === 0 && <section className="xn-m-first">
      <strong>{tr("交代第一件事")}</strong><p>{tr("在手机上写一句，电脑上的 Xueness 会去做；需要你点头时，会出现在这一页。")}</p>
      <button type="button" className="xn-m-primary" onClick={onNew}>{tr("新任务")}</button>
    </section>}
  </main>;
}

const FILTERS: readonly { id: TaskFilter; label: string }[] = [{ id: "all", label: "全部" }, { id: "waiting", label: "等你" }, { id: "running", label: "运行中" }, { id: "unread", label: "未读" }];
const FOLD = 6;

export function MobileTasks({ tasks, loaded, filter, onFilter, onOpen }: {
  tasks: readonly PhoneTask[]; loaded: boolean; filter: TaskFilter; onFilter(filter: TaskFilter): void; onOpen(item: PhoneTask): void;
}): React.JSX.Element {
  const [query, setQuery] = useState(""), wanted = useDeferredValue(query), [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const groups = useMemo(() => tasksByProject(tasks, wanted, filter), [tasks, wanted, filter]), narrowed = wanted.trim() !== "" || filter !== "all";
  return <main className="xn-m-page" aria-label={tr("任务")} data-testid="mobile-work-list">
    <label className="xn-m-search"><Search size={17} aria-hidden="true" /><input type="search" enterKeyHint="search" value={query} placeholder={tr("搜索任务或项目")} aria-label={tr("搜索任务或项目")} onChange={event => setQuery(event.currentTarget.value)} /></label>
    <div className="xn-m-filters" role="group" aria-label={tr("筛选任务")}>{FILTERS.map(item => {
      const count = item.id === "all" ? 0 : tasks.filter(task => matchesFilter(task, item.id)).length;
      return <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => onFilter(item.id)}>{tr(item.label)}{count > 0 && <small>{count}</small>}</button>;
    })}</div>
    {groups.map(group => {
      const all = narrowed || unfolded.has(group.key) || group.tasks.length <= FOLD + 1, shown = all ? group.tasks : group.tasks.slice(0, FOLD);
      return <section key={group.key} className="xn-m-group" aria-label={group.name}>
        <h2>{group.name}<small>{group.tasks.length}</small></h2>
        <ul>{shown.map(item => <TaskRow key={item.id} item={item} project={false} onOpen={onOpen} />)}</ul>
        {!all && <button type="button" className="xn-m-more" onClick={() => setUnfolded(current => new Set(current).add(group.key))}>{tf("还有 {0} 个", [group.tasks.length - FOLD])}<ChevronRight size={16} aria-hidden="true" /></button>}
      </section>;
    })}
    {loaded && groups.length === 0 && <p className="xn-m-muted" role="status">{narrowed ? tr("没有符合条件的任务。") : tr("电脑上还没有任务。")}</p>}
  </main>;
}
