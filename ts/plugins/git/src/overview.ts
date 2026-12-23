/** What the Git panel reads: branch and changes, one file's diff, the commit graph, and a comparison with another branch. */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { branchNames, currentBranch, git, GitPanelError, remoteNames, workspaceFile, workspacePrefix } from "./repo.ts";

export interface ChangedFile {
  path: string;
  /** The former name of a renamed or copied file. */
  from?: string;
  /** Porcelain letters: `index` is what the next commit holds, `worktree` what it does not. `.` means unchanged. */
  index: string;
  worktree: string;
  conflict: boolean;
  staged: LineCount | null;
  unstaged: LineCount | null;
}
export interface LineCount { added: number | null; deleted: number | null }
export interface GitOverview {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The upstream branch was deleted on the remote. */
  upstreamGone: boolean;
  remotes: string[];
  branches: { local: string[]; remote: string[] };
  files: ChangedFile[];
  truncated: boolean;
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null;
  linkedWorktree: boolean;
}

export const MAX_FILES = 1000;
export const MAX_FILE_DIFF_BYTES = 400_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** `--numstat -z`: `added TAB deleted TAB path NUL`, or an empty path followed by the old and the new one. */
export function parseNumstat(text: string, prefix = ""): Map<string, LineCount> {
  const fields = text.split("\0"), counts = new Map<string, LineCount>();
  for (let at = 0; at < fields.length; at += 1) {
    const row = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(fields[at]!);
    if (!row) continue;
    let path = row[3]!;
    if (!path) { path = fields[at + 2] ?? ""; at += 2; }
    const count = (value: string): number | null => value === "-" ? null : Number(value);
    if (path.startsWith(prefix)) counts.set(path.slice(prefix.length), { added: count(row[1]!), deleted: count(row[2]!) });
  }
  return counts;
}

/** `status --porcelain=v2 --branch -z`. */
export function parseStatus(text: string, prefix = ""): Pick<GitOverview, "branch" | "head" | "upstream" | "ahead" | "behind" | "upstreamGone" | "truncated"> & { files: ChangedFile[] } {
  const fields = text.split("\0"), files: ChangedFile[] = [];
  let branch: string | null = null, head: string | null = null, upstream: string | null = null, ahead = 0, behind = 0, counted = false, truncated = false;
  const add = (file: Omit<ChangedFile, "staged" | "unstaged">): void => {
    if (!file.path.startsWith(prefix)) return;
    if (files.length >= MAX_FILES) { truncated = true; return; }
    files.push({ ...file, path: file.path.slice(prefix.length), ...(file.from ? { from: file.from.startsWith(prefix) ? file.from.slice(prefix.length) : file.from } : {}), staged: null, unstaged: null });
  };
  for (let at = 0; at < fields.length; at += 1) {
    const row = fields[at]!;
    if (row.startsWith("# branch.head ")) { const name = row.slice(14); branch = name === "(detached)" ? null : name; }
    else if (row.startsWith("# branch.oid ")) { const oid = row.slice(13); head = oid === "(initial)" ? null : oid; }
    else if (row.startsWith("# branch.upstream ")) upstream = row.slice(18);
    else if (row.startsWith("# branch.ab ")) { const ab = /\+(\d+) -(\d+)/u.exec(row); counted = ab !== null; ahead = Number(ab?.[1] ?? 0); behind = Number(ab?.[2] ?? 0); }
    else if (row.startsWith("1 ")) { const part = row.split(" "); add({ path: part.slice(8).join(" "), index: part[1]![0]!, worktree: part[1]![1]!, conflict: false }); }
    else if (row.startsWith("2 ")) { const part = row.split(" "); add({ path: part.slice(9).join(" "), from: fields[at + 1] ?? "", index: part[1]![0]!, worktree: part[1]![1]!, conflict: false }); at += 1; }
    else if (row.startsWith("u ")) { const part = row.split(" "); add({ path: part.slice(10).join(" "), index: part[1]![0]!, worktree: part[1]![1]!, conflict: true }); }
    else if (row.startsWith("? ")) add({ path: row.slice(2), index: ".", worktree: "?", conflict: false });
  }
  return { branch, head, upstream, ahead, behind, upstreamGone: upstream !== null && head !== null && !counted, files, truncated };
}

export async function gitOverview(root: string): Promise<GitOverview> {
  const prefix = await workspacePrefix(root);
  const [status, staged, unstaged, remotes, branches, places] = await Promise.all([
    git(root, ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignore-submodules=dirty", "-z", "--", "."], { timeoutMs: 20_000 }),
    git(root, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "-M", "--", "."], { allowed: [0, 128], timeoutMs: 20_000 }),
    git(root, ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--", "."], { allowed: [0, 128], timeoutMs: 20_000 }),
    remoteNames(root), branchNames(root),
    git(root, ["rev-parse", "--git-dir", "--git-common-dir"]),
  ]);
  const parsed = parseStatus(status.stdout, prefix), inIndex = parseNumstat(staged.stdout, prefix), inTree = parseNumstat(unstaged.stdout, prefix);
  for (const file of parsed.files) { file.staged = inIndex.get(file.path) ?? null; file.unstaged = inTree.get(file.path) ?? null; }
  const [gitDir = "", commonDir = ""] = places.stdout.split(/\r?\n/u).map((line) => resolve(root, line.trim()));
  const has = (name: string): boolean => existsSync(resolve(gitDir, name));
  return {
    ...parsed, truncated: parsed.truncated || status.truncated, remotes, branches,
    operation: has("rebase-merge") || has("rebase-apply") ? "rebase" : has("MERGE_HEAD") ? "merge" : has("CHERRY_PICK_HEAD") ? "cherry-pick" : has("REVERT_HEAD") ? "revert" : null,
    linkedWorktree: gitDir !== commonDir,
  };
}

/** One file's patch: against the index, or with `staged` the index against the last commit. */
export async function gitFileDiff(root: string, path: unknown, staged: boolean): Promise<{ patch: string; truncated: boolean }> {
  const file = workspaceFile(path), base = ["--no-ext-diff", "--no-textconv", "--no-color", "-U3"];
  if (staged) { const run = await git(root, ["diff", "--cached", ...base, "-M", "--", file], { maxBytes: MAX_FILE_DIFF_BYTES }); return { patch: run.stdout, truncated: run.truncated }; }
  const tracked = await git(root, ["ls-files", "--error-unmatch", "--", file], { allowed: [0, 1] });
  // An untracked file has no index entry: compare it with nothing. Exit 1 only says that they differ.
  const run = tracked.code === 0
    ? await git(root, ["diff", ...base, "--", file], { maxBytes: MAX_FILE_DIFF_BYTES })
    : await git(root, ["diff", "--no-index", ...base, "--", "/dev/null", String(path)], { allowed: [0, 1], maxBytes: MAX_FILE_DIFF_BYTES });
  return { patch: run.stdout, truncated: run.truncated };
}

export interface GraphCommit { hash: string; short: string; parents: string[]; author: string; date: string; refs: string[]; subject: string }
const COMMIT_FORMAT = "--pretty=format:%H%x1f%P%x1f%h%x1f%an%x1f%aI%x1f%D%x1f%s%x1e";

export function parseCommits(text: string): GraphCommit[] {
  return text.split("\x1e").flatMap((record) => {
    const [hash = "", parents = "", short = "", author = "", date = "", refs = "", subject = ""] = record.replace(/^\s+/u, "").split("\x1f");
    return /^[0-9a-f]{40,64}$/u.test(hash) ? [{ hash, short, parents: parents.split(" ").filter(Boolean), author, date, refs: refs.split(", ").filter((ref) => ref && !ref.startsWith("refs/")), subject }] : [];
  });
}

/** Newest first, parents after children. `all` adds every other branch to the current one. */
export async function gitGraph(root: string, options: { limit?: number; all?: boolean } = {}): Promise<{ commits: GraphCommit[]; more: boolean }> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options.limit ?? 120)));
  const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowed: [0, 1] });
  if (head.code !== 0) return { commits: [], more: false };
  const run = await git(root, ["log", "--no-show-signature", "--topo-order", "--decorate=short", `--max-count=${limit + 1}`, COMMIT_FORMAT, "HEAD", ...options.all ? ["--branches", "--remotes"] : []], { timeoutMs: 20_000 });
  const commits = parseCommits(run.stdout);
  return { commits: commits.slice(0, limit), more: commits.length > limit };
}

/** One commit's files, or one of its files as a patch. */
export async function gitCommitFiles(root: string, hash: unknown, path?: unknown): Promise<{ files: ({ path: string } & LineCount)[]; patch?: string; truncated: boolean }> {
  if (typeof hash !== "string" || !/^[0-9a-f]{7,64}$/u.test(hash)) throw new GitPanelError(400, "invalid_commit", "invalid commit");
  const commit = (await git(root, ["rev-parse", "--verify", "--quiet", `${hash}^{commit}`], { allowed: [0, 1] })).stdout.trim();
  if (!commit) throw new GitPanelError(404, "unknown_commit", "commit not found");
  const parent = (await git(root, ["rev-parse", "--verify", "--quiet", `${commit}^1`], { allowed: [0, 1] })).stdout.trim() || EMPTY_TREE;
  return comparePair(root, parent, commit, path);
}

async function comparePair(root: string, from: string, to: string, path?: unknown): Promise<{ files: ({ path: string } & LineCount)[]; patch?: string; truncated: boolean }> {
  const prefix = await workspacePrefix(root), base = ["diff", "--no-ext-diff", "--no-textconv", "--no-color"];
  if (path !== undefined) {
    const run = await git(root, [...base, "-U3", from, to, "--", workspaceFile(path)], { maxBytes: MAX_FILE_DIFF_BYTES });
    return { files: [], patch: run.stdout, truncated: run.truncated };
  }
  const run = await git(root, [...base, "--no-renames", "--numstat", "-z", from, to, "--", "."], { timeoutMs: 20_000 });
  const files = [...parseNumstat(run.stdout, prefix)].map(([name, count]) => ({ path: name, ...count }));
  return { files: files.slice(0, MAX_FILES), truncated: run.truncated || files.length > MAX_FILES };
}

export interface GitComparison { base: string; mergeBase: string; branch: string | null; commits: GraphCommit[]; ahead: number; behind: number; files: ({ path: string } & LineCount)[]; patch?: string; truncated: boolean }

/** What this branch adds since it left `base`, as a pull request would show it. */
export async function gitCompare(root: string, base: unknown, path?: unknown): Promise<GitComparison> {
  const branches = await branchNames(root);
  if (typeof base !== "string" || ![...branches.local, ...branches.remote].includes(base)) throw new GitPanelError(400, "invalid_branch", "branch is not available");
  const ref = branches.local.includes(base) ? `refs/heads/${base}` : `refs/remotes/${base}`;
  const merge = await git(root, ["merge-base", ref, "HEAD"], { allowed: [0, 1] }), mergeBase = merge.stdout.trim();
  if (!mergeBase) throw new GitPanelError(409, "unrelated", "the branches share no history");
  const head = { base, mergeBase, branch: await currentBranch(root) };
  if (path !== undefined) return { ...head, commits: [], ahead: 0, behind: 0, ...await comparePair(root, mergeBase, "HEAD", path) };
  const [counts, log, files] = await Promise.all([
    git(root, ["rev-list", "--left-right", "--count", `${ref}...HEAD`]),
    git(root, ["log", "--no-show-signature", "--max-count=100", COMMIT_FORMAT, `${ref}..HEAD`]),
    comparePair(root, mergeBase, "HEAD"),
  ]);
  const [behind = 0, ahead = 0] = counts.stdout.trim().split(/\s+/u).map(Number);
  return { ...head, commits: parseCommits(log.stdout), ahead, behind, ...files };
}
