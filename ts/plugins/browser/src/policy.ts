/**
 * Per-state-directory runtime policy for the Browser plugin (`<stateDir>/browser-settings.json`).
 * Strict privacy and SSRF defaults remain off (`false`) until explicitly opted in by the user.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { guardedRead, settingsText } from "@xueness/sessions";

export interface BrowserRuntimePolicy {
  headed: boolean;
  allowLocalhost: boolean;
  allowProxyFakeIp: boolean;
  allowEvaluate: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

export const DEFAULT_BROWSER_POLICY: BrowserRuntimePolicy = Object.freeze({
  headed: false,
  allowLocalhost: false,
  allowProxyFakeIp: false,
  allowEvaluate: false,
  viewportWidth: 1280,
  viewportHeight: 800,
});

const POLICY_FILE = "browser-settings.json";
const isLink = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function normalizeBrowserPolicy(raw: unknown): BrowserRuntimePolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_BROWSER_POLICY };
  const row = raw as Record<string, unknown>;
  return {
    headed: row.headed === true,
    allowLocalhost: row.allowLocalhost === true,
    allowProxyFakeIp: row.allowProxyFakeIp === true,
    allowEvaluate: row.allowEvaluate === true,
    viewportWidth: clampInt(row.viewportWidth, DEFAULT_BROWSER_POLICY.viewportWidth, 320, 3840),
    viewportHeight: clampInt(row.viewportHeight, DEFAULT_BROWSER_POLICY.viewportHeight, 320, 2160),
  };
}

function policyPath(stateDir: string): string {
  if (isLink(stateDir)) throw Object.assign(new Error("state directory is unsafe"), { code: "invalid_argument" });
  let base: string;
  try { base = realpathSync(stateDir); } catch { base = resolve(stateDir); }
  const target = join(base, POLICY_FILE);
  if (isLink(target)) throw Object.assign(new Error("browser settings file is unsafe"), { code: "invalid_argument" });
  return target;
}

export function readBrowserPolicy(stateDir: string): BrowserRuntimePolicy {
  try {
    const file = policyPath(stateDir);
    return guardedRead(stateDir, POLICY_FILE, () => {
      let raw: Buffer;
      try { raw = readFileSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_BROWSER_POLICY }; throw error; }
      const value: unknown = JSON.parse(settingsText(raw));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("browser settings must be an object");
      return normalizeBrowserPolicy(value);
    });
  } catch {
    return { ...DEFAULT_BROWSER_POLICY };
  }
}

export function writeBrowserPolicy(stateDir: string, patch: Record<string, unknown>): BrowserRuntimePolicy {
  const allowedKeys = new Set(["headed", "allowLocalhost", "allowProxyFakeIp", "allowEvaluate", "viewportWidth", "viewportHeight"]);
  for (const key of Object.keys(patch)) {
    if (!allowedKeys.has(key)) throw Object.assign(new Error(`unknown browser setting: ${key}`), { code: "invalid_argument" });
  }
  const current = readBrowserPolicy(stateDir);
  const next = normalizeBrowserPolicy({ ...current, ...patch });
  const file = policyPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw error;
  }
  return next;
}

export function policyToEnv(policy: BrowserRuntimePolicy): NodeJS.ProcessEnv {
  return {
    XUENESS_BROWSER_HEADED: policy.headed ? "1" : "0",
    XUENESS_BROWSER_ALLOW_LOCALHOST: policy.allowLocalhost ? "1" : "0",
    XUENESS_BROWSER_ALLOW_FAKEIP: policy.allowProxyFakeIp ? "1" : "0",
    XUENESS_BROWSER_ALLOW_EVALUATE: policy.allowEvaluate ? "1" : "0",
    XUENESS_BROWSER_VIEWPORT: `${policy.viewportWidth}x${policy.viewportHeight}`,
  };
}
