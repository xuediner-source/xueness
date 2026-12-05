import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";
import type { Context } from "@xueness/kernel";
import { failure, hasUnrestrictedWorkspaceAccess, isInside, resolveWorkspacePath, type ToolEnv, type ToolResult } from "@xueness/engine-tools";
import { checkNativeDenyRules } from "./policy-guard.ts";
import { NATIVE_OPS_MUTATIONS, type NativeOpsBinding, type NativeOpsRawName, type NativeWorkerResult } from "./types.ts";

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 131_072;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const STDERR_BYTES = 16 * 1024;
const MAX_TRACK_BYTES = 32 * 1024 * 1024;
const activeWorkers = new Set<ChildProcess>();

export function activeNativeWorkerCount(): number { return activeWorkers.size; }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function workerAsset(): string {
  const target = process.platform === "win32" && process.arch === "x64" ? "win32-x64/dsh-ops-worker.exe"
    : process.platform === "linux" && process.arch === "x64" ? "linux-x64/dsh-ops-worker"
      : process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64/dsh-ops-worker" : null;
  if (!target) throw new Error("unsupported native worker platform");
  return fileURLToPath(new URL(`../assets/runtime/${target}`, import.meta.url));
}

async function resolveRealRoots(cwd: string, roots: readonly string[]): Promise<string[]> {
  const raw = roots.length ? roots : [cwd];
  const out: string[] = [];
  for (const item of raw) {
    try { const r = await realpath(item); if (!out.includes(r)) out.push(r); } catch { /* skip missing root */ }
  }
  return out.length ? out : [await realpath(cwd)];
}

async function workspaceArgument(raw: unknown, cwd: string, realRoots: readonly string[], env: ToolEnv): Promise<string> {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) throw new TypeError("path must be a non-empty workspace path");
  if (hasUnrestrictedWorkspaceAccess(env.roots)) return (await resolveWorkspacePath(raw, cwd, env.roots)).absolute;
  const effectiveRoots = env.roots.length ? env.roots : [cwd];
  const lexical = resolve(cwd, raw);
  const matchingLexical = effectiveRoots.find((r) => isInside(resolve(r), lexical));
  if (!matchingLexical) throw Object.assign(new Error("path is outside the worker workspace"), { code: "path_outside_workspace" });
  const checked = await resolveWorkspacePath(raw, cwd, effectiveRoots);
  if (!realRoots.some((r) => isInside(r, checked.absolute))) throw Object.assign(new Error("path is outside the worker workspace"), { code: "path_outside_workspace" });
  // Keep model-selected linked components in the pathname so the Rust worker's
  // component-by-component no-follow traversal can reject them.
  const matchedReal = await realpath(matchingLexical);
  return resolve(matchedReal, relative(resolve(matchingLexical), lexical));
}

async function workerArguments(rawName: NativeOpsRawName, input: Record<string, unknown>, env: ToolEnv, realRoots: readonly string[]): Promise<Record<string, unknown>> {
  const args: Record<string, unknown> = { ...input };
  if (["glob", "grep", "replace"].includes(rawName) && typeof args.path !== "string") args.path = ".";
  if (typeof args.path === "string") args.path = await workspaceArgument(args.path, env.cwd, realRoots, env);
  if (typeof args.to === "string") args.to = await workspaceArgument(args.to, env.cwd, realRoots, env);
  if (Array.isArray(args.files)) {
    args.files = await Promise.all(args.files.map(async (value) => {
      if (!isRecord(value)) return value;
      return { ...value, path: await workspaceArgument(value.path, env.cwd, realRoots, env) };
    }));
  }
  return args;
}

function outcome(value: NativeWorkerResult): ToolResult<NativeWorkerResult> {
  const output = JSON.stringify(value);
  const nativeError = isRecord(value.error) ? value.error : null;
  const failedItems = Array.isArray(value.items) && value.items.some((item) =>
    isRecord(item) && (item.status === "error" || item.status === "rejected" || isRecord(item.error)));
  if (value.status === "completed" && !nativeError && value.failed !== 0 && value.failed !== undefined) {
    // Some worker operations can include a bounded subset plus per-item errors.
    return { ok: false, output, data: value, error: { code: "NATIVE_PARTIAL_RESULT", message: "Native worker returned failed items." } };
  }
  if (value.status === "completed" && !nativeError && !failedItems) return { ok: true, output, data: value };
  const code = typeof nativeError?.code === "string" ? nativeError.code
    : value.status === "partial" || failedItems ? "NATIVE_PARTIAL_RESULT" : "NATIVE_OPERATION_FAILED";
  const message = typeof nativeError?.message === "string" ? nativeError.message
    : typeof value.nextAction === "string" ? value.nextAction : `Native worker returned status ${String(value.status ?? "unknown")}.`;
  return { ok: false, output, data: value, error: { code, message } };
}

function workerFailure(code: string, message: string, data?: unknown): ToolResult {
  const result: ToolResult = failure(code, message);
  if (data !== undefined) result.data = data;
  return result;
}

function limitedEnv(): NodeJS.ProcessEnv {
  if (process.platform !== "win32") return {};
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows";
  return { SystemRoot: systemRoot, WINDIR: systemRoot };
}

async function recordOneRead(env: ToolEnv, path: unknown, digest: unknown, size: unknown): Promise<void> {
  if (typeof path !== "string" || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)
    || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_TRACK_BYTES) return;
  try {
    const target = await resolveWorkspacePath(path, env.cwd, env.roots);
    const info = await stat(target.absolute);
    if (!info.isFile() || info.size !== size) return;
    const bytes = await readFile(target.absolute);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (bytes.length !== size || hash !== digest) return;
    env.tracker.restore(target.absolute, { mtimeMs: info.mtimeMs, size, sha256: digest, partial: false });
  } catch { /* An optional observation never changes the worker result. */ }
}

async function recordCompleteReads(rawName: NativeOpsRawName, input: Record<string, unknown>, env: ToolEnv, value: NativeWorkerResult): Promise<void> {
  if (rawName === "inspect_local_file") {
    if ((input.offset === undefined || input.offset === 1) && input.view !== "hex" && value.complete === true) {
      await recordOneRead(env, input.path, value.revision, value.bytes);
    }
    return;
  }
  if (rawName !== "read_files" || !Array.isArray(input.files) || !Array.isArray(value.items)) return;
  for (const [index, original] of input.files.entries()) {
    const item = value.items[index];
    if (!isRecord(original) || !isRecord(item) || item.status !== "completed" || item.complete !== true
      || (original.offset !== undefined && original.offset !== 1)) continue;
    await recordOneRead(env, original.path, item.revision, item.bytes);
  }
}

async function refreshTrackedFile(env: ToolEnv, rawPath: unknown): Promise<void> {
  if (typeof rawPath !== "string" || !rawPath) return;
  try {
    const target = await resolveWorkspacePath(rawPath, env.cwd, env.roots);
    let info;
    try { info = await stat(target.absolute); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") env.tracker.forget(target.absolute);
      return;
    }
    if (!info.isFile()) return;
    if (info.size > MAX_TRACK_BYTES) { env.tracker.forget(target.absolute); return; }
    const bytes = await readFile(target.absolute);
    env.tracker.record(target.absolute, info, bytes, false);
  } catch { /* best-effort tracker sync */ }
}

async function syncMutationTracker(rawName: NativeOpsRawName, input: Record<string, unknown>, env: ToolEnv, value: NativeWorkerResult): Promise<void> {
  if (rawName === "write_file" || rawName === "edit_file" || rawName === "remove") {
    await refreshTrackedFile(env, input.path);
  } else if (rawName === "copy") {
    await refreshTrackedFile(env, input.to);
  } else if (rawName === "move") {
    await refreshTrackedFile(env, input.path);
    await refreshTrackedFile(env, input.to);
  } else if (rawName === "replace") {
    if (typeof input.path === "string") await refreshTrackedFile(env, input.path);
    if (Array.isArray(value.items)) {
      for (const item of value.items) {
        if (isRecord(item) && typeof item.path === "string") await refreshTrackedFile(env, item.path);
      }
    }
  }
}

async function collectWorker(ctx: Context, worker: string, payload: string, env: ToolEnv, mutating: boolean): Promise<ToolResult> {
  if (Buffer.byteLength(payload, "utf8") > MAX_REQUEST_BYTES) return workerFailure("OUTPUT_LIMIT", "Native worker request exceeds 2 MiB.");
  const combinedSignal = env.signal ? AbortSignal.any([ctx.signal, env.signal]) : ctx.signal;
  if (combinedSignal.aborted) return workerFailure("cancelled", "Native worker call was cancelled.");
  let child: ChildProcess;
  try {
    child = ctx.spawn(worker, [], { cwd: env.cwd, env: limitedEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    return workerFailure("executor_unavailable", "The fixed native file worker could not be started.");
  }
  activeWorkers.add(child);

  return await new Promise<ToolResult>((resolveResult) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let outputLimited = false;
    let cancelled = false;
    let timedOut = false;
    let spawnError = false;
    let settled = false;
    let releaseCancel: (() => Promise<void>) | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const kill = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill("SIGTERM"); } catch { /* close event settles the result */ }
      killTimer ??= setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* process already exited */ } }, 1000);
      killTimer.unref?.();
    };
    const onAbort = (): void => { cancelled = true; kill(); };
    try {
      // Scope disposers run in reverse registration order. Register after
      // ctx.spawn so this direct cancellation runs before its generic process
      // disposer, which otherwise can wait for a short worker to finish.
      releaseCancel = ctx.scope.add(() => { if (!settled) onAbort(); });
    } catch {
      onAbort();
    }
    const timeout = setTimeout(() => { timedOut = true; kill(); }, TIMEOUT_MS);
    timeout.unref?.();
    combinedSignal.addEventListener("abort", onAbort, { once: true });
    child.stdin?.on("error", () => {});
    child.once("error", () => { spawnError = true; });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes + chunk.length > MAX_OUTPUT_BYTES) { outputLimited = true; kill(); return; }
      stdoutBytes += chunk.length;
      stdout.push(Buffer.from(chunk));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= STDERR_BYTES) return;
      const keep = Buffer.from(chunk).subarray(0, STDERR_BYTES - stderrBytes);
      stderrBytes += keep.length;
      stderr.push(keep);
    });
    child.once("close", (exitCode, exitSignal) => {
      settled = true;
      void releaseCancel?.();
      activeWorkers.delete(child);
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      combinedSignal.removeEventListener("abort", onAbort);
      if (cancelled) return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "cancelled",
        mutating ? "Native worker was interrupted; inspect the file before retrying." : "Native worker call was cancelled."));
      if (timedOut) return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "DEADLINE_EXCEEDED",
        mutating ? "Native worker timed out; inspect the file before retrying." : "Native worker exceeded the 30 second time limit."));
      if (outputLimited) return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "OUTPUT_LIMIT",
        mutating ? "Native worker output exceeded its limit; inspect the file before retrying." : "Native worker output exceeded 128 KiB."));
      if (spawnError || exitCode !== 0 || exitSignal) {
        return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "executor_unavailable",
          mutating ? "Native worker did not return a settled result; inspect the file before retrying." : "Native worker did not return a settled result."));
      }
      let parsed: unknown;
      try { parsed = JSON.parse(Buffer.concat(stdout).toString("utf8")); }
      catch { return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "invalid_native_result",
        mutating ? "Native worker returned invalid JSON; inspect the file before retrying." : "Native worker returned invalid JSON.")); }
      if (!isRecord(parsed)) return resolveResult(workerFailure(mutating ? "RESULT_UNKNOWN" : "invalid_native_result", "Native worker returned a non-object result."));
      resolveResult(outcome(parsed as NativeWorkerResult));
    });
    if (combinedSignal.aborted) onAbort();
    if (!cancelled) child.stdin?.end(payload, "utf8");
  });
}

function collectYoloRoots(args: Record<string, unknown>, cwd: string): { root: string; writeRoots: string[] } {
  const candidates: string[] = [];
  if (typeof args.path === "string") candidates.push(args.path);
  if (typeof args.to === "string") candidates.push(args.to);
  if (Array.isArray(args.files)) {
    for (const item of args.files) if (isRecord(item) && typeof item.path === "string") candidates.push(item.path);
  }
  candidates.push(cwd);
  const roots: string[] = [];
  for (const candidate of candidates) {
    const anchor = parse(candidate).root;
    if (anchor && !roots.includes(anchor)) roots.push(anchor);
  }
  const primary = roots[0] ?? parse(cwd).root;
  return { root: primary, writeRoots: roots.length ? roots : [primary] };
}

export async function invokeNativeFileTool(
  ctx: Context, rawName: NativeOpsRawName, input: Record<string, unknown>, env: ToolEnv, binding?: NativeOpsBinding,
): Promise<ToolResult> {
  const mutating = NATIVE_OPS_MUTATIONS.has(rawName);
  try {
    if (!isAbsolute(env.cwd)) return workerFailure("invalid_argument", "The active workspace path must be absolute.");
    const unrestricted = hasUnrestrictedWorkspaceAccess(env.roots);
    const realRoots = unrestricted ? [] : await resolveRealRoots(env.cwd, env.roots);
    const args = await workerArguments(rawName, input, env, realRoots);
    const denied = await checkNativeDenyRules(rawName, args, env, binding);
    if (denied) return denied;
    const roots = unrestricted ? collectYoloRoots(args, env.cwd) : { root: env.cwd, writeRoots: realRoots.length ? realRoots : [env.cwd] };
    const request = {
      root: roots.root,
      scope: env.owner || "session",
      tool: rawName,
      args,
      read_only: !mutating,
      write_roots: roots.writeRoots,
      deny_credential_names: !unrestricted,
    };
    if (request.scope.length > 256) return workerFailure("invalid_argument", "The active session scope is too long.");
    const envelope = { version: 1, requestId: randomUUID(), component: "file", budget: { timeoutMs: TIMEOUT_MS, maxBytes: MAX_OUTPUT_BYTES }, request };
    const result = await collectWorker(ctx, workerAsset(), JSON.stringify(envelope), env, mutating);
    if (result.ok && isRecord(result.data)) {
      await recordCompleteReads(rawName, input, env, result.data as NativeWorkerResult);
      if (mutating) await syncMutationTracker(rawName, input, env, result.data as NativeWorkerResult);
    }
    return result;
  } catch (error) {
    const code = typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
      ? String((error as { code: string }).code) : "executor_unavailable";
    const message = error instanceof Error ? error.message : "Native worker preparation failed.";
    return workerFailure(code, message);
  }
}
