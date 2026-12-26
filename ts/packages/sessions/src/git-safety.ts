/**
 * Reading a repository must not run programs that the repository itself names.
 *
 * A folder that arrives with its own `.git` can point `core.fsmonitor` or a
 * content filter at any command, and an ordinary `git status` runs it. Hooks of
 * the repository run just as quietly: `post-index-change` on a status,
 * `reference-transaction` on a checkpoint. The host reads the status of a project
 * as soon as it is opened and takes checkpoints on its own, so every Git call it
 * makes starts with these arguments. Filters set up in the user's own Git
 * configuration keep working, and so does a repository that uses Git LFS.
 * Callers also pass `--no-ext-diff --no-textconv` to diffs and
 * `--no-show-signature` to logs, which cannot be switched off from here.
 */
import { execFile, execFileSync } from "node:child_process";

export const GIT_NULL_PATH = process.platform === "win32" ? "nul" : "/dev/null";
const BASE: readonly string[] = Object.freeze(["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${GIT_NULL_PATH}`]);
/** Reads no attributes at all, and with them no filter; for names that `-c` cannot express. */
const NO_ATTRIBUTES = "--attr-source=4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const QUERY = [...BASE, "config", "--includes", "--show-scope", "-z", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"];
const LFS = /^git-lfs (?:clean|smudge|filter-process)(?: |$)/u;
const TTL_MS = 30_000, MAX_ROOTS = 64;
const cache = new Map<string, { at: number; args: Promise<readonly string[]> }>();

/** From `git config --show-scope -z --get-regexp`: `scope NUL key LF value NUL …`. */
export function filterOverrides(listing: string): readonly string[] {
  const fields = listing.split("\0"), names = new Set<string>();
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [key = "", ...value] = fields[at + 1]!.split("\n"), name = /^filter\.([\s\S]+)\.(?:clean|smudge|process)$/u.exec(key)?.[1];
    if (name !== undefined && ["local", "worktree"].includes(fields[at]!) && !(name === "lfs" && LFS.test(value.join("\n")))) names.add(name);
  }
  if (!names.size) return BASE;
  if ([...names].some((name) => /[=\n]/u.test(name)) || names.size > 50) return [NO_ATTRIBUTES, ...BASE];
  return [...BASE, ...[...names].flatMap((name) => ["-c", `filter.${name}.clean=`, "-c", `filter.${name}.smudge=`, "-c", `filter.${name}.process=`, "-c", `filter.${name}.required=false`])];
}

/** Arguments that go before the Git verb. Outside a repository, or without Git, only the constant part. */
export function gitSafeArgs(root: string): Promise<readonly string[]> {
  const now = Date.now(), known = cache.get(root);
  if (known && now - known.at < TTL_MS) return known.args;
  const args = new Promise<readonly string[]>((resolve) => {
    // Exit 1 means that no filter is configured; any other failure is the caller's own call to report.
    execFile("git", QUERY, { cwd: root, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout) => resolve(error ? BASE : filterOverrides(String(stdout ?? ""))));
  });
  cache.delete(root);
  while (cache.size >= MAX_ROOTS) cache.delete(cache.keys().next().value!);
  cache.set(root, { at: now, args });
  return args;
}

export function gitSafeArgsSync(root: string): readonly string[] {
  try { return filterOverrides(execFileSync("git", QUERY, { cwd: root, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true })); } catch { return BASE; }
}
