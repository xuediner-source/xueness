/**
 * Image reading settings, `<state>/vision/settings.json`.
 *
 * Nothing leaves the computer until a model is chosen here: one Xueness already
 * knows (`profile`), or the user's own address, key and model name (`endpoint`).
 * The key is kept apart in `endpoint-key.json`, bound to the address it was
 * entered for, and never shown again. `confirmBeforeSending` keeps every send
 * behind an approval; full access skips approvals as it does everywhere.
 */
import { join } from "node:path";
import { isDict } from "@xueness/contracts";
import { protocolIds } from "@xueness/providers";
import { checkEndpointKey, endpointKey, EndpointSettingsError, guardedSettings, normalizeEndpoint, publicEndpoint, saveEndpointKey, writeSettingsFile, type ModelEndpoint } from "@xueness/sessions";

export interface VisionSelection { providerId: string; model: string | null }
export type VisionEndpoint = ModelEndpoint;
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
const PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const KEYS = new Set(["v", "source", "profile", "endpoint", "confirmBeforeSending", "splitLarge"]);

export class VisionSettingsError extends EndpointSettingsError { override name = "VisionSettingsError"; }

export const visionDirectory = (stateDir: string): string => join(stateDir, "vision");
export const visionSettingsPath = (stateDir: string): string => join(visionDirectory(stateDir), "settings.json");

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

/** The full settings from a stored or submitted object; unknown keys are refused. */
export function normalizeVisionSettings(value: unknown, base: Readonly<VisionSettings> = DEFAULT_VISION_SETTINGS): VisionSettings {
  if (!isDict(value)) throw new VisionSettingsError("settings must be an object");
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new VisionSettingsError(`unknown setting ${key}`);
  const merged = { ...base, ...value } as Record<string, unknown>;
  for (const key of ["confirmBeforeSending", "splitLarge"] as const) if (typeof merged[key] !== "boolean") throw new VisionSettingsError(`${key} must be true or false`);
  if (merged.source !== "profile" && merged.source !== "endpoint") throw new VisionSettingsError("source must be profile or endpoint");
  return { v: 1, source: merged.source, profile: selection(merged.profile), endpoint: normalizeEndpoint(merged.endpoint, protocolIds("chat")),
    confirmBeforeSending: merged.confirmBeforeSending as boolean, splitLarge: merged.splitLarge as boolean };
}

/** Stored settings; a missing file is the defaults. A damaged file gives way to its last good copy; a link is refused. */
export function readVisionSettings(stateDir: string): VisionSettings {
  return guardedSettings(stateDir, "vision/settings.json", KEYS, normalizeVisionSettings) ?? { ...DEFAULT_VISION_SETTINGS };
}

/** Unreadable settings mean "off, and ask": a damaged file never sends an image. */
export function safeVisionSettings(stateDir: string): VisionSettings {
  try { return readVisionSettings(stateDir); } catch { return { ...DEFAULT_VISION_SETTINGS }; }
}

/** The endpoint's key, only for the address it was entered for. */
export const visionKey = (stateDir: string, baseUrl: string): string => endpointKey(visionDirectory(stateDir), baseUrl);

/** Merge a submitted patch into the stored settings and write them atomically. `apiKey` (text, or null to remove it) is stored apart. */
export function writeVisionSettings(stateDir: string, patch: unknown): VisionSettings {
  if (!isDict(patch)) throw new VisionSettingsError("settings must be an object");
  const { apiKey, ...rest } = patch;
  checkEndpointKey(apiKey);
  let current: VisionSettings;
  // A damaged file must not lock the page: saving starts from the defaults.
  try { current = readVisionSettings(stateDir); } catch (error) { if (!(error instanceof EndpointSettingsError || error instanceof SyntaxError || (error as Error).name === "JSONDecodeError")) throw error; current = { ...DEFAULT_VISION_SETTINGS }; }
  const next = normalizeVisionSettings(rest, current);
  saveEndpointKey(visionDirectory(stateDir), next.endpoint, apiKey);
  writeSettingsFile(visionDirectory(stateDir), visionSettingsPath(stateDir), next);
  return next;
}

/** What the settings page may see: never the key, only whether one is stored for this address. */
export function publicVisionSettings(stateDir: string, settings = readVisionSettings(stateDir)): Omit<VisionSettings, "endpoint"> & { endpoint: (VisionEndpoint & { hasKey: boolean }) | null } {
  return { ...settings, endpoint: publicEndpoint(visionDirectory(stateDir), settings.endpoint) };
}
