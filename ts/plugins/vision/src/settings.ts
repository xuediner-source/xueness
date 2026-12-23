/**
 * Image reading settings, `<state>/vision/settings.json`.
 *
 * Nothing leaves the computer until a model is chosen here: one Xueness already
 * knows (`profile`), or the user's own address, key and model name (`endpoint`).
 * The key is kept apart in `endpoint-key.json`, bound to the address it was
 * entered for, and never shown again. `confirmBeforeSending` keeps every send
 * behind an approval; full access skips approvals as it does everywhere.
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { protectPrivateFile } from "@xueness/sessions";

export interface VisionSelection { providerId: string; model: string | null }
export const VISION_PROTOCOLS = ["openai", "anthropic"] as const;
export interface VisionEndpoint { protocol: (typeof VISION_PROTOCOLS)[number]; baseUrl: string; model: string }
/** What answers about images: a model from the model settings, or the user's own endpoint. */
export type VisionTarget = ({ kind: "profile" } & VisionSelection) | ({ kind: "endpoint" } & VisionEndpoint);
export interface VisionSettings {
  v: 1;
  source: "profile" | "endpoint";
  /** The saved or plugin-supplied model that looks at images; null with source "profile" keeps the feature off. */
  profile: VisionSelection | null;
  endpoint: VisionEndpoint | null;
  confirmBeforeSending: boolean;
  /** Send zoomed crops of a large image besides the whole picture. */
  splitLarge: boolean;
}
export const DEFAULT_VISION_SETTINGS: Readonly<VisionSettings> = Object.freeze({ v: 1, source: "profile", profile: null, endpoint: null, confirmBeforeSending: true, splitLarge: true });
const MAX_BYTES = 16 * 1024;
const MAX_KEY = 4096;
const PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const KEYS = new Set(["v", "source", "profile", "endpoint", "confirmBeforeSending", "splitLarge"]);

export class VisionSettingsError extends Error { override name = "VisionSettingsError"; }

const directoryOf = (stateDir: string): string => join(stateDir, "vision");
export const visionSettingsPath = (stateDir: string): string => join(directoryOf(stateDir), "settings.json");
const keyPath = (stateDir: string): string => join(directoryOf(stateDir), "endpoint-key.json");

export function visionTarget(settings: VisionSettings): VisionTarget | null {
  if (settings.source === "endpoint") return settings.endpoint ? { kind: "endpoint", ...settings.endpoint } : null;
  return settings.profile ? { kind: "profile", ...settings.profile } : null;
}

function selection(value: unknown): VisionSelection | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new VisionSettingsError("profile must be an object or null");
  if (typeof value.providerId !== "string" || !PROFILE_ID.test(value.providerId)) throw new VisionSettingsError("profile.providerId must be a model profile id");
  const model = value.model ?? null;
  if (model !== null && (typeof model !== "string" || model.length > 200)) throw new VisionSettingsError("profile.model must be text of at most 200 characters");
  return { providerId: value.providerId, model: typeof model === "string" && model.trim() ? model.trim() : null };
}

export const isLoopbackHost = (host: string): boolean => /^(?:127(?:\.\d{1,3}){3}|\[::1\])$/u.test(host);
/** HTTPS, or HTTP to this computer; people paste the full request address or `localhost`, so both are understood. */
export function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new VisionSettingsError("请填写接口地址。");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new VisionSettingsError("接口地址不完整，应像 https://example.com/v1 这样。"); }
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (url.username || url.password || url.search || url.hash) throw new VisionSettingsError("接口地址里不能带账号、参数或 #，密钥请填在密钥一栏。");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) throw new VisionSettingsError("接口地址要用 https；只有本机（127.0.0.1）可以用 http。");
  return (url.origin + url.pathname).replace(/\/+$/u, "").replace(/\/(?:chat\/completions|messages)$/u, "");
}

function endpointOf(value: unknown): VisionEndpoint | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new VisionSettingsError("endpoint must be an object or null");
  const protocol = value.protocol ?? "openai";
  if (!(VISION_PROTOCOLS as readonly unknown[]).includes(protocol)) throw new VisionSettingsError("endpoint.protocol must be openai or anthropic");
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 200) throw new VisionSettingsError("请填写模型名。");
  return { protocol: protocol as VisionEndpoint["protocol"], baseUrl: normalizeBaseUrl(value.baseUrl), model: value.model.trim() };
}

/** The full settings from a stored or submitted object; unknown keys are refused. */
export function normalizeVisionSettings(value: unknown, base: Readonly<VisionSettings> = DEFAULT_VISION_SETTINGS): VisionSettings {
  if (!isDict(value)) throw new VisionSettingsError("settings must be an object");
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new VisionSettingsError(`unknown setting ${key}`);
  const merged = { ...base, ...value } as Record<string, unknown>;
  for (const key of ["confirmBeforeSending", "splitLarge"] as const) if (typeof merged[key] !== "boolean") throw new VisionSettingsError(`${key} must be true or false`);
  if (merged.source !== "profile" && merged.source !== "endpoint") throw new VisionSettingsError("source must be profile or endpoint");
  return { v: 1, source: merged.source, profile: selection(merged.profile), endpoint: endpointOf(merged.endpoint),
    confirmBeforeSending: merged.confirmBeforeSending as boolean, splitLarge: merged.splitLarge as boolean };
}

function readSmall(path: string): unknown {
  let stat;
  try { stat = lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (!stat.isFile()) throw new VisionSettingsError("vision settings must be a regular file");
  if (stat.size > MAX_BYTES) throw new VisionSettingsError("vision settings file is too large");
  return pyJsonLoads(readFileSync(path, "utf8"));
}

/** Stored settings; a missing file is the defaults. A link, an oversized or an invalid file is refused. */
export function readVisionSettings(stateDir: string): VisionSettings {
  const stored = readSmall(visionSettingsPath(stateDir));
  return stored === null ? { ...DEFAULT_VISION_SETTINGS } : normalizeVisionSettings(stored);
}

/** Unreadable settings mean "off, and ask": a damaged file never sends an image. */
export function safeVisionSettings(stateDir: string): VisionSettings {
  try { return readVisionSettings(stateDir); } catch { return { ...DEFAULT_VISION_SETTINGS }; }
}

/** The endpoint's key, only for the address it was entered for. */
export function visionKey(stateDir: string, baseUrl: string): string {
  try {
    const stored = readSmall(keyPath(stateDir));
    return isDict(stored) && typeof stored.key === "string" && stored.origin === new URL(baseUrl).origin ? stored.key : "";
  } catch { return ""; }
}

function writePrivate(directory: string, path: string, value: unknown): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (lstatSync(directory).isSymbolicLink()) throw new VisionSettingsError("vision settings directory must not be a link");
  const temporary = join(directory, `.settings-${process.pid}-${Date.now()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try { protectPrivateFile(fd); writeSync(fd, pyJsonDumps(value, { indent: 2, sortKeys: true })); fsyncSync(fd); }
  finally { closeSync(fd); }
  try { renameSync(temporary, path); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

/** Merge a submitted patch into the stored settings and write them atomically. `apiKey` (text, or null to remove it) is stored apart. */
export function writeVisionSettings(stateDir: string, patch: unknown): VisionSettings {
  if (!isDict(patch)) throw new VisionSettingsError("settings must be an object");
  const { apiKey, ...rest } = patch;
  if (apiKey !== undefined && apiKey !== null && (typeof apiKey !== "string" || apiKey.length > MAX_KEY || /[\r\n\0]/u.test(apiKey.trim()))) throw new VisionSettingsError("密钥格式不对。");
  let current: VisionSettings;
  // A damaged file must not lock the page: saving starts from the defaults.
  try { current = readVisionSettings(stateDir); } catch (error) { if (!(error instanceof VisionSettingsError || error instanceof SyntaxError || (error as Error).name === "JSONDecodeError")) throw error; current = { ...DEFAULT_VISION_SETTINGS }; }
  const next = normalizeVisionSettings(rest, current);
  if (typeof apiKey === "string" && apiKey.trim()) {
    if (!next.endpoint) throw new VisionSettingsError("请先填写接口地址和模型名。");
    writePrivate(directoryOf(stateDir), keyPath(stateDir), { origin: new URL(next.endpoint.baseUrl).origin, key: apiKey.trim() });
  } else if (apiKey === null || !next.endpoint) rmSync(keyPath(stateDir), { force: true });
  writePrivate(directoryOf(stateDir), visionSettingsPath(stateDir), next);
  return next;
}

/** What the settings page may see: never the key, only whether one is stored for this address. */
export function publicVisionSettings(stateDir: string, settings = readVisionSettings(stateDir)): Omit<VisionSettings, "endpoint"> & { endpoint: (VisionEndpoint & { hasKey: boolean }) | null } {
  return { ...settings, endpoint: settings.endpoint ? { ...settings.endpoint, hasKey: !!visionKey(stateDir, settings.endpoint.baseUrl) } : null };
}
