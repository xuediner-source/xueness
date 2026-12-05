/**
 * Settings persistence: a port of Python `bundled_plugins/settings/settings_store.py`.
 *
 *   GET  /api/settings            -> {settings}
 *   GET  /api/settings/<section>  -> {section, values}
 *   POST /api/settings/<section>  {values} -> {section, values}
 *
 * One `<state>/settings.json`, written atomically (mkstemp, fsync, replace)
 * with Python's `json.dump(..., ensure_ascii=False, indent=2)` bytes. Unknown
 * sections and keys are preserved verbatim: the file is decoded losslessly so
 * integral floats and large integers survive a rewrite by either backend.
 * Read-modify-write is synchronous, so it is atomic within this process; the
 * Python backend still writes the same file during the migration.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyDecodeUtf8, pyEncodeUtf8, pyJsonDumps, pyJsonLoads, PyValueError } from "@xueness/contracts";
import { isLink, mkstemp, replaceFile, writeAll } from "@xueness/sessions";
import { validate } from "./preferences.ts";

export const SECTION_IDS: readonly string[] = Object.freeze(["general", "appearance", "shortcuts", "browser", "agent"]);
export const SETTINGS_FILENAME = "settings.json";
export type Settings = Record<string, unknown>;
export type Reply = [number, unknown];
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** `load_settings`: missing, unreadable, symlinked, corrupt or non-object files read as `{}`. */
export function loadSettings(stateDir: string): Settings {
  const path = join(stateDir, SETTINGS_FILENAME);
  if (isLink(stateDir) || isLink(path)) return {};
  try {
    const raw = readFileSync(path);
    const text = pyDecodeUtf8(raw);
    const parsed = pyJsonLoads(text, { lossless: true });
    return isDict(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** `save_settings`: mkstemp, write, fsync, replace; the temp file never survives. */
export function saveSettings(stateDir: string, settings: Settings): void {
  if (isLink(stateDir)) throw new PyValueError("settings directory must not be a symlink");
  mkdirSync(stateDir, { recursive: true });
  const target = join(stateDir, SETTINGS_FILENAME);
  if (isLink(target)) throw new PyValueError("settings file must not be a symlink");
  // A lone surrogate fails to encode (UnicodeEncodeError) before anything is replaced.
  const bytes = pyEncodeUtf8(pyJsonDumps(settings, { indent: 2 }));
  const temp = mkstemp(stateDir, ".settings-");
  let fd: number | null = temp.fd;
  try {
    writeAll(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    if (isLink(target)) throw new PyValueError("settings file must not be a symlink");
    replaceFile(temp.path, target);
  } finally {
    if (fd !== null) closeSync(fd);
    if (existsSync(temp.path)) unlinkSync(temp.path);
  }
}

/** `update_settings`: one read/modify/write; a throwing `mutate` saves nothing. */
export function updateSettings(stateDir: string, mutate: (settings: Settings) => void): Settings {
  const settings = loadSettings(stateDir);
  mutate(settings);
  saveSettings(stateDir, settings);
  return settings;
}

function safeShallowMerge(existing: Settings, incoming: Settings): Settings {
  const merged: Settings = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if (!FORBIDDEN_KEYS.has(key)) merged[key] = value;
  }
  return merged;
}

/** `settings_store.dispatch`; null leaves the request to the next owner. */
export function dispatchSettings(method: string, parts: readonly string[], data: unknown, stateDir: string): Reply | null {
  if (parts[0] !== "api" || parts[1] !== "settings" || parts.length > 3) return null;
  const verb = method.toUpperCase();
  if (parts.length === 2) return verb === "GET" ? [200, { settings: loadSettings(stateDir) }] : null;
  const section = parts[2]!;
  if (!SECTION_IDS.includes(section)) return [404, { error: `unknown settings section: ${section}` }];
  if (verb === "GET") {
    const values = loadSettings(stateDir)[section];
    return [200, { section, values: isDict(values) ? values : {} }];
  }
  if (verb !== "POST") return null;
  if (!isDict(data)) return [400, { error: "request body must be an object" }];
  const values = data.values;
  if (!isDict(values)) return [400, { error: "values must be an object" }];
  try {
    validate(section, values);
    let merged: Settings = {};
    updateSettings(stateDir, (current) => {
      const existing = isDict(current[section]) ? (current[section] as Settings) : {};
      merged = safeShallowMerge(existing, values);
      current[section] = merged;
    });
    return [200, { section, values: merged }];
  } catch (error) {
    if (error instanceof PyValueError || (error instanceof Error && (error.name === "UnicodeEncodeError" || error.name === "UnicodeDecodeError"))) {
      return [400, { error: error.message }];
    }
    throw error;
  }
}