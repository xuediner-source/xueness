/**
 * One bounded Git runner for the panel's newer reads and writes: argv only,
 * output caps, a deadline, and none of the programs a repository's own
 * configuration can name (hooks, fsmonitor, filters, external diff, `ext::` remotes).
 */
import { spawn } from "node:child_process";
import { pyLen } from "@xueness/contracts";
import { gitSafeArgs } from "@xueness/sessions";
import { GIT_NULL_PATH, GitError, killGitTree } from "./actions.ts";

export interface GitRun { code: number; stdout: string; stderr: string; truncated: boolean }
export interface GitRunOptions { timeoutMs?: number; allowed?: readonly number[]; maxBytes?: number; env?: NodeJS.ProcessEnv }

const SAFE_CONFIG: readonly string[] = ["--no-optional-locks", "-c", `core.hooksPath=${GIT_NULL_PATH}`, "-c", "protocol.ext.allow=never", "-c", "core.quotePath=false"];
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** A failure the panel can explain: `code` picks the sentence it shows. */
export class GitPanelError extends GitError {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(status: number, code: string, message: string, detail: Record<string, unknown> = {}) { super(status, message); this.code = code; this.detail = detail; }
}

export async function git(root: string, args: readonly string[], options: GitRunOptions = {}): Promise<GitRun> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES, safe = await gitSafeArgs(root);
  const result = await new Promise<GitRun>((resolve, reject) => {
    const child = spawn("git", [...safe, ...SAFE_CONFIG, ...args], { cwd: root, env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [], err: Buffer[] = [];
    let bytes = 0, errBytes = 0, truncated = false, done = false;
    const finish = (error: Error | null, code = 0): void => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (error) { reject(error); return; }
      const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
      resolve({ code, stdout: text.decode(Buffer.concat(out), { stream: truncated }), stderr: Buffer.concat(err).toString("utf8"), truncated });
    };
    const timer = setTimeout(() => { killGitTree(child); finish(new GitPanelError(504, "timeout", "Git did not finish in time")); }, options.timeoutMs ?? 15_000);
    child.on("error", (error: NodeJS.ErrnoException) => finish(error.code === "ENOENT" ? new GitPanelError(501, "git_missing", "git 不可用：运行环境未安装 git") : new GitPanelError(400, "failed", "git 命令失败")));
    child.stdout.on("data", (part: Buffer) => {
      if (truncated) return;
      if (bytes + part.length <= maxBytes) { out.push(part); bytes += part.length; return; }
      out.push(part.subarray(0, maxBytes - bytes));
      truncated = true;
      killGitTree(child); finish(null, 0);
    });
    child.stderr.on("data", (part: Buffer) => { if (errBytes < 16_384) { err.push(part); errBytes += part.length; } });
    child.once("close", (code) => finish(null, code ?? -1));
  });
  if ((options.allowed ?? [0]).includes(result.code)) return result;
  if (/not a git repository/iu.test(result.stderr)) throw new GitPanelError(404, "not_repository", "该工作区不是 git 仓库");
  if (/dubious ownership/iu.test(result.stderr)) throw new GitPanelError(409, "unsafe_owner", "Git refuses this folder: it belongs to another user");
  throw Object.assign(new GitPanelError(409, "failed", "git 命令失败"), { stderr: result.stderr, stdout: result.stdout.slice(0, 16_384) });
}

/** `""` at the top of the repository, else `sub/folder/`: Git names paths from the top, the panel from the workspace. */
export async function workspacePrefix(root: string): Promise<string> {
  return (await git(root, ["rev-parse", "--show-prefix"])).stdout.replace(/\r?\n$/u, "");
}

/** The checked-out branch, or null on a detached HEAD. */
export async function currentBranch(root: string): Promise<string | null> {
  const head = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowed: [0, 1] });
  return head.code === 0 ? head.stdout.trim() || null : null;
}

export async function remoteNames(root: string): Promise<string[]> {
  return (await git(root, ["remote"])).stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).slice(0, 50);
}

/** Local and remote-tracking branches, most recently used first. */
export async function branchNames(root: string): Promise<{ local: string[]; remote: string[] }> {
  const rows = (await git(root, ["for-each-ref", "--sort=-committerdate", "--count=400", "--format=%(refname)", "refs/heads/", "refs/remotes/"])).stdout.split(/\r?\n/u).filter(Boolean);
  return {
    local: rows.filter((row) => row.startsWith("refs/heads/")).map((row) => row.slice("refs/heads/".length)),
    remote: rows.filter((row) => row.startsWith("refs/remotes/") && !row.endsWith("/HEAD")).map((row) => row.slice("refs/remotes/".length)),
  };
}

export function branchName(value: unknown): string {
  if (typeof value !== "string" || !value || pyLen(value) > 200 || !/^[\p{L}\p{N}][\p{L}\p{N}_./+-]*$/u.test(value) || value.includes("..") || value.includes("//") || /(?:\.lock|\.|\/)$/u.test(value) || /(?:^|\/)\./u.test(value)) {
    throw new GitPanelError(400, "invalid_branch", "invalid branch name");
  }
  return value;
}

/** A workspace-relative path as the panel sends it back; Git gets it after `--`, literally. */
export function workspaceFile(value: unknown): string {
  if (typeof value !== "string" || !value || pyLen(value) > 4096 || value.includes("\0") || /^(?:[\\/]|[A-Za-z]:)/u.test(value) || value.split(/[\\/]/u).includes("..")) throw new GitPanelError(400, "invalid_path", "invalid path");
  return `:(literal)${value}`;
}
