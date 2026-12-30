/**
 * Live voice settings, `<state>/voice/settings.json`: what turns speech into text. That is a transcription model from the
 * model settings (`profile`), a service typed in here (`endpoint`), or the recogniser of the Mac itself (`system`). Nothing is recorded or sent before one is chosen
 * and the person switches the microphone on in the page. The key of a service typed in is kept apart in
 * `endpoint-key.json`, bound to the address it was entered for, and never shown again.
 */
import { join } from "node:path";
import { isDict } from "@xueness/contracts";
import { protocolIds } from "@xueness/providers";
import { checkEndpointKey, endpointKey, EndpointSettingsError, guardedSettings, normalizeBaseUrl, publicEndpoint, saveEndpointKey, writeSettingsFile, type ModelEndpoint } from "@xueness/sessions";

/** Languages a service can be told; without one it finds out by itself. */
export const LANGUAGES = ["auto", "zh", "en", "ms", "ta", "ja", "ko", "yue", "fr", "de", "es", "pt", "ru", "id", "th", "vi"] as const;
export type Language = (typeof LANGUAGES)[number];
/** The first one was the only one until 0.2.13; settings from then say nothing or `openai`. */
export const VOICE_PROTOCOLS = protocolIds("transcription"), FIRST_PROTOCOL = "openai-audio";
export interface VoiceSelection { providerId: string; model: string | null }
export interface VoiceSettings {
  v: 1;
  source: "profile" | "endpoint" | "system";
  profile: VoiceSelection | null;
  endpoint: ModelEndpoint | null;
  language: Language;
  /** Show the words while they are still being spoken; that asks the service about once a second. */
  partial: boolean;
}
export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({ v: 1, source: "endpoint", profile: null, endpoint: null, language: "auto", partial: true });
const KEYS = new Set(["v", "source", "profile", "endpoint", "language", "partial"]), PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/u;

export class VoiceSettingsError extends EndpointSettingsError { override name = "VoiceSettingsError"; }
export const voiceDirectory = (stateDir: string): string => join(stateDir, "voice");
const settingsPath = (stateDir: string): string => join(voiceDirectory(stateDir), "settings.json");

function endpointOf(value: unknown): ModelEndpoint | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new VoiceSettingsError("endpoint must be an object or null");
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 200) throw new VoiceSettingsError("请填写模型名。");
  const protocol = value.protocol === undefined || value.protocol === "openai" ? FIRST_PROTOCOL : value.protocol;
  if (typeof protocol !== "string" || !VOICE_PROTOCOLS.includes(protocol)) throw new VoiceSettingsError(`endpoint.protocol must be one of ${VOICE_PROTOCOLS.join(", ")}`);
  // The whole request address is understood too.
  return { protocol, baseUrl: normalizeBaseUrl(typeof value.baseUrl === "string" ? value.baseUrl.trim().replace(/\/(?:audio\/transcriptions|listen|speech-to-text)\/?$/u, "") : value.baseUrl), model: value.model.trim() };
}
function selectionOf(value: unknown): VoiceSelection | null {
  if (value === null || value === undefined) return null;
  const { providerId, model = null } = isDict(value) ? value : {};
  if (typeof providerId !== "string" || !PROFILE_ID.test(providerId) || model !== null && (typeof model !== "string" || model.length > 200)) throw new VoiceSettingsError("profile must name a saved model profile");
  return { providerId, model: typeof model === "string" && model.trim() ? model.trim() : null };
}
export function normalizeVoiceSettings(value: unknown, base: Readonly<VoiceSettings> = DEFAULT_VOICE_SETTINGS): VoiceSettings {
  if (!isDict(value)) throw new VoiceSettingsError("settings must be an object");
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new VoiceSettingsError(`unknown setting ${key}`);
  const merged = { ...base, ...value } as Record<string, unknown>;
  if (typeof merged.partial !== "boolean") throw new VoiceSettingsError("partial must be true or false");
  if (merged.source !== "profile" && merged.source !== "endpoint" && merged.source !== "system") throw new VoiceSettingsError("source must be profile, endpoint or system");
  if (!(LANGUAGES as readonly unknown[]).includes(merged.language)) throw new VoiceSettingsError("language is not one of the known ones");
  return { v: 1, source: merged.source, profile: selectionOf(merged.profile), endpoint: endpointOf(merged.endpoint), language: merged.language as Language, partial: merged.partial };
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
/** The Mac's own recogniser is used where it is there and was chosen, or where nothing else was. */
export const bySystem = ({ source, profile, endpoint }: VoiceSettings, available: boolean): boolean => available && (source === "system" || (source === "profile" ? !profile : !endpoint));
/** What the page may see: never the key, only whether one is stored for this address. `system`: this computer can recognise by itself; `used`: and does. */
export function publicVoiceSettings(stateDir: string, settings = readVoiceSettings(stateDir), available = false): Omit<VoiceSettings, "endpoint"> & { endpoint: (ModelEndpoint & { hasKey: boolean }) | null; system?: { available: true; used: boolean } } {
  return { ...settings, ...(available ? { system: { available, used: bySystem(settings, available) } } : {}), endpoint: publicEndpoint(voiceDirectory(stateDir), settings.endpoint) };
}
