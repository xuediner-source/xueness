/** What the phone shows first: which tasks wait for the user, which run, and what happened last, by project. */
import { t as tr } from "../../../i18n";
import { normalizePendingInteraction } from "../../sessions/sessionsIndex";
import type { SessionSummary } from "../../sessions/workbenchTypes";

/** A task as the phone lists it; `preview` is the start of the last answer, when the desktop's index has one. */
export type PhoneTask = SessionSummary & { preview?: string };
export type TaskState = "waiting" | "running" | "failed" | "done" | "idle";

const STATUS: Record<string, string> = {
  running: "运行中", pending: "等待中", stopping: "正在停止", queued: "已排队", completed: "已完成",
  failed: "失败", stopped: "已停止", paused: "已暂停", interrupted: "已中断", incomplete: "未完成",
  waiting: "等待你", awaiting_user: "等待你", provider_error: "连接失败", needs_review: "需要复核",
  cancelled: "已取消", unknown: "未知",
};
const RUNNING = new Set(["running", "pending", "queued", "stopping"]);
const WAITING = new Set(["waiting", "awaiting_user"]);
const FAILED = new Set(["failed", "provider_error", "interrupted", "incomplete"]);

export function taskState(item: SessionSummary): TaskState {
  if (normalizePendingInteraction(item.pendingInteraction ?? item.sidecar?.pendingInteraction) || WAITING.has(item.status)) return "waiting";
  if (RUNNING.has(item.status)) return "running";
  if (FAILED.has(item.status)) return "failed";
  return item.status === "completed" ? "done" : "idle";
}
/** The kind of answer a waiting task needs. */
export function waitsFor(item: SessionSummary): "approval" | "answer" {
  const pending = (item.pendingInteraction ?? item.sidecar?.pendingInteraction) as { kind?: string } | undefined;
  return typeof pending === "object" && pending?.kind === "permission" ? "approval" : "answer";
}
export function statusLabel(item: SessionSummary): string {
  if (taskState(item) !== "waiting") return tr(STATUS[item.status] ?? item.status);
  const said = normalizePendingInteraction(item.pendingInteraction ?? item.sidecar?.pendingInteraction);
  return typeof said === "string" ? said : tr("等待你");
}
export const taskTitle = (item: SessionSummary): string => item.title || item.task || tr("未命名会话");

const changedAt = (item: SessionSummary): number => Date.parse(item.updatedAt ?? "") || 0;
export const newestFirst = (a: SessionSummary, b: SessionSummary): number => changedAt(b) - changedAt(a);

export type PhoneOverview = { waiting: PhoneTask[]; running: PhoneTask[]; recent: PhoneTask[] };
/** Sub-sessions report to the task that started them, so they are listed only while they need something or work. */
export function phoneOverview(items: readonly PhoneTask[], recent = 6): PhoneOverview {
  const sorted = [...items].sort(newestFirst), of = (state: TaskState) => sorted.filter(item => taskState(item) === state);
  return {
    waiting: of("waiting"), running: of("running"),
    recent: sorted.filter(item => !item.parentSessionId && !["waiting", "running"].includes(taskState(item))).slice(0, recent),
  };
}

const lastPart = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
export function projectOf(item: SessionSummary): { key: string; name: string } {
  const root = item.root ?? item.workspacePath ?? item.workspace ?? "";
  return { key: root.toLowerCase().replaceAll("\\", "/"), name: item.workspaceName || (root ? lastPart(root) : tr("没有项目")) };
}

export type TaskFilter = "all" | "waiting" | "running" | "unread";
export type ProjectTasks = { key: string; name: string; tasks: PhoneTask[] };
export function matchesFilter(item: SessionSummary, filter: TaskFilter): boolean {
  return filter === "all" || (filter === "unread" ? item.unread === true : taskState(item) === filter);
}
/** Tasks by project, the project used last first; pinned tasks lead their project. */
export function tasksByProject(items: readonly PhoneTask[], query = "", filter: TaskFilter = "all"): ProjectTasks[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), groups = new Map<string, ProjectTasks>();
  for (const item of [...items].sort(newestFirst)) {
    const project = projectOf(item);
    if (!matchesFilter(item, filter) || !words.every(word => `${taskTitle(item)}\n${item.task}\n${project.name}`.toLowerCase().includes(word))) continue;
    const group = groups.get(project.key) ?? { ...project, tasks: [] };
    group.tasks.push(item); groups.set(project.key, group);
  }
  for (const group of groups.values()) group.tasks.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return [...groups.values()];
}
