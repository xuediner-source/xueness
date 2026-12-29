/** Local Git snapshots use a temporary index; restoration is scoped to the workspace. */
import { spawn } from "node:child_process";
import { closeSync, lstatSync, mkdtempSync, openSync, realpathSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { gitSafeArgs, GIT_NULL_PATH } from "@xueness/sessions";
import { pyDecodeUtf8, pyEncodeUtf8, pyLen, pyStrip, PyValueError, uuid4Hex } from "@xueness/contracts";
export type Row = Record<string, any>;
export { GIT_NULL_PATH };
export class GitError extends PyValueError { override name = "GitApiError"; readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

function uncSharePrefix(path: string): string | null {
  if (process.platform !== "win32") return null;
  const normalized = path.replaceAll("/", "\\");
  const match = /^\\\\([^\\?\.][^\\]*)\\([^\\]+)/u.exec(normalized);
  return match ? `\\\\${match[1]!.toLowerCase()}\\${match[2]!.toLowerCase()}` : null;
}

/** Reject Win32 device prefixes (`\\?\`, `\\.\`) and UNC shares outside permitted roots before hitting the FS. */
export function isBlockedUncOrDevicePath(path: unknown, permittedRoots: readonly string[] = []): boolean {
  if (process.platform !== "win32" || typeof path !== "string") return false;
  const normalized = path.replaceAll("/", "\\");
  if (/^\\\\[?.]\\/u.test(normalized) || normalized === "\\\\?" || normalized === "\\\\.") return true;
  if (!normalized.startsWith("\\\\")) return false;
  const share = uncSharePrefix(normalized);
  if (!share) return true;
  return !permittedRoots.some((root) => uncSharePrefix(root) === share);
}

export function killGitTree(child: ReturnType<typeof spawn>): void {
  if (process.platform === "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => {});
    } catch { /* fallback to direct kill */ }
  }
  try { child.kill("SIGKILL"); } catch { /* ignore already exited */ }
}

export async function gitCommand(root: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: string, raw = false): Promise<string> {
  const bytes = input === undefined ? undefined : pyEncodeUtf8(input), safe = await gitSafeArgs(root);
  const output = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", [...safe, ...args], { cwd: root, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = []; let length = 0, done = false;
    const finish = (error?: Error, bytes?: Buffer) => { if (done) return; done = true; clearTimeout(timer); error ? reject(error) : resolve(bytes!); };
    const timer = setTimeout(() => { killGitTree(child); finish(new GitError(400, "Git operation failed")); }, 15_000);
    child.on("error", () => finish(new GitError(400, "Git operation failed")));
    child.stdout.on("data", (b: Buffer) => { length += b.length; if (length > 16 * 1024 * 1024) { killGitTree(child); finish(new GitError(400, "Git operation failed")); } else chunks.push(b); });
    child.stderr.resume(); child.stdin.on("error", () => {});
    child.once("close", (code) => finish(code !== 0 ? new GitError(409, "Git operation failed; review repository state") : undefined, Buffer.concat(chunks)));
    child.stdin.end(bytes);
  });
  let text: string; try { text = pyDecodeUtf8(output); } catch { throw new GitError(400, "Git output is not valid UTF-8"); }
  return raw ? text : pyStrip(text);
}
export async function repository(root: unknown): Promise<boolean> { if (typeof root !== "string" || !root) return false; try { await gitCommand(root, ["rev-parse", "--is-inside-work-tree"]); return true; } catch { return false; } }
export async function listCheckpoints(root: string): Promise<Row[]> {
  const raw = await gitCommand(root, ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(contents:subject)", "refs/xueness/checkpoints/"]);
  return raw.split(/\r?\n/).map((line) => { const i = line.indexOf("\t"), j = line.indexOf("\t", i + 1); return i < 0 || j < 0 ? null : { id: line.slice(0, i).split("/").at(-1), hash: line.slice(i + 1, j), message: line.slice(j + 1) }; }).filter((r) => r !== null).slice(-100) as Row[];
}
export async function checkpoint(root: string, message = "Workspace checkpoint"): Promise<Row> {
  if (typeof message !== "string" || !pyStrip(message) || pyLen(message) > 500) throw new PyValueError("message required (max 500)");
  const head = await gitCommand(root, ["rev-parse", "HEAD"]), temporary = mkdtempSync(join(tmpdir(), "xueness-index-")), path = join(temporary, "index");
  const fd = openSync(path, "wx", 0o600); closeSync(fd); unlinkSync(path);
  const env = { GIT_INDEX_FILE: path, GIT_AUTHOR_NAME: "Xueness", GIT_AUTHOR_EMAIL: "local@xueness", GIT_COMMITTER_NAME: "Xueness", GIT_COMMITTER_EMAIL: "local@xueness" };
  try {
    await gitCommand(root, ["read-tree", head], env); await gitCommand(root, ["add", "--all", "--", "."], env);
    const tree = await gitCommand(root, ["write-tree"], env), hash = await gitCommand(root, ["commit-tree", tree, "-p", head], env, pyStrip(message) + "\n"), id = uuid4Hex();
    await gitCommand(root, ["update-ref", "refs/xueness/checkpoints/" + id, hash]); return { id, hash, message: pyStrip(message) };
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
export async function deleteCheckpointRef(root: string, id: string): Promise<void> {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return;
  try { await gitCommand(root, ["update-ref", "-d", "refs/xueness/checkpoints/" + id]); } catch { /* ignore already deleted or missing ref */ }
}
const paths = async (root: string, args: string[]) => new Set((await gitCommand(root, args, {}, undefined, true)).split("\0").filter(Boolean));
const trimSlash = (value: string): string => value.replace(/\/+$/u, "");
function hasPathOverlap(ignored: Set<string>, affected: Set<string>): boolean {
  if (!ignored.size || !affected.size) return false;
  const affectedExact = new Set<string>(), affectedAncestors = new Set<string>();
  for (const raw of affected) {
    const clean = trimSlash(raw);
    if (!clean) continue;
    affectedExact.add(clean);
    for (let idx = clean.indexOf("/"); idx !== -1; idx = clean.indexOf("/", idx + 1)) {
      affectedAncestors.add(clean.slice(0, idx));
    }
  }
  for (const raw of ignored) {
    const clean = trimSlash(raw);
    if (!clean) continue;
    if (affectedExact.has(clean) || affectedAncestors.has(clean)) return true;
    for (let idx = clean.indexOf("/"); idx !== -1; idx = clean.indexOf("/", idx + 1)) {
      if (affectedExact.has(clean.slice(0, idx))) return true;
    }
  }
  return false;
}
async function refuseIgnoredOverlap(root: string, head: string, target: string): Promise<void> {
  const affected = await paths(root, ["ls-tree", "-r", "--name-only", "-z", head, "--", "."]);
  for (const args of [["ls-tree", "-r", "--name-only", "-z", target, "--", "."], ["ls-files", "--cached", "-z", "--", "."]]) for (const p of await paths(root, args)) affected.add(p);
  const ignored = await paths(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z", "--", "."]);
  for (const p of await paths(root, ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z", "--", "."])) ignored.add(p);
  if (hasPathOverlap(ignored, affected)) throw new GitError(409, "Ignored files overlap the checkpoint; move them before restoring");
}
/** Files of the recovery checkpoint that the older one does not know. Links are removed as links, and nothing behind a linked folder is touched. */
async function removeLater(root: string, target: string, recovery: string): Promise<string[]> {
  const later = await paths(root, ["diff", "--name-only", "--diff-filter=A", "--no-renames", "--relative", "-z", target, recovery, "--", "."]), home = realpathSync(root), removed: string[] = [];
  for (const name of later) {
    const path = join(root, name);
    try {
      const info = lstatSync(path), parent = relative(home, realpathSync(dirname(path)));
      if (!info.isFile() && !info.isSymbolicLink() || parent === ".." || parent.startsWith(".." + sep)) continue;
      unlinkSync(path); removed.push(name);
      for (let folder = dirname(path); folder !== root && relative(root, folder) && !relative(root, folder).startsWith(".."); folder = dirname(folder)) rmdirSync(folder);
    } catch { /* gone already, in use, or its folder still holds something */ }
  }
  return removed;
}
export async function restoreCheckpoint(root: string, id: string): Promise<Row> {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) throw new PyValueError("invalid checkpoint");
  const hash = await gitCommand(root, ["rev-parse", "refs/xueness/checkpoints/" + id + "^{commit}"]), head = await gitCommand(root, ["rev-parse", "HEAD"]);
  await refuseIgnoredOverlap(root, head, hash); const recovery = await checkpoint(root, "Recovery before restoring " + id.slice(0, 8));
  await refuseIgnoredOverlap(root, head, hash); await gitCommand(root, ["restore", "--source=" + hash, "--worktree", "--", "."]);
  return { restored: id, recovery, removed: (await removeLater(root, hash, String(recovery.hash))).length };
}
