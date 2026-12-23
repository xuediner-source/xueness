/**
 * Parallel work: a branch checked out in a folder of its own, so a second task
 * can change files without touching the first one's. The folders live in the
 * host's own web-runs directory, which is already an authorized workspace root;
 * worktrees made elsewhere are listed but never changed here.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkpoint, deleteCheckpointRef } from "./actions.ts";
import { branchName, branchNames, currentBranch, git, GitPanelError, workspacePrefix } from "./repo.ts";

export interface WorktreePorts {
  /** `<web-runs>/worktrees`; absent, the host offers no worktrees. */
  directory?: string;
  /** True while a task runs in this folder. */
  busy?(root: string): boolean;
  permitted(root: string): boolean;
  remember?(root: string): void | Promise<void>;
}
export interface Worktree {
  path: string; branch: string | null; head: string | null;
  main: boolean; current: boolean;
  /** Made by Xueness, so it can be removed here. */
  own: boolean;
  /** The folder is gone, or Git no longer knows it. */
  state: "ok" | "missing" | "leftover";
  changes: number | null;
  /** Every commit is already in the main worktree's branch. */
  merged: boolean | null;
}

const real = (path: string): string => { try { return realpathSync.native(path); } catch { return resolve(path); } };
const same = (a: string, b: string): boolean => process.platform === "win32" ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b);
const inside = (path: string, root: string): boolean => { const rel = relative(real(root), real(path)); return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };
const slug = (branch: string): string => branch.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/gu, "").slice(0, 60) || "work";

interface Entry { path: string; head: string | null; branch: string | null; prunable: boolean }
export function parseWorktrees(text: string): Entry[] {
  return text.split("\0\0").flatMap((block) => {
    const rows = block.split("\0").filter(Boolean), value = (key: string): string | null => rows.find((row) => row.startsWith(`${key} `))?.slice(key.length + 1) ?? null;
    const path = value("worktree");
    return path ? [{ path: resolve(path), head: value("HEAD"), branch: value("branch")?.replace(/^refs\/heads\//u, "") ?? null, prunable: rows.some((row) => row.startsWith("prunable")) }] : [];
  });
}
const entries = async (root: string): Promise<Entry[]> => parseWorktrees((await git(root, ["worktree", "list", "--porcelain", "-z"])).stdout);

/** This repository's folder under the managed directory, the same one from every worktree. */
function managed(ports: WorktreePorts, main: string): string | null {
  return ports.directory ? join(ports.directory, `${slug(basename(main))}-${createHash("sha256").update(real(main).toLowerCase()).digest("hex").slice(0, 8)}`) : null;
}

export async function listWorktrees(root: string, ports: WorktreePorts): Promise<{ available: boolean; worktrees: Worktree[] }> {
  const known = await entries(root), main = known[0];
  if (!main) return { available: false, worktrees: [] };
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).stdout.trim(), folder = managed(ports, main.path);
  const rows: Worktree[] = known.map((entry, index) => ({ path: entry.path, branch: entry.branch, head: entry.head, main: index === 0, current: same(entry.path, top),
    own: index > 0 && !!folder && inside(entry.path, folder), state: existsSync(entry.path) && !entry.prunable ? "ok" : "missing", changes: null, merged: null }));
  if (folder && existsSync(folder)) for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (lstatSync(path).isDirectory() && !rows.some((row) => same(row.path, path))) rows.push({ path, branch: null, head: null, main: false, current: false, own: true, state: "leftover", changes: null, merged: null });
  }
  for (let at = 0; at < rows.length; at += 4) await Promise.all(rows.slice(at, at + 4).map(async (row) => {
    if (row.state !== "ok" || !ports.permitted(row.path)) return;
    try {
      row.changes = (await git(row.path, ["status", "--porcelain", "-z", "--untracked-files=normal"], { maxBytes: 200_000 })).stdout.split("\0").filter(Boolean).length;
      if (!row.main && row.head && main.head) row.merged = (await git(root, ["merge-base", "--is-ancestor", row.head, main.head], { allowed: [0, 1] })).code === 0;
    } catch { /* one unreadable worktree does not hide the others */ }
  }));
  return { available: folder !== null, worktrees: rows };
}

export async function createWorktree(root: string, ports: WorktreePorts, input: { branch?: unknown; base?: unknown; withChanges?: unknown }): Promise<{ path: string; branch: string; carried: boolean }> {
  const branch = branchName(input.branch), known = await entries(root), folder = known[0] ? managed(ports, known[0].path) : null;
  if (!folder) throw new GitPanelError(409, "unavailable", "worktrees are unavailable on this host");
  await git(root, ["check-ref-format", "--branch", branch]).catch(() => { throw new GitPanelError(400, "invalid_branch", "invalid branch name"); });
  const names = await branchNames(root), exists = names.local.includes(branch), prefix = await workspacePrefix(root);
  if (known.some((entry) => entry.branch === branch)) throw new GitPanelError(409, "branch_in_use", "the branch is already checked out in another worktree");
  const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowed: [0, 1] })).stdout.trim();
  if (!head) throw new GitPanelError(409, "no_commits", "make a first commit before opening a worktree");
  let start = head;
  if (!exists && input.base !== undefined && input.base !== null && input.base !== "") {
    if (typeof input.base !== "string" || ![...names.local, ...names.remote].includes(input.base)) throw new GitPanelError(400, "invalid_branch", "branch is not available");
    start = (await git(root, ["rev-parse", "--verify", `${names.local.includes(input.base) ? "refs/heads" : "refs/remotes"}/${input.base}^{commit}`])).stdout.trim();
  }
  mkdirSync(folder, { recursive: true });
  let path = join(folder, slug(branch));
  for (let copy = 2; existsSync(path); copy += 1) path = join(folder, `${slug(branch)}-${copy}`);
  const carry = input.withChanges === true && (exists ? false : start === head) && (await git(root, ["status", "--porcelain", "-z", "--", "."], { maxBytes: 4096 })).stdout !== "";
  const snapshot = carry ? await checkpoint(root, "Changes carried to a worktree") : null;
  try {
    await git(root, ["-c", "core.longpaths=true", "worktree", "add", ...exists ? ["--", path, branch] : ["--no-track", "-b", branch, "--", path, start]], { timeoutMs: 120_000 });
    const workspace = prefix ? join(path, prefix) : path;
    if (snapshot) await git(workspace, ["-c", "core.longpaths=true", "restore", `--source=${snapshot.hash as string}`, "--worktree", "--", "."], { timeoutMs: 60_000 });
    if (!existsSync(workspace)) mkdirSync(workspace, { recursive: true });
    await ports.remember?.(workspace);
    return { path: workspace, branch, carried: snapshot !== null };
  } finally { if (snapshot) await deleteCheckpointRef(root, String(snapshot.id)); }
}

export async function removeWorktree(root: string, ports: WorktreePorts, input: { path?: unknown; force?: unknown; deleteBranch?: unknown }): Promise<{ removed: string; branchDeleted: boolean }> {
  const { worktrees } = await listWorktrees(root, ports), row = typeof input.path === "string" ? worktrees.find((item) => item.path === input.path) : undefined;
  if (!row || !row.own) throw new GitPanelError(404, "unknown_worktree", "this worktree cannot be removed here");
  if (row.current || ports.busy?.(row.path)) throw new GitPanelError(409, "worktree_in_use", "a task is using this worktree");
  if (input.force !== true && (row.state === "leftover" || (row.changes ?? 1) > 0 && row.state === "ok")) throw new GitPanelError(409, "worktree_dirty", "the worktree has uncommitted changes", { changes: row.changes });
  if (row.state === "ok") await git(root, ["-c", "core.longpaths=true", "worktree", "remove", "--force", "--", row.path], { timeoutMs: 60_000 }).catch((error) => { if (existsSync(join(row.path, ".git"))) throw error; });
  // A half-removed folder (a file was open) is finished here; `own` already proved that it lies in the managed directory.
  if (existsSync(row.path) && !lstatSync(row.path).isSymbolicLink()) {
    try { rmSync(row.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { throw new GitPanelError(409, "worktree_locked", "a program still has files open in this worktree"); }
  }
  await git(root, ["worktree", "prune"]);
  // `-d` refuses to lose commits, so an unmerged branch simply stays.
  const branchDeleted = input.deleteBranch === true && !!row.branch && (await git(root, ["branch", "-d", "--", row.branch], { allowed: [0, 1] })).code === 0;
  return { removed: row.path, branchDeleted };
}

/** Merge this worktree's branch into whatever the main worktree has checked out; a conflict is undone and reported. */
export async function mergeWorktree(root: string, ports: WorktreePorts): Promise<{ merged: string; into: string; upToDate: boolean }> {
  const known = await entries(root), main = known[0], branch = await currentBranch(root);
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).stdout.trim();
  if (!main || same(main.path, top)) throw new GitPanelError(409, "not_linked", "this workspace is the main worktree");
  if (!branch) throw new GitPanelError(409, "detached", "HEAD is detached; switch to a branch first");
  if (!ports.permitted(main.path)) throw new GitPanelError(403, "not_permitted", "the main worktree is outside the authorized folders");
  if (ports.busy?.(main.path)) throw new GitPanelError(409, "main_busy", "a task is running in the main worktree");
  const dirty = async (path: string, untracked: "normal" | "no"): Promise<boolean> => (await git(path, ["status", "--porcelain", "-z", `--untracked-files=${untracked}`], { maxBytes: 4096 })).stdout !== "";
  if (await dirty(root, "normal")) throw new GitPanelError(409, "uncommitted", "commit the changes in this worktree first");
  if (await dirty(main.path, "no")) throw new GitPanelError(409, "main_dirty", "the main worktree has uncommitted changes");
  const into = await currentBranch(main.path);
  if (!into) throw new GitPanelError(409, "main_detached", "the main worktree is not on a branch");
  if ((await git(root, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, `refs/heads/${into}`], { allowed: [0, 1] })).code === 0) return { merged: branch, into, upToDate: true };
  try { await git(main.path, ["merge", "--no-ff", "--no-stat", "-m", `Merge branch '${branch}' into ${into}`, `refs/heads/${branch}`], { timeoutMs: 60_000 }); }
  catch (error) {
    const files = (await git(main.path, ["diff", "--name-only", "--diff-filter=U", "-z"]).catch(() => ({ stdout: "" }))).stdout.split("\0").filter(Boolean).slice(0, 50);
    await git(main.path, ["merge", "--abort"], { allowed: [0, 128] }).catch(() => undefined);
    if (files.length) throw new GitPanelError(409, "conflict", "the branches change the same lines", { files, into });
    throw commitFailure(error);
  }
  return { merged: branch, into, upToDate: false };
}

/** Why Git refused to write a commit. */
export function commitFailure(error: unknown): unknown {
  const stderr = String((error as { stderr?: unknown } | null)?.stderr ?? "");
  if (/please tell me who you are|empty ident|unable to auto-detect email/iu.test(stderr)) return new GitPanelError(409, "identity", "Git does not know your name and email");
  if (/unmerged|conflict/iu.test(stderr)) return new GitPanelError(409, "unresolved", "resolve the conflicts first");
  return error;
}
