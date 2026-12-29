/** Host environment snapshot for the Environment and git-status sections (taken once per session, like ZCode). */
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { release, type } from "node:os";
import { gitSafeArgs, gitSafeArgsSync } from "@xueness/sessions";
import type { EnvInfo } from "./env-sections.ts";

const MAX_STATUS_LINES = 40;
const GIT_TIMEOUT_MS = 3000;
/** Read before the user has approved anything: neither may run a program named by the repository. */
const STATUS = ["status", "--short", "--ignore-submodules=dirty"], RECENT = ["log", "--no-show-signature", "--oneline", "-n", "5"];
const GIT_MAX_BUFFER = 512 * 1024;
const ROOT_CACHE_TTL_MS = 15_000;
const MAX_ROOT_CACHE = 64;
const MAX_SESSION_CACHE = 256;

const git = (root: string, args: string[]): string | null => {
  try { return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trimEnd(); } catch { return null; }
};

const gitAsync = (root: string, args: string[]): Promise<string | null> => new Promise((resolve) => {
  try {
    execFile("git", args, { cwd: root, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true }, (err, stdout) => {
      resolve(err ? null : String(stdout ?? "").trimEnd());
    });
  } catch {
    resolve(null);
  }
});

function assembleGitInfo(
  info: EnvInfo,
  branch: string | null,
  main: string | undefined,
  user: string | null,
  status: string | null,
  commits: string | null,
): EnvInfo {
  const lines = status === null ? undefined : status.split("\n").filter(Boolean);
  return {
    ...info, isGitRepository: true,
    ...(branch ? { gitBranch: branch } : {}), ...(main ? { gitMainBranch: main } : {}), ...(user ? { gitUser: user } : {}),
    gitStatus: lines === undefined ? "unknown" : lines.length ? "dirty" : "clean",
    gitStatusLines: lines && lines.length > MAX_STATUS_LINES ? [...lines.slice(0, MAX_STATUS_LINES), `... (${lines.length - MAX_STATUS_LINES} more)`] : lines ?? [],
    recentCommits: commits ? commits.split("\n").filter(Boolean) : [],
  };
}

/** What `exec` starts (engine-tools `defaultShell`). On a Mac the person logs in with zsh and commands still run in Bash. */
const commandShell = (platform: NodeJS.Platform): string => platform === "win32" ? "powershell" : existsSync("/bin/bash") ? "bash" : "sh";

export function collectEnvInfo(root: string, platform: NodeJS.Platform = process.platform): EnvInfo {
  const shell = commandShell(platform);
  const info: EnvInfo = { cwd: root, platform, shell, osVersion: `${type()} ${release()}` };
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) !== "true") return { ...info, isGitRepository: false, gitStatus: "not_repo" };
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const remoteHead = git(root, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  const main = remoteHead?.startsWith("origin/") ? remoteHead.slice(7) : ["main", "master"].find((name) => git(root, ["rev-parse", "--verify", "--quiet", "refs/heads/" + name]) !== null);
  const user = git(root, ["config", "user.name"]);
  const status = git(root, [...gitSafeArgsSync(root), ...STATUS]);
  const commits = git(root, RECENT);
  return assembleGitInfo(info, branch, main, user, status, commits);
}

const rootCache = new Map<string, { info: EnvInfo; expiresAt: number }>();
const rootInFlight = new Map<string, Promise<EnvInfo>>();

export async function collectEnvInfoAsync(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<EnvInfo> {
  const shell = commandShell(platform);
  const rootKey = `${platform}\0${shell}\0${root}`;
  const now = Date.now();
  const cached = rootCache.get(rootKey);
  if (cached && cached.expiresAt > now) return cached.info;
  const inflight = rootInFlight.get(rootKey);
  if (inflight) return inflight;
  const task = (async (): Promise<EnvInfo> => {
    const info: EnvInfo = { cwd: root, platform, shell, osVersion: `${type()} ${release()}` };
    if (await gitAsync(root, ["rev-parse", "--is-inside-work-tree"]) !== "true") {
      return { ...info, isGitRepository: false, gitStatus: "not_repo" };
    }
    const [branch, remoteHead, user, status, commits] = await Promise.all([
      gitAsync(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
      gitAsync(root, ["rev-parse", "--abbrev-ref", "origin/HEAD"]),
      gitAsync(root, ["config", "user.name"]),
      gitSafeArgs(root).then((safe) => gitAsync(root, [...safe, ...STATUS])),
      gitAsync(root, RECENT),
    ]);
    let main = remoteHead?.startsWith("origin/") ? remoteHead.slice(7) : undefined;
    if (!main) {
      const [hasMain, hasMaster] = await Promise.all([
        gitAsync(root, ["rev-parse", "--verify", "--quiet", "refs/heads/main"]),
        gitAsync(root, ["rev-parse", "--verify", "--quiet", "refs/heads/master"]),
      ]);
      main = hasMain !== null ? "main" : hasMaster !== null ? "master" : undefined;
    }
    return assembleGitInfo(info, branch, main, user, status, commits);
  })();
  rootInFlight.set(rootKey, task);
  try {
    const result = await task;
    rootCache.set(rootKey, { info: result, expiresAt: Date.now() + ROOT_CACHE_TTL_MS });
    if (rootCache.size > MAX_ROOT_CACHE) rootCache.delete(rootCache.keys().next().value!);
    return result;
  } finally {
    rootInFlight.delete(rootKey);
  }
}

const cache = new Map<string, EnvInfo>();
const sessionInFlight = new Map<string, Promise<EnvInfo>>();

/** The git snapshot is "at the start of the conversation": computed once per session id and root. */
export function sessionEnvInfo(sessionId: string, root: string, collect: (root: string) => EnvInfo = collectEnvInfo): EnvInfo {
  const key = sessionId + "\0" + root;
  let info = cache.get(key);
  if (!info) {
    info = collect(root); cache.set(key, info);
    if (cache.size > MAX_SESSION_CACHE) cache.delete(cache.keys().next().value!);
  }
  return info;
}

export async function sessionEnvInfoAsync(
  sessionId: string,
  root: string,
  collect: (root: string) => EnvInfo | Promise<EnvInfo> = collectEnvInfoAsync,
): Promise<EnvInfo> {
  const key = sessionId + "\0" + root;
  const cached = cache.get(key);
  if (cached) return cached;
  const inflight = sessionInFlight.get(key);
  if (inflight) return inflight;
  const task = Promise.resolve(collect(root));
  sessionInFlight.set(key, task);
  try {
    const info = await task;
    cache.set(key, info);
    if (cache.size > MAX_SESSION_CACHE) cache.delete(cache.keys().next().value!);
    return info;
  } finally {
    sessionInFlight.delete(key);
  }
}
