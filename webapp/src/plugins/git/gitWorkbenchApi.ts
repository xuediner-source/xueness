/** Requests of the Git panel. A refusal keeps the backend's reason code, so the panel can say what to do about it. */
import { get, post } from "../../xuenessBridge";

export type LineCount = { added: number | null; deleted: number | null };
export type ChangedFile = { path: string; from?: string; index: string; worktree: string; conflict: boolean; staged: LineCount | null; unstaged: LineCount | null };
export const isStaged = (file: ChangedFile): boolean => !file.conflict && file.index !== ".";
export const isUnstaged = (file: ChangedFile): boolean => file.conflict || file.worktree !== ".";
export type GitOverview = {
  branch: string | null; head: string | null; upstream: string | null; upstreamGone: boolean; ahead: number; behind: number;
  remotes: string[]; branches: { local: string[]; remote: string[] }; files: ChangedFile[]; truncated: boolean;
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null; linkedWorktree: boolean;
};
export type GraphCommit = { hash: string; short: string; parents: string[]; author: string; date: string; refs: string[]; subject: string };
export type FileCount = { path: string } & LineCount;
export type GitComparison = { base: string; mergeBase: string; branch: string | null; commits: GraphCommit[]; ahead: number; behind: number; files: FileCount[]; truncated: boolean };
export type Worktree = { path: string; branch: string | null; head: string | null; main: boolean; current: boolean; own: boolean; state: "ok" | "missing" | "leftover"; changes: number | null; merged: boolean | null };
export type Patch = { patch: string; truncated: boolean };
export type Checkpoint = { id: string; hash: string; message: string };

export class GitRequestError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(message: string, code: string, detail: Record<string, unknown>) { super(message); this.code = code; this.detail = detail; }
}
async function reply<T>(request: Promise<T>): Promise<T> {
  try { return await request; } catch (error) {
    const { code, payload } = error as { code?: unknown; payload?: unknown };
    throw typeof code === "string" && error instanceof Error ? new GitRequestError(error.message, code, payload && typeof payload === "object" ? payload as Record<string, unknown> : {}) : error;
  }
}

type Query = Record<string, string | number | boolean | undefined>;
const path = (id: string, verb: string, query: Query = {}): string => {
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => value === undefined || value === false ? [] : [[key, value === true ? "1" : String(value)]])).toString();
  return `/api/sessions/${encodeURIComponent(id)}/git/${verb}${search ? `?${search}` : ""}`;
};
const read = <T>(id: string, verb: string, query?: Query, signal?: AbortSignal): Promise<T> => reply(get<T>(path(id, verb, query), signal));
/** Every caller is a button the user pressed; the ones that lose or publish something ask again first. */
const write = <T = { ok: boolean }>(id: string, verb: string, body: object = {}): Promise<T> => reply(post<T>(path(id, verb), { ...body, confirmed: true }));

export const gitRequests = {
  overview: (id: string, signal?: AbortSignal) => read<GitOverview>(id, "overview", {}, signal),
  fileDiff: (id: string, file: string, staged: boolean, signal?: AbortSignal) => read<Patch>(id, "file-diff", { path: file, staged }, signal),
  graph: (id: string, limit: number, all: boolean, signal?: AbortSignal) => read<{ commits: GraphCommit[]; more: boolean }>(id, "graph", { limit, all }, signal),
  commitFiles: (id: string, commit: string, signal?: AbortSignal) => read<{ files: FileCount[]; truncated: boolean }>(id, "commit-files", { commit }, signal),
  commitPatch: (id: string, commit: string, file: string, signal?: AbortSignal) => read<Patch>(id, "commit-files", { commit, path: file }, signal),
  compare: (id: string, base: string, signal?: AbortSignal) => read<GitComparison>(id, "compare", { base }, signal),
  comparePatch: (id: string, base: string, file: string, signal?: AbortSignal) => read<Patch>(id, "compare", { base, path: file }, signal),
  worktrees: (id: string, signal?: AbortSignal) => read<{ available: boolean; worktrees: Worktree[] }>(id, "worktrees", {}, signal),
  checkpoints: (id: string, signal?: AbortSignal) => read<{ checkpoints: Checkpoint[] }>(id, "checkpoints", {}, signal),
  init: (id: string) => write(id, "init"),
  stage: (id: string, paths: string[]) => write(id, "stage", { paths }),
  unstage: (id: string, paths: string[]) => write(id, "unstage", { paths }),
  discard: (id: string, paths: string[]) => write<{ checkpoint: string }>(id, "discard", { paths }),
  commit: (id: string, message: string) => write(id, "commit", { message }),
  branch: (id: string, name: string, create: boolean) => write(id, "branch", { name, create }),
  stash: (id: string) => write(id, "stash"),
  fetch: (id: string) => write(id, "fetch"),
  pull: (id: string) => write<{ moved: number }>(id, "pull"),
  push: (id: string, remote?: string) => write<{ remote: string; branch: string; upToDate: boolean; published: boolean }>(id, "push", remote ? { remote } : {}),
  draft: (id: string) => write<{ message: string; staged: boolean }>(id, "draft-message"),
  addWorktree: (id: string, branch: string, base: string, withChanges: boolean) => write<{ path: string; branch: string; carried: boolean }>(id, "worktree-add", { branch, base, withChanges }),
  removeWorktree: (id: string, target: string, force: boolean, deleteBranch: boolean) => write<{ removed: string; branchDeleted: boolean }>(id, "worktree-remove", { path: target, force, deleteBranch }),
  mergeWorktree: (id: string) => write<{ merged: string; into: string; upToDate: boolean }>(id, "worktree-merge"),
  addCheckpoint: (id: string, message: string) => write<{ checkpoint: Checkpoint }>(id, "checkpoints", { message }),
  restoreCheckpoint: (id: string, checkpoint: string) => write(id, `checkpoints/${encodeURIComponent(checkpoint)}/restore`),
};

/** The backend takes at most a hundred paths at a time. */
export async function inBatches(paths: string[], run: (part: string[]) => Promise<unknown>): Promise<void> {
  for (let at = 0; at < paths.length; at += 100) await run(paths.slice(at, at + 100));
}
