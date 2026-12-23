/**
 * Fetch, fast-forward pull and push for the panel. Each needs the user's
 * confirmation, only ever moves the checked-out branch, and never forces.
 * Git's own message is read to pick a reason and is not passed on: it can hold
 * the remote's address with a token in it.
 */
import { currentBranch, git, GitPanelError, remoteNames } from "./repo.ts";

const NETWORK_TIMEOUT_MS = 120_000;
type Reason = [code: string, pattern: RegExp, message: string];
const REASONS: readonly Reason[] = [
  ["behind", /\(fetch first\)|\(non-fast-forward\)|tip of your current branch is behind/iu, "the remote has commits you do not have"],
  ["protected", /protected branch|pre-receive hook declined|\(protected\)|GH006|GH013/iu, "the remote refused this branch"],
  ["auth", /authentication failed|could not read (?:username|password)|permission denied|invalid (?:username|credentials)|access denied|error: 40[13]|terminal prompts disabled|host key verification failed/iu, "signing in to the remote failed"],
  ["not_found", /repository (?:'[^']*' )?not found|does not appear to be a git repository|error: 404/iu, "the remote repository was not found"],
  ["network", /could not resolve host|unable to access|failed to connect|connection (?:refused|timed out|reset)|network is unreachable|operation timed out|early eof|remote end hung up/iu, "the remote could not be reached"],
  ["diverged", /not possible to fast-forward|diverging branches|cannot fast-forward/iu, "both sides have new commits"],
  ["dirty", /would be overwritten|local changes/iu, "local changes are in the way"],
];

export function remoteFailure(error: unknown): GitPanelError {
  const said = error as { stderr?: unknown; stdout?: unknown } | null, output = `${String(said?.stderr ?? "")}\n${String(said?.stdout ?? "")}`;
  if (error instanceof GitPanelError && error.code !== "failed") return error;
  const [code, , message] = REASONS.find(([, pattern]) => pattern.test(output)) ?? ["remote_failed", /./u, "Git could not finish the remote operation"];
  return new GitPanelError(409, code, message);
}

const remote = async (root: string, args: readonly string[]) => {
  try { return await git(root, args, { timeoutMs: NETWORK_TIMEOUT_MS }); } catch (error) { throw remoteFailure(error); }
};
async function config(root: string, key: string): Promise<string | null> {
  const run = await git(root, ["config", "--get", key], { allowed: [0, 1] });
  return run.stdout.trim() || null;
}

/** Where the branch is pushed to: its upstream, or a remote it can be published on. */
async function target(root: string, wanted?: unknown): Promise<{ branch: string; remote: string; ref: string; tracked: boolean }> {
  const branch = await currentBranch(root);
  if (!branch) throw new GitPanelError(409, "detached", "HEAD is detached; switch to a branch first");
  const names = await remoteNames(root);
  if (!names.length) throw new GitPanelError(409, "no_remote", "this repository has no remote");
  const [tracked, ref] = await Promise.all([config(root, `branch.${branch}.remote`), config(root, `branch.${branch}.merge`)]);
  if (tracked && ref && names.includes(tracked)) return { branch, remote: tracked, ref, tracked: true };
  const chosen = typeof wanted === "string" && wanted ? wanted : names.includes("origin") ? "origin" : names.length === 1 ? names[0]! : null;
  if (!chosen || !names.includes(chosen)) throw new GitPanelError(400, "choose_remote", "choose a remote", { remotes: names });
  return { branch, remote: chosen, ref: `refs/heads/${branch}`, tracked: false };
}

export async function gitFetch(root: string): Promise<{ ok: true }> {
  const names = await remoteNames(root);
  if (!names.length) throw new GitPanelError(409, "no_remote", "this repository has no remote");
  const branch = await currentBranch(root), own = branch ? await config(root, `branch.${branch}.remote`) : null;
  await remote(root, ["fetch", "--prune", "--no-recurse-submodules", "--", own && names.includes(own) ? own : names.includes("origin") ? "origin" : names[0]!]);
  return { ok: true };
}

/** Fetch, then fast-forward only: a merge or rebase is the user's decision, made in the terminal or by the agent. */
export async function gitPull(root: string): Promise<{ ok: true; moved: number }> {
  const at = await target(root);
  if (!at.tracked) throw new GitPanelError(409, "no_upstream", "this branch follows no remote branch");
  await remote(root, ["fetch", "--prune", "--no-recurse-submodules", "--", at.remote]);
  const count = Number((await remote(root, ["rev-list", "--count", "HEAD..@{upstream}"])).stdout.trim());
  if (count) await remote(root, ["merge", "--ff-only", "--no-stat", "@{upstream}"]);
  return { ok: true, moved: count };
}

export async function gitPush(root: string, wanted?: unknown): Promise<{ ok: true; remote: string; branch: string; upToDate: boolean; published: boolean }> {
  const at = await target(root, wanted);
  // The panel runs no hooks, and Git LFS uploads its files from one: such a push would leave broken pointers behind.
  if ((await git(root, ["ls-files", "-z", "--", ":(top,attr:filter=lfs)"], { maxBytes: 4096 })).stdout) throw new GitPanelError(409, "lfs", "this repository uses Git LFS; push from the terminal");
  const run = await remote(root, ["push", "--porcelain", "--no-recurse-submodules", ...at.tracked ? [] : ["--set-upstream"], "--", at.remote, `HEAD:${at.ref}`]);
  return { ok: true, remote: at.remote, branch: at.ref.replace(/^refs\/heads\//u, ""), upToDate: /^=\t/mu.test(run.stdout), published: !at.tracked };
}
