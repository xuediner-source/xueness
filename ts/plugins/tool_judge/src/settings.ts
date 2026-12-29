/**
 * Judge settings, `<state>/tool_judge/settings.json`.
 *
 * The judge is inert until a model is chosen: one Xueness already knows (`profile`), or the user's own
 * address, key and model name (`endpoint`; the key is kept apart, see model-endpoint.ts). Verdicts only
 * advise by default (owner decision, 2026-11-14): `applyRepairs` lets a repair
 * rewrite the call's arguments, `applyRejects` lets a reject stop a call once.
 */
import { join } from "node:path";
import { isDict } from "@xueness/contracts";
import { protocolIds } from "@xueness/providers";
import { checkEndpointKey, EndpointSettingsError, guardedSettings, normalizeEndpoint, publicEndpoint, saveEndpointKey, writeSettingsFile, type ModelEndpoint } from "@xueness/sessions";

export interface JudgeSelection { providerId: string; model: string | null }
/** What judges: a model from the model settings, or the user's own endpoint. */
export type JudgeTarget = JudgeSelection | ModelEndpoint;
export interface JudgeSettings {
  v: 1;
  source: "profile" | "endpoint";
  /** The saved or plugin-supplied model that judges; null with source "profile" keeps the judge off. */
  profile: JudgeSelection | null;
  endpoint: ModelEndpoint | null;
  preflightEnabled: boolean;
  applyRepairs: boolean;
  applyRejects: boolean;
  timeoutMs: number;
  /** A model that thinks first spends part of this before the verdict: at 512 one never got to it, at 1024 two of twenty did not either (2026-12-29). It is a limit, not what a verdict costs. */
  maxOutputTokens: number;
}
export const DEFAULT_JUDGE_SETTINGS: Readonly<JudgeSettings> = Object.freeze({ v: 1, source: "profile", profile: null, endpoint: null, preflightEnabled: true, applyRepairs: false, applyRejects: false, timeoutMs: 10_000, maxOutputTokens: 2_048 });
export const TIMEOUT_RANGE = [1_000, 60_000] as const;
export const OUTPUT_RANGE = [128, 4_096] as const;
const PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const KEYS = new Set(["v", "source", "profile", "endpoint", "preflightEnabled", "applyRepairs", "applyRejects", "timeoutMs", "maxOutputTokens"]);

export class JudgeSettingsError extends EndpointSettingsError { override name = "JudgeSettingsError"; }

export const judgeDirectory = (stateDir: string): string => join(stateDir, "tool_judge");
export const settingsPath = (stateDir: string): string => join(judgeDirectory(stateDir), "settings.json");

export function judgeTarget(settings: Pick<JudgeSettings, "source" | "profile" | "endpoint">): JudgeTarget | null {
  return settings.source === "endpoint" ? settings.endpoint : settings.profile;
}
export const isEndpoint = (target: JudgeTarget): target is ModelEndpoint => "baseUrl" in target;
/** The name a target has in the statistics. */
export function targetLabel(target: JudgeTarget): string {
  return isEndpoint(target) ? `${target.model} @ ${new URL(target.baseUrl).host}` : `${target.providerId}${target.model ? `:${target.model}` : ""}`;
}

function integer(value: unknown, field: string, [low, high]: readonly [number, number]): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) throw new JudgeSettingsError(`${field} must be an integer from ${low} to ${high}`);
  return value;
}

/** A profile selection, or null. Model text is bounded; an empty model means the profile's own model. */
export function normalizeSelection(value: unknown): JudgeSelection | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new JudgeSettingsError("profile must be an object or null");
  const providerId = value.providerId ?? value.provider_id;
  if (typeof providerId !== "string" || !PROFILE_ID.test(providerId)) throw new JudgeSettingsError("profile.providerId must be a saved profile id");
  const model = value.model ?? null;
  if (model !== null && (typeof model !== "string" || model.length > 200)) throw new JudgeSettingsError("profile.model must be text of at most 200 characters");
  return { providerId, model: typeof model === "string" && model.trim() ? model.trim() : null };
}

/** The full settings from a stored or submitted object; unknown keys are refused. */
export function normalizeSettings(value: unknown, base: Readonly<JudgeSettings> = DEFAULT_JUDGE_SETTINGS): JudgeSettings {
  if (!isDict(value)) throw new JudgeSettingsError("settings must be an object");
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new JudgeSettingsError(`unknown setting ${key}`);
  const pick = <T>(key: keyof JudgeSettings): T => (Object.hasOwn(value, key) ? value[key] : base[key]) as T;
  for (const key of ["preflightEnabled", "applyRepairs", "applyRejects"] as const) if (typeof pick(key) !== "boolean") throw new JudgeSettingsError(`${key} must be true or false`);
  const source = pick<unknown>("source");
  if (source !== "profile" && source !== "endpoint") throw new JudgeSettingsError("source must be profile or endpoint");
  return {
    v: 1,
    source,
    profile: normalizeSelection(pick("profile")),
    endpoint: normalizeEndpoint(pick("endpoint"), protocolIds("chat", "decision")),
    preflightEnabled: pick<boolean>("preflightEnabled"),
    applyRepairs: pick<boolean>("applyRepairs"),
    applyRejects: pick<boolean>("applyRejects"),
    timeoutMs: integer(pick("timeoutMs"), "timeoutMs", TIMEOUT_RANGE),
    maxOutputTokens: integer(pick("maxOutputTokens"), "maxOutputTokens", OUTPUT_RANGE),
  };
}

/** Stored settings; a missing file is the defaults. A damaged file gives way to its last good copy; a link is refused. */
export function readJudgeSettings(stateDir: string): JudgeSettings {
  return guardedSettings(stateDir, "tool_judge/settings.json", KEYS, normalizeSettings) ?? { ...DEFAULT_JUDGE_SETTINGS };
}

/** Merge a submitted patch into the stored settings and write them atomically. `apiKey` (text, or null to remove it) is stored apart. */
export function writeJudgeSettings(stateDir: string, patch: unknown): JudgeSettings {
  if (!isDict(patch)) throw new JudgeSettingsError("settings must be an object");
  const { apiKey, ...rest } = patch;
  checkEndpointKey(apiKey);
  const next = normalizeSettings(rest, readJudgeSettings(stateDir));
  saveEndpointKey(judgeDirectory(stateDir), next.endpoint, apiKey);
  writeSettingsFile(judgeDirectory(stateDir), settingsPath(stateDir), next);
  return next;
}

/** What the settings page may see: never the key, only whether one is stored for this address. */
export function publicJudgeSettings(stateDir: string, settings = readJudgeSettings(stateDir)): Omit<JudgeSettings, "endpoint"> & { endpoint: (ModelEndpoint & { hasKey: boolean }) | null } {
  return { ...settings, endpoint: publicEndpoint(judgeDirectory(stateDir), settings.endpoint) };
}
