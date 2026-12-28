/** Which models a service has, by its protocol: where to ask, and what the answer says. Names are strangers' text. */
import { PyValueError, isDict, pyLen } from "@xueness/contracts";
import { hostOf, keyHeader } from "./model-service.ts";
import { anthropicMessagesUrl, modelsDiscoveryUrl } from "./openai-responses.ts";
import { geminiBase } from "./wire-gemini.ts";
import { ollamaRoot } from "./wire-ollama.ts";

type Dict = Record<string, unknown>;
export interface ListTarget { base: string; key: string }
export interface ListRequest { url: string; headers: Record<string, string>; /** The list is still useful without this part. */ optional?: true }
/** `note`: a few words that tell models apart, such as their size. */
export interface ListedModel { id: string; note?: string; created?: number; ownedBy?: string }
export interface ModelList { requests(target: ListTarget): ListRequest[]; read(payload: unknown): ListedModel[] }

const MOST = 1000, bearer = (key: string): Record<string, string> => keyHeader("Authorization", key, "Bearer ");
const rows = (payload: unknown, ...keys: string[]): Dict[] => {
  const found = Array.isArray(payload) ? payload : isDict(payload) ? keys.map((key) => payload[key]).find(Array.isArray) : undefined;
  if (!found) throw new PyValueError("invalid model list response");
  return found.filter(isDict);
};
const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const note = (...parts: unknown[]): { note?: string } => { const said = parts.map(text).filter(Boolean).join(" · "); return said ? { note: said.slice(0, 120) } : {}; };

/** Usable names only, each once, and none that carries the key. */
export function tidyModels(models: readonly ListedModel[], key: string): ListedModel[] {
  const seen = new Set<string>(), clean = (value: string | undefined, limit: number): boolean => !!value && value === value.trim() && pyLen(value) <= limit && !/[\x00-\x1f\x7f]/u.test(value) && !(key && value.includes(key));
  return models.filter(({ id }) => clean(id, 256) && !seen.has(id) && seen.add(id)).slice(0, MOST).map(({ id, note: said, created, ownedBy }) => ({ id, ...(clean(said, 128) ? { note: said } : {}), ...(typeof created === "number" && Number.isSafeInteger(created) && created >= 0 ? { created } : {}), ...(clean(ownedBy, 128) ? { ownedBy } : {}) }));
}

export const openAiModels: ModelList = {
  requests: ({ base, key }) => [{ url: modelsDiscoveryUrl(base.replace(/\/audio\/transcriptions\/?$/u, "")), headers: bearer(key) }],
  read: (payload) => rows(payload, "data").map((row) => ({ id: text(row.id), ...(typeof row.created === "number" ? { created: row.created } : {}), ...(text(row.owned_by) ? { ownedBy: text(row.owned_by) } : {}) })),
};
export const anthropicModels: ModelList = {
  requests: ({ base, key }) => [{ url: `${anthropicMessagesUrl(base).replace(/\/messages$/u, "")}/models?limit=1000`, headers: { ...keyHeader("x-api-key", key), "anthropic-version": "2023-06-01" } }],
  read: (payload) => rows(payload, "data").map((row) => ({ id: text(row.id), ...note(text(row.display_name) === text(row.id) ? "" : row.display_name) })),
};
const size = (tokens: unknown): string => typeof tokens === "number" && tokens > 0 ? `${Math.round(tokens / 1000)}K` : "";
const gemini = (payload: unknown, fits: (row: Dict) => boolean): ListedModel[] => rows(payload, "models", "publisherModels").filter(fits).map((row) => ({ id: text(row.name).replace(/^.*models\//u, ""), ...note(row.displayName, size(row.inputTokenLimit)) }));
const draws = (row: Dict): boolean => Array.isArray(row.supportedGenerationMethods) && !row.supportedGenerationMethods.includes("generateContent");
export const geminiModels: ModelList = {
  requests: ({ base, key }) => [{ url: `${geminiBase(base)}/models?pageSize=1000`, headers: keyHeader("x-goog-api-key", key) }],
  read: (payload) => gemini(payload, (row) => !draws(row)),
};
export const ollamaModels: ModelList = {
  requests: ({ base, key }) => [{ url: `${ollamaRoot(base)}/api/tags`, headers: bearer(key) }],
  read: (payload) => rows(payload, "models").map((row) => { const details = isDict(row.details) ? row.details : {}; return { id: text(row.model) || text(row.name), ...note(details.parameter_size, details.quantization_level) }; }),
};
/** Models are listed by another host of the same region; those only offered through a profile are named by the profile. */
export const bedrockModels: ModelList = {
  requests: ({ base, key }) => { const root = base.replace(/\/+$/u, "").replace("://bedrock-runtime.", "://bedrock.").replace(/\/model$/u, ""); return [{ url: `${root}/inference-profiles?maxResults=1000`, headers: bearer(key), optional: true }, { url: `${root}/foundation-models?byOutputModality=TEXT`, headers: bearer(key) }]; },
  read: (payload) => isDict(payload) && Array.isArray(payload.inferenceProfileSummaries)
    ? payload.inferenceProfileSummaries.filter(isDict).filter((row) => row.status !== "INACTIVE").map((row) => ({ id: text(row.inferenceProfileId), ...note(row.inferenceProfileName) }))
    : rows(payload, "modelSummaries").filter((row) => !Array.isArray(row.inferenceTypesSupported) || row.inferenceTypesSupported.includes("ON_DEMAND")).map((row) => ({ id: text(row.modelId), ...note(row.providerName, row.modelName) })),
};
export const deepgramModels: ModelList = {
  requests: ({ base, key }) => [{ url: `${/^https?:\/\/[^/]+$/u.test(base) ? `${base}/v1` : base.replace(/\/listen$/u, "")}/models`, headers: keyHeader("Authorization", key, "Token ") }],
  read: (payload) => rows(payload, "stt").map((row) => ({ id: text(row.canonical_name) || text(row.name), ...note(Array.isArray(row.languages) ? row.languages.filter((item) => typeof item === "string").slice(0, 8).join(" ") : "") })),
};
/** Decision services list their models in the OpenAI form, in a form of their own, or among everything else a host has. */
export const serviceModels: ModelList = {
  requests: ({ base, key }) => {
    if (/(?:^|\.)googleapis\.com$/u.test(hostOf(base))) return [{ url: `${geminiBase(base.replace(/\/decisions$/u, ""))}/models?pageSize=1000`, headers: keyHeader("x-goog-api-key", key) }];
    const root = base.replace(/\/systemone$/u, "");
    return [{ url: `${/^https?:\/\/[^/]+$/u.test(root) ? `${root}/v1` : root}/models`, headers: bearer(key) }];
  },
  read: (payload) => {
    const found = rows(payload, "data", "models").map((row) => ({ id: (text(row.id) || text(row.name) || text(row.model)).replace(/^models\//u, ""), ...note(text(row.description).slice(0, 80)) })), known = found.filter(({ id }) => /decision|jev|mobius|nimble|clef|tev\d|laya|vela/iu.test(id));
    return known.length ? known : found;
  },
};
