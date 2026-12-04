/** Settings and plugin-switch readers. Both experimental flags default off. */
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDict, isPyIntValue, pyJsonLoads } from "@xueness/contracts";
import { isLink } from "@xueness/sessions";

const ENV_TRUE = new Set(["1", "true", "yes", "on"]);
const MAX_SETTINGS_CACHE = 64;
let defaultPluginEnabled: (id: string) => boolean = () => true;
const pluginEnabledByState = new Map<string, (id: string) => boolean>();
const settingsCache = new Map<string, { mtimeMs: number; size: number; doc: Record<string, unknown> | null }>();

function stateKey(stateDir: string): string {
  const resolved = resolve(stateDir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function bindPluginEnabled(check: (id: string) => boolean, stateDir?: string | null): void {
  if (typeof stateDir === "string" && stateDir) {
    pluginEnabledByState.set(stateKey(stateDir), check);
  } else {
    defaultPluginEnabled = check;
  }
}

export function toolsPluginOn(stateDir: string | null): boolean {
  if (stateDir === null) return true;
  const check = pluginEnabledByState.get(stateKey(stateDir)) ?? defaultPluginEnabled;
  return check("tools");
}

function document(stateDir: string, name: string): Record<string, unknown> | null {
  const path = join(stateDir, name);
  const key = stateKey(path);
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink() || !info.isFile()) {
      settingsCache.delete(key);
      return null;
    }
    const cached = settingsCache.get(key);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.doc;
    if (isLink(path)) {
      settingsCache.delete(key);
      return null;
    }
    const value = pyJsonLoads(readFileSync(path, "utf8"));
    const doc = isDict(value) ? value : null;
    if (settingsCache.size >= MAX_SETTINGS_CACHE && !settingsCache.has(key)) {
      const oldest = settingsCache.keys().next().value;
      if (oldest !== undefined) settingsCache.delete(oldest);
    }
    settingsCache.set(key, { mtimeMs: info.mtimeMs, size: info.size, doc });
    return doc;
  } catch {
    settingsCache.delete(key);
    return null;
  }
}

export function generalFlag(stateDir: string, key: string): boolean {
  const general = document(stateDir, "settings.json")?.general;
  return isDict(general) && general[key] === true;
}

export function dryRunOn(stateDir: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const override = ENV_TRUE.has(String(env.XUENESS_TOOLS_DRY_RUN ?? "").trim().toLowerCase());
  const flagged = override || (stateDir !== null && generalFlag(stateDir, "toolsDryRunEnabled"));
  return flagged && toolsPluginOn(override && stateDir === null ? null : stateDir);
}

export function budgetConfig(stateDir: string | null): { enabled: boolean; limit: number } {
  if (stateDir === null || !toolsPluginOn(stateDir) || !generalFlag(stateDir, "toolsCallBudgetEnabled")) return { enabled: false, limit: 100 };
  const general = document(stateDir, "settings.json")?.general;
  const limit = isDict(general) ? general.toolsCallBudgetLimit : undefined;
  return { enabled: true, limit: isPyIntValue(limit) && typeof limit === "number" && limit >= 1 && limit <= 10_000 ? limit : 100 };
}

export function turnId(session: Record<string, unknown>): string {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (!isDict(item) || item.role !== "user" || item._input_kind === "guide") continue;
    if (typeof item._turn_id === "string") return item._turn_id;
    break;
  }
  const count = messages.filter((item) => isDict(item) && item.role === "user" && item._input_kind !== "guide").length;
  return `turn-${Math.max(1, count)}`;
}
