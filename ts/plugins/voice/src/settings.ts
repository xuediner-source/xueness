/**
 * Live voice settings, `<state>/voice/settings.json`: the service that turns speech into text. Nothing is recorded or sent
 * before one is entered here and the person switches the microphone on in the page. The key is kept apart in
 * `endpoint-key.json`, bound to the address it was entered for, and never shown again.
 */
import { join } from "node:path";
import { isDict } from "@xueness/contracts";
import { checkEndpointKey, endpointKey, EndpointSettingsError, guardedSettings, normalizeBaseUrl, publicEndpoint, saveEndpointKey, writeSettingsFile, type ModelEndpoint } from "@xueness/sessions";

/** Languages a service can be told; without one it finds out by itself. */
export const LANGUAGES = ["auto", "zh", "en", "ms", "ta", "ja", "ko", "yue", "fr", "de", "es", "pt", "ru", "id", "th", "vi"] as const;
export type Language = (typeof LANGUAGES)[number];
export interface VoiceSettings {
  v: 1;
  /** Speaks the OpenAI transcription interface: `<address>/audio/transcriptions`. */
  endpoint: ModelEndpoint | null;
  language: Language;
  /** Show the words while they are still being spoken; that asks the service about once a second. */
  partial: boolean;
}
export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({ v: 1, endpoint: null, language: "auto", partial: true });
const KEYS = new Set(["v", "endpoint", "language", "partial"]);

export class VoiceSettingsError extends EndpointSettingsError { override name = "VoiceSettingsError"; }
export const voiceDirectory = (stateDir: string): string => join(stateDir, "voice");
const settingsPath = (stateDir: string): string => join(voiceDirectory(stateDir), "settings.json");

function endpointOf(value: unknown): ModelEndpoint | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new VoiceSettingsError("endpoint must be an object or null");
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 200) throw new VoiceSettingsError("请填写模型名。");
  // The whole request address is understood too.
  return { protocol: "openai", baseUrl: normalizeBaseUrl(typeof value.baseUrl === "string" ? value.baseUrl.trim().replace(/\/audio\/transcriptions\/?$/u, "") : value.baseUrl), model: value.model.trim() };
}
export function normalizeVoiceSettings(value: unknown, base: Readonly<VoiceSettings> = DEFAULT_VOICE_SETTINGS): VoiceSettings {
  if (!isDict(value)) throw new VoiceSettingsError("settings must be an object");
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new VoiceSettingsError(`unknown setting ${key}`);
  const merged = { ...base, ...value } as Record<string, unknown>;
  if (typeof merged.partial !== "boolean") throw new VoiceSettingsError("partial must be true or false");
  if (!(LANGUAGES as readonly unknown[]).includes(merged.language)) throw new VoiceSettingsError("language is not one of the known ones");
  return { v: 1, endpoint: endpointOf(merged.endpoint), language: merged.language as Language, partial: merged.partial };
}
/** A damaged file gives way to its last good copy; a missing one is the defaults. */
export function readVoiceSettings(stateDir: string): VoiceSettings { return guardedSettings(stateDir, "voice/settings.json", KEYS, normalizeVoiceSettings) ?? { ...DEFAULT_VOICE_SETTINGS }; }
/** The service's key, only for the address it was entered for. */
export const voiceKey = (stateDir: string, baseUrl: string): string => endpointKey(voiceDirectory(stateDir), baseUrl);

/** Merges a submitted patch into the stored settings. `apiKey` (text, or null to remove it) is stored apart. */
export function writeVoiceSettings(stateDir: string, patch: unknown): VoiceSettings {
  if (!isDict(patch)) throw new VoiceSettingsError("settings must be an object");
  const { apiKey, ...rest } = patch;
  checkEndpointKey(apiKey);
  let current: VoiceSettings;
  // A damaged file must not lock the page: saving starts from the defaults.
  try { current = readVoiceSettings(stateDir); } catch (error) { if (!(error instanceof EndpointSettingsError || error instanceof SyntaxError || (error as Error).name === "JSONDecodeError")) throw error; current = { ...DEFAULT_VOICE_SETTINGS }; }
  const next = normalizeVoiceSettings(rest, current);
  saveEndpointKey(voiceDirectory(stateDir), next.endpoint, apiKey);
  writeSettingsFile(voiceDirectory(stateDir), settingsPath(stateDir), next);
  return next;
}
/** What the page may see: never the key, only whether one is stored for this address. */
export function publicVoiceSettings(stateDir: string, settings = readVoiceSettings(stateDir)): Omit<VoiceSettings, "endpoint"> & { endpoint: (ModelEndpoint & { hasKey: boolean }) | null } {
  return { ...settings, endpoint: publicEndpoint(voiceDirectory(stateDir), settings.endpoint) };
}
