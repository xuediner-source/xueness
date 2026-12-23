/** HTTP for the Git panel: `/api/sessions/:id/git/<verb>`. The caller has checked the plugins; this checks method, session, confirmation and lease. */
import { isDict } from "@xueness/contracts";
import { isPyKeyError, isPyOSError, isPyValueError, pyExceptionName, type SessionStore } from "@xueness/sessions";
import { checkpoint, GitError, type Row } from "./actions.ts";
import { draftCommitMessage, type DraftText } from "./draft.ts";
import { gitCommitFiles, gitCompare, gitFileDiff, gitGraph, gitOverview } from "./overview.ts";
import { gitFetch, gitPull, gitPush } from "./remote.ts";
import { git, GitPanelError, workspaceFile } from "./repo.ts";
import { createWorktree, listWorktrees, mergeWorktree, removeWorktree, type WorktreePorts } from "./worktrees.ts";

export interface GitPanelOptions {
  store: SessionStore;
  checkSession(session: Row, mutating: boolean): Promise<[number, unknown] | null>;
  worktrees: WorktreePorts;
  draftText?: DraftText;
}
type Query = Record<string, unknown>;
type Reader = (root: string, query: Query, options: GitPanelOptions) => Promise<unknown>;
type Writer = { lease: boolean; confirm: boolean; run(root: string, body: Row, options: GitPanelOptions, session: Row): Promise<unknown> };

const last = (value: unknown): unknown => Array.isArray(value) ? value.at(-1) : value;
const text = (query: Query, key: string): string | undefined => { const value = last(query[key]); return typeof value === "string" && value ? value : undefined; };
const yes = (query: Query, key: string): boolean => ["1", "true"].includes(String(last(query[key]) ?? ""));

const READS: Readonly<Record<string, Reader>> = {
  overview: (root) => gitOverview(root),
  "file-diff": (root, query) => gitFileDiff(root, text(query, "path"), yes(query, "staged")),
  graph: (root, query) => gitGraph(root, { limit: Number(text(query, "limit") ?? 120) || 120, all: yes(query, "all") }),
  "commit-files": (root, query) => gitCommitFiles(root, text(query, "commit"), text(query, "path")),
  compare: (root, query) => gitCompare(root, text(query, "base"), text(query, "path")),
  worktrees: (root, _query, options) => listWorktrees(root, options.worktrees),
};
const WRITES: Readonly<Record<string, Writer>> = {
  fetch: { lease: false, confirm: false, run: (root) => gitFetch(root) },
  pull: { lease: true, confirm: true, run: (root) => gitPull(root) },
  push: { lease: false, confirm: true, run: (root, body) => gitPush(root, body.remote) },
  discard: { lease: true, confirm: true, run: (root, body) => discard(root, body.paths) },
  "draft-message": { lease: false, confirm: false, run: (root, _body, options, session) => draftCommitMessage(root, session, options.draftText) },
  "worktree-add": { lease: false, confirm: true, run: (root, body, options) => createWorktree(root, options.worktrees, body) },
  "worktree-remove": { lease: false, confirm: true, run: (root, body, options) => removeWorktree(root, options.worktrees, body) },
  "worktree-merge": { lease: true, confirm: true, run: (root, _body, options) => mergeWorktree(root, options.worktrees) },
};
export const GIT_PANEL_ROUTES = [...Object.keys(READS).map((verb) => `GET /api/sessions/:id/git/${verb}`), ...Object.keys(WRITES).map((verb) => `POST /api/sessions/:id/git/${verb}`)];
export const ownsGitPanel = (p: readonly string[]): boolean => p.length === 5 && p[0] === "api" && p[1] === "sessions" && /^[0-9a-f]{32}$/.test(p[2] ?? "") && p[3] === "git" && (Object.hasOwn(READS, p[4]!) || Object.hasOwn(WRITES, p[4]!));

/** Throw away changes to these files; a checkpoint taken first keeps them recoverable. */
async function discard(root: string, paths: unknown): Promise<{ ok: true; checkpoint: string }> {
  if (!Array.isArray(paths) || !paths.length || paths.length > 200) throw new GitPanelError(400, "invalid_path", "paths required");
  for (const path of paths) workspaceFile(path);
  const hasHead = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowed: [0, 1] })).code === 0;
  if (!hasHead) throw new GitPanelError(409, "no_commits", "there is no commit to go back to");
  const saved = await checkpoint(root, `Before discarding ${paths.length === 1 ? String(paths[0]).slice(0, 200) : `${paths.length} files`}`);
  const inHead = new Set((await git(root, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", "."])).stdout.split("\0"));
  const kept = paths.filter((path) => inHead.has(String(path))).map(workspaceFile), fresh = paths.filter((path) => !inHead.has(String(path))).map(workspaceFile);
  if (kept.length) await git(root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...kept]);
  if (fresh.length) { await git(root, ["rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...fresh]); await git(root, ["clean", "-f", "-d", "--quiet", "--", ...fresh]); }
  return { ok: true, checkpoint: String(saved.id) };
}

export function gitErrorReply(error: unknown): [number, unknown] | null {
  if (error instanceof GitPanelError) return [error.status, { error: error.message, code: error.code, ...error.detail }];
  if (error instanceof GitError) return [error.status, { error: error.message }];
  if (pyExceptionName(error) === "BlockingIOError") return [409, { error: "workspace session is in use", code: "session_busy" }];
  if (isPyOSError(error) || isPyValueError(error) || isPyKeyError(error)) return [400, { error: "invalid Git operation or missing session" }];
  return null;
}

export async function dispatchGitPanel(options: GitPanelOptions, method: string, p: readonly string[], query: Query, data: unknown): Promise<[number, unknown]> {
  const verb = p[4]!, writer = WRITES[verb], reader = READS[verb], body = isDict(data) ? data as Row : {};
  if (method === "GET" ? !reader : method !== "POST" || !writer) return [405, { error: "method not allowed" }];
  let lease: Awaited<ReturnType<SessionStore["lease"]>> | undefined;
  try {
    if (method === "POST" && writer!.confirm && body.confirmed !== true) return [400, { error: "review and confirm this Git operation" }];
    if (method === "POST" && writer!.lease) lease = await options.store.lease(p[2]!);
    const session = await options.store.load(p[2]!) as Row;
    const blocked = await options.checkSession(session, method === "POST" && verb !== "draft-message" && verb !== "fetch");
    if (blocked) return blocked;
    const root = String(session.root);
    return [200, method === "GET" ? await reader!(root, query, options) : await writer!.run(root, body, options, session)];
  } catch (error) {
    const reply = gitErrorReply(error);
    if (reply) return reply;
    throw error;
  } finally { await lease?.release(); }
}
