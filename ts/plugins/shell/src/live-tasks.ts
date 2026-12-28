/**
 * The background commands of every conversation in this process, for the person: which run, what they print, and a way to
 * stop one. The model has `exec_output` for its own; nothing here takes output away from it.
 *
 *   GET  /api/shell/tasks/<id>        the command with the end of its output
 *   POST /api/shell/tasks/<id>/stop   ends the command and everything it started
 */
import { open } from "node:fs/promises";
import { cleanTerminalText, decodeOutput, type BackgroundTaskInfo, type BackgroundTasks } from "@xueness/engine-tools";

/** Whose commands they are: the conversation, and the helper of it that started them. */
export interface ShellTaskOwner { sessionId: string; by?: string }
export interface ShellTaskRow { id: string; sessionId: string; by: string | null; title: string; status: string; exitCode: number | null; startedAt: number | null; endedAt: number | null }
const TITLE = 200, COMMAND = 8000, TAIL_BYTES = 24 * 1024, MOST = 60, ID = /^bg_[0-9a-f]{8}$/u;

const cut = (text: string, max: number): string => { const signs = Array.from(text); return signs.length > max ? `${signs.slice(0, max - 1).join("")}…` : text; };
function rowOf(info: BackgroundTaskInfo, owner: ShellTaskOwner): ShellTaskRow {
  // What a command started may go on after the command itself; that is still running for the person, and can be stopped.
  const running = info.state === "running" || info.outputOpen, from = Date.parse(info.startedAt), startedAt = Number.isFinite(from) ? from : null;
  return { id: info.id, sessionId: owner.sessionId, by: owner.by ?? null, title: cut(info.command.replace(/\s+/gu, " ").trim(), TITLE), exitCode: info.exitCode, startedAt, endedAt: running || startedAt === null ? null : startedAt + info.durationMs,
    status: running ? "running" : info.state === "exited" ? info.exitCode === 0 ? "completed" : "failed" : info.state === "killed" ? "cancelled" : info.state };
}
/** The end of a log file, from the beginning of a line. */
async function tailOf(path: string): Promise<{ text: string; cut: boolean }> {
  let file; try { file = await open(path, "r"); } catch { return { text: "", cut: false }; }
  try {
    const { size } = await file.stat(), from = Math.max(0, size - TAIL_BYTES), buffer = Buffer.alloc(size - from), { bytesRead } = await file.read(buffer, 0, buffer.length, from), bytes = buffer.subarray(0, bytesRead);
    return { text: cleanTerminalText(decodeOutput(from ? bytes.subarray(bytes.indexOf(10) + 1) : bytes)), cut: from > 0 };
  } finally { await file.close(); }
}

export class LiveShellTasks {
  readonly #open = new Map<BackgroundTasks, ShellTaskOwner>();
  /** Where the shell plugin of one run reports its tasks, for as long as it has them. */
  of(owner: ShellTaskOwner): { add(tasks: BackgroundTasks): () => void } { return { add: (tasks) => { this.#open.set(tasks, owner); return () => { this.#open.delete(tasks); }; } }; }
  /** Running ones first, then the newest. */
  rows(): ShellTaskRow[] {
    return [...this.#open].flatMap(([tasks, owner]) => tasks.list().map((info) => rowOf(info, owner)))
      .sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || Number(b.startedAt) - Number(a.startedAt)).slice(0, MOST);
  }
  /** Something of this conversation still runs, so what it lives in must stay. */
  runs(sessionId: string): boolean { return [...this.#open].some(([tasks, owner]) => owner.sessionId === sessionId && tasks.list().some((info) => info.state === "running" || info.outputOpen)); }
  #find(id: string): { tasks: BackgroundTasks; owner: ShellTaskOwner; info: BackgroundTaskInfo } | null {
    for (const [tasks, owner] of this.#open) { const info = tasks.get(id); if (info) return { tasks, owner, info }; }
    return null;
  }
  async read(id: string): Promise<Record<string, unknown> | null> {
    const found = this.#find(id);
    if (!found) return null;
    const { info, owner } = found, [stdout, stderr] = await Promise.all([tailOf(info.stdout.path), tailOf(info.stderr.path)]);
    return { ...rowOf(info, owner), command: cut(info.command, COMMAND), cwd: info.cwd, stdout, stderr };
  }
  async stop(id: string): Promise<ShellTaskRow | null> { const found = this.#find(id); return found && rowOf(await found.tasks.stop(id), found.owner); }
}

export const SHELL_TASK_ROUTES = ["GET /api/shell/tasks/*", "POST /api/shell/tasks/*/stop"];
export function createShellTasksApi(options: { tasks: LiveShellTasks; enabled(id: string): boolean }) {
  const owns = (method: string, parts: readonly string[]): boolean => parts[0] === "api" && parts[1] === "shell" && parts[2] === "tasks" && (method === "GET" ? parts.length === 4 : method === "POST" && parts.length === 5 && parts[4] === "stop");
  return {
    owns, routes: SHELL_TASK_ROUTES,
    async dispatch(method: string, parts: readonly string[]): Promise<[number, unknown] | null> {
      if (!owns(method, parts)) return null;
      if (!options.enabled("shell")) return [403, { error: "plugin disabled: shell" }];
      const id = parts[3]!, found = ID.test(id) ? await (method === "GET" ? options.tasks.read(id) : options.tasks.stop(id)) : null;
      return found ? [200, { task: found }] : [404, { error: "background task not found" }];
    },
  };
}
