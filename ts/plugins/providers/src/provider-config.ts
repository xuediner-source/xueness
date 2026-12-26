/** Resolve saved credentials only after the server has selected an authorized profile. */
import { PyValueError } from "@xueness/contracts";
import { AnthropicMessages, httpReach, OpenAICompatible, ProviderConfigError, pyUrlSplit, resolveRuntimeOptions, type ChatProvider, type ConfigProblem } from "@xueness/providers";
import { ProfileStore, REASONING_LEVELS, reasoningLevels, type Dict } from "./profile-store.ts";
import { effectiveDefault } from "./default-selection.ts";

export const CONFIGURATION_GUIDANCE = "Configure a model with `xueness providers save ID --base-url URL --model MODEL --key-env ENV`, or set XUENESS_API_BASE, XUENESS_MODEL, and XUENESS_API_KEY (Anthropic also accepts ANTHROPIC_API_KEY with XUENESS_PROVIDER=anthropic).";
export function configurationError(error: unknown): string {
  let detail = (error instanceof Error ? error.message : String(error)).trim() || "model provider is not configured";
  if (detail.includes(CONFIGURATION_GUIDANCE)) return detail;
  if (detail.includes("XUENESS_MODEL and XUENESS_API_KEY must be set") || detail.includes("ANTHROPIC_API_KEY and XUENESS_MODEL must be set")) detail = "no model provider is configured";
  return `${detail}. ${CONFIGURATION_GUIDANCE}`;
}
export function validateEffort(model: unknown, configured: unknown, effort: unknown, base: unknown): void {
  if (effort === undefined || effort === null) return;
  if (typeof effort !== "string" || !REASONING_LEVELS.includes(effort)) throw new PyValueError("invalid reasoning effort");
  if (!reasoningLevels(model, base, configured).includes(effort)) throw new PyValueError("selected model does not declare support for reasoning effort " + effort);
}
export interface Selection { providerId?: string | null; model?: string | null; reasoningEffort?: string | null; runtimeProfile?: string | null; }
/** A saved profile's adapter, or another provider plugin's host-owned adapter. */
export type ResolvedProvider = OpenAICompatible | AnthropicMessages | ChatProvider;
export function resolveSavedProvider(store: ProfileStore, selection: Selection = {}): ResolvedProvider {
  if (selection.providerId == null && selection.model == null && selection.reasoningEffort == null) {
    const usual = effectiveDefault(store);
    selection = { ...selection, providerId: usual.providerId as string | null, model: usual.model as string | null, reasoningEffort: usual.reasoningEffort as string | null };
  }
  const { providerId, model, reasoningEffort, runtimeProfile } = selection;
  if (!providerId) {
    const protocol = (process.env.XUENESS_PROVIDER ?? "").trim().toLowerCase();
    if (!["", "openai", "anthropic"].includes(protocol)) throw new PyValueError("unsupported model provider; configure an OpenAI-compatible or Anthropic provider");
    if (protocol === "anthropic") {
      if (reasoningEffort) throw new PyValueError("Anthropic provider does not declare reasoning-effort support");
      return new AnthropicMessages({ model: model ?? undefined });
    }
    validateEffort(model ?? process.env.XUENESS_MODEL, null, reasoningEffort, process.env.XUENESS_API_BASE);
    return new OpenAICompatible({ model, reasoningEffort, runtimeProfile: runtimeProfile ?? "standard" });
  }
  const record = store.read(providerId);
  if (!record) {
    const external = store.external ? store.record(providerId) : null;
    if (external && store.external) return store.external.resolve(external, { model, reasoningEffort, runtimeProfile });
    throw new PyValueError("provider profile not found");
  }
  const provider = providerFromRecord(record, { model, reasoningEffort, runtimeProfile });
  // A local server that rejects the usage field is remembered with the profile, so the probe is not repeated after a restart.
  // An explicit `compatibility.streamUsage` always wins, and saving the profile again forgets what was learned.
  if (provider instanceof OpenAICompatible) provider.onStreamUsage = (state) => {
    if (state !== "rejected") return;
    try { const current = store.read(providerId); if (current && current._streamUsageRejected !== true) { current._streamUsageRejected = true; store.write(providerId, current); } } catch { /* Learning is best effort. */ }
  };
  // The lightweight budget's settled token calibration is kept with the profile the same way, so the first
  // requests after a restart do not budget at the raw estimate (about twice the real count). Saving the
  // profile again forgets it.
  Object.assign(provider, {
    learnedBudgetFactors: budgetFactors(record._budgetCalibration),
    onBudgetCalibration: (key: string, factor: number) => {
      try {
        const current = store.read(providerId);
        if (!current) return;
        const factors = budgetFactors(current._budgetCalibration);
        delete factors[key];
        factors[key] = Math.round(factor * 10_000) / 10_000;
        current._budgetCalibration = Object.fromEntries(Object.entries(factors).slice(-MAX_BUDGET_FACTORS));
        store.write(providerId, current);
      } catch { /* Learning is best effort. */ }
    },
  });
  return provider;
}
/** One profile can serve several models and tool modes; keep the most recent few. */
const MAX_BUDGET_FACTORS = 8;
function budgetFactors(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => /^[0-9a-f]{64}$/.test(entry[0]) && typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0.5 && entry[1] <= 8));
}
export function providerFromRecord(record: Dict, selection: Selection = {}): OpenAICompatible | AnthropicMessages {
  const protocol = String(record.protocol ?? "openai");
  const options = resolveRuntimeOptions(selection.runtimeProfile ? { ...record, runtimeProfile: selection.runtimeProfile } : record, protocol);
  const url = pyUrlSplit(String(record.baseUrl ?? ""));
  const reach = url.scheme === "http" ? httpReach(url.hostname) : null;
  const savedLoopback = record.allowLoopbackHttp === true && reach === "computer", allowLanHttp = record.allowLanHttp === true && reach === "network";
  const lightweight = record.runtimeProfile === "lightweight" || options.runtime_profile === "lightweight";
  const local = lightweight || savedLoopback;
  const capabilities = record.capabilities;
  if (capabilities !== undefined && (!Array.isArray(capabilities) || capabilities.some((v) => !["image", "pdf", "video"].includes(v)))) throw new PyValueError("provider profile has invalid model capabilities");
  const levels = record.reasoningLevels;
  if (levels !== undefined && (!Array.isArray(levels) || levels.some((v) => !REASONING_LEVELS.includes(v)) || new Set(levels).size !== levels.length)) throw new PyValueError("provider profile has invalid reasoning capabilities");
  const base = String(record.baseUrl ?? "");
  const model = selection.model || String(record.model ?? "");
  const key = typeof record.apiKey === "string" ? record.apiKey : "";
  if (protocol === "anthropic") {
    if (levels !== undefined) throw new PyValueError("Anthropic provider cannot declare reasoning levels");
    if (selection.reasoningEffort) throw new PyValueError("Anthropic provider does not declare reasoning-effort support");
    const provider = new AnthropicMessages({ base, model, key, capabilities: capabilities as string[] | undefined, maxTokens: options.max_output_tokens ?? 4096, allowLoopbackHttp: local ? true : null, allowLanHttp });
    Object.assign(provider, { runtimeProfile: options.runtime_profile, contextWindow: options.context_window, maxOutputTokens: options.max_output_tokens, toolCalling: options.tool_calling, compatibility: options.compatibility, lightweightOptions: options.lightweight_options });
    return provider;
  }
  if (protocol !== "openai") throw new PyValueError("provider profile uses an unsupported protocol");
  validateEffort(model, levels, selection.reasoningEffort, base);
  return new OpenAICompatible({ streamUsageRejected: record._streamUsageRejected === true, base, model, key, capabilities: capabilities as string[] | undefined, reasoningEffort: selection.reasoningEffort, runtimeProfile: options.runtime_profile, contextWindow: options.context_window, maxOutputTokens: options.max_output_tokens, toolCalling: options.tool_calling, compatibility: options.compatibility, lightweightOptions: options.lightweight_options, allowLoopbackHttp: local ? true : null, allowLanHttp, allowEmptyKey: lightweight ? true : null });
}
/** Why a saved profile can not be used as it is, for the person who chose it; null when it can. */
export function profileProblem(record: Dict): ConfigProblem | "other" | null {
  try { providerFromRecord(record); return null; } catch (error) { return error instanceof ProviderConfigError && error.problem ? error.problem : "other"; }
}
