/** `runtime.browser_runtime`: the same `bridge.mjs --probe` the worker uses. No page is opened. */
import { spawn, spawnSync } from "node:child_process";
import { workerCommand, workerEnvironment } from "./worker.ts";

export interface RuntimeInfo { available: boolean; browser: string | null; reason: string | null }
const BROWSERS = new Set(["Chrome", "Edge", "Chromium"]);
const MISSING: RuntimeInfo = { available: false, browser: null, reason: "runtime_missing" };
const PROBE_TTL_MS = 30_000;

interface CacheEntry { value: RuntimeInfo; expiresAt: number }
const probeCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<RuntimeInfo>>();

function parseProbeOutput(status: number | null, stdout: string): RuntimeInfo {
  let value: unknown = {};
  if (typeof stdout === "string" && stdout.length < 4096) { try { value = JSON.parse(stdout); } catch { value = {}; } }
  if (!value || typeof value !== "object" || Array.isArray(value)) value = {};
  const row = value as Record<string, unknown>;
  if (status === 0 && row.available === true && typeof row.browser === "string" && BROWSERS.has(row.browser)) {
    return { available: true, browser: row.browser, reason: null };
  }
  if (row.reason === "browser_missing" || row.reason === "driver_missing") {
    return { available: false, browser: null, reason: row.reason };
  }
  return MISSING;
}

function cacheKey(file: string, args: readonly string[], env: NodeJS.ProcessEnv): string {
  return [file, ...args, env.XUENESS_BROWSER_EXECUTABLE ?? "", env.XUENESS_DESKTOP_PLAYWRIGHT ?? ""].join("\0");
}

export function browserRuntimeAsync(env: NodeJS.ProcessEnv = process.env): Promise<RuntimeInfo> {
  const [file, args] = workerCommand("--probe", env);
  const key = cacheKey(file, args, env);
  const now = Date.now();
  const cached = probeCache.get(key);
  if (cached && cached.expiresAt > now) return Promise.resolve(cached.value);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = new Promise<RuntimeInfo>((resolve) => {
    let child;
    try {
      child = spawn(file, args, { env: workerEnvironment(env), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve(MISSING);
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (info: RuntimeInfo): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(info);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* exited */ }
      finish(MISSING);
    }, 10_000);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (bytes >= 4096) return;
      const keep = chunk.subarray(0, 4096 - bytes);
      chunks.push(keep);
      bytes += keep.length;
    });
    child.once("error", () => finish(MISSING));
    child.once("close", (code) => {
      const stdout = Buffer.concat(chunks, bytes).toString("utf8");
      finish(parseProbeOutput(code, stdout));
    });
  }).then((info) => {
    probeCache.set(key, { value: info, expiresAt: Date.now() + PROBE_TTL_MS });
    if (probeCache.size > 16) {
      const oldest = probeCache.keys().next().value;
      if (oldest !== undefined) probeCache.delete(oldest);
    }
    return info;
  }).finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

export function browserRuntime(env: NodeJS.ProcessEnv = process.env): RuntimeInfo {
  try {
    const [file, args] = workerCommand("--probe", env);
    const result = spawnSync(file, args, { env: workerEnvironment(env), encoding: "utf8", timeout: 10_000, windowsHide: true });
    if (result.error) return MISSING;
    return parseProbeOutput(result.status, typeof result.stdout === "string" ? result.stdout : "");
  } catch { /* timeout or a missing runtime */ }
  return MISSING;
}
