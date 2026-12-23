/**
 * Session Git writes (Python `git/actions.action` + `dispatch` for the
 * `init|stage|unstage|commit|branch|stash` verbs). No shell, remote verbs or
 * force flags; every write needs `confirmed: true` and holds the session lease.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isDict, pyLen, pyStrip, PyValueError } from "@xueness/contracts";
import { isPyOSError, isPyValueError, pyExceptionName, realish, type SessionStore } from "@xueness/sessions";
import { GIT_NULL_PATH, GitError, gitCommand, isBlockedUncOrDevicePath, type Row } from "./actions.ts";
import { branchName, branchNames, git, GitPanelError } from "./repo.ts";
import { commitFailure } from "./worktrees.ts";

export const WRITE_VERBS = new Set(["init", "stage", "unstage", "commit", "branch", "stash"]);
export const GIT_WRITE_ROUTES = [...WRITE_VERBS].map((verb) => `POST /api/sessions/:id/git/${verb}`);
export const ownsGitWrite = (p: readonly string[]): boolean => p.length === 5 && p[0] === "api" && p[1] === "sessions" && /^[0-9a-f]{32}$/.test(p[2] ?? "") && p[3] === "git" && WRITE_VERBS.has(p[4] ?? "");

function paths(root: string, values: unknown): string[] {
  if (!Array.isArray(values) || !values.length || values.length > 100) throw new PyValueError("paths required");
  const base = realish(root);
  return values.map((name) => {
    if (typeof name !== "string" || !name || pyLen(name) > 1024 || name.includes("\0") || name.startsWith("-") || name.startsWith(":") || isBlockedUncOrDevicePath(name, [base])) {
      throw new PyValueError("invalid path");
    }
    const candidate = resolve(base, name);
    if (isBlockedUncOrDevicePath(candidate, [base])) throw new PyValueError("invalid path");
    const rel = relative(base, realish(candidate));
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new PyValueError("invalid path");
    return name;
  });
}

/** Why the branch could not be changed; Git's own words stay in the log of a terminal. */
function switchFailure(error: unknown): unknown {
  const stderr = String((error as { stderr?: unknown } | null)?.stderr ?? ""), message = "Git operation failed; review repository state";
  if (/already exists/iu.test(stderr)) return new GitPanelError(409, "branch_exists", message);
  if (/already (?:checked out|used by worktree)/iu.test(stderr)) return new GitPanelError(409, "branch_in_use", message);
  if (/would be overwritten|please commit your changes/iu.test(stderr)) return new GitPanelError(409, "dirty", message);
  if (/invalid reference|did not match|matched multiple/iu.test(stderr)) return new GitPanelError(409, "unknown_branch", message);
  return error instanceof GitPanelError && error.code === "failed" ? new GitError(409, message) : error;
}

const NO_HOOKS = ["-c", `core.hooksPath=${GIT_NULL_PATH}`];

export async function gitWrite(root: string, verb: string, data: Row): Promise<Row> {
  if (data.confirmed !== true) throw new PyValueError("review and confirm this Git operation");
  if (verb === "init") await gitCommand(root, [...NO_HOOKS, "init"]);
  else if (verb === "stage") await gitCommand(root, [...NO_HOOKS, "add", "--", ...paths(root, data.paths)]);
  else if (verb === "unstage") {
    // Before the first commit there is nothing to restore the index from.
    const hasHead = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowed: [0, 1] })).code === 0;
    await gitCommand(root, [...NO_HOOKS, ...hasHead ? ["restore", "--staged"] : ["rm", "--cached", "-r", "--quiet"], "--", ...paths(root, data.paths)]);
  }
  else if (verb === "commit") {
    const text = data.message ?? "";
    if (typeof text !== "string" || !pyStrip(text) || pyLen(text) > 5000) throw new PyValueError("commit message required");
    if ((await git(root, ["diff", "--cached", "--quiet"], { allowed: [0, 1] })).code === 0 && (await git(root, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], { allowed: [0, 1] })).code !== 0) throw new GitPanelError(409, "nothing_staged", "Git operation failed; review repository state");
    try { await git(root, ["commit", "--cleanup=strip", "-m", text]); } catch (error) { throw commitFailure(error); }
  } else if (verb === "branch") {
    const create = data.create === true, name = create ? branchName(data.name) : data.name;
    // An existing branch may carry any name Git allows; it only has to be one of them.
    if (create) await git(root, ["check-ref-format", "--branch", String(name)]).catch(() => { throw new GitPanelError(400, "invalid_branch", "invalid branch name"); });
    else if (typeof name !== "string" || !(await branchNames(root)).local.includes(name)) throw new GitPanelError(409, "unknown_branch", "branch is not available");
    // `-c` takes the next word as the name, so there is no room for `--`; the check above keeps options out.
    try { await git(root, ["switch", ...create ? ["-c"] : ["--no-guess", "--"], String(name)]); } catch (error) { throw switchFailure(error); }
  } else if (verb === "stash") await gitCommand(root, [...NO_HOOKS, "stash", "push", "-m", "Xueness local stash"]);
  else throw new PyValueError("unknown Git operation");
  return { ok: true };
}

export async function dispatchGitWrite(
  store: SessionStore,
  method: string,
  p: readonly string[],
  data: unknown,
  checkSession?: (session: Row, mutating: boolean) => Promise<[number, unknown] | null>,
): Promise<[number, unknown]> {
  if (method.toUpperCase() !== "POST") return [405, { error: "method not allowed" }];
  let lease: Awaited<ReturnType<SessionStore["lease"]>> | undefined;
  try {
    lease = await store.lease(p[2]!);
    const session = await store.load(p[2]!);
    const blocked = await checkSession?.(session, true);
    if (blocked) return blocked;
    const root = String(session.root);
    return [200, await gitWrite(root, p[4]!, isDict(data) ? data : {})];
  } catch (e) {
    if (e instanceof GitPanelError) return [e.status, { error: e.message, code: e.code }];
    if (e instanceof GitError) return [e.status, { error: e.message }];
    if (pyExceptionName(e) === "BlockingIOError") return [409, { error: "workspace session is in use", code: "session_busy" }];
    if (isPyOSError(e) || isPyValueError(e) || pyExceptionName(e) === "KeyError") return [400, { error: "invalid Git operation or missing session" }];
    throw e;
  } finally { await lease?.release(); }
}
