import { performance } from "node:perf_hooks";
import { isDict, PyValueError, uuid4Hex } from "@xueness/contracts";
import { classifyModelFailure, OpenAICompatible, protocolOf, publicProtocols, rejectionReason, validateCompatibility, type ServiceTarget } from "@xueness/providers";
import { announceExecutionCapabilities, capabilityRows, type CapabilityFlags } from "./execution-capabilities.ts";
import { defaultSelection, loadDefault } from "./default-selection.ts";
import { providerExecutionSnapshot } from "./model-execution.ts";
import { compatibilityTest } from "./diagnostic-wire.ts";
import { probeLocalRuntime } from "./local-runtime-probe.ts";
import { configurationError, isOwnProvider, profileProblem, resolveSavedProvider, serviceFromRecord, type OwnProvider, type ResolvedProvider, type Selection } from "./provider-config.ts";
import { publicModelFailure } from "./model-status.ts";
import { ProfileStore, publicProfile, validId, type Dict, type Reply } from "./profile-store.ts";
import { listChatModels, listServiceModels, testChat, testService, type Tested } from "./service-checks.ts";
import { hasProof, optionsHash, publicCheck, requiredModes, safeError, storedCheck, TEST_MODES } from "./verification.ts";
import { createModelFitApi, MODEL_FIT_ROUTES, ownsModelFitRoute, type ModelFitOptions } from "./model-fit/http.ts";

export interface ProvidersApiOptions {
  stateDir: string;
  allowReal?: boolean;
  enabled: (id: string) => boolean;
  resolveProvider?: (id: string) => ResolvedProvider;
  /** Availability flags the front door owns (optional plugins, entitlement config). */
  capabilityFlags?: (record: Dict) => CapabilityFlags;
  now?: () => string;
  /** Test seams of the model fit check (fake Hub fetch, fixed hardware). */
  modelFit?: Omit<ModelFitOptions, "stateDir">;
}
export const PROVIDER_ROUTES = ["GET /api/providers", "POST /api/providers", "DELETE /api/providers/:id", "GET /api/providers/default", "GET /api/providers/execution", "GET /api/providers/capabilities", "GET /api/providers/protocols", "POST /api/providers/default", "POST /api/providers/test", "POST /api/providers/probe", "POST /api/providers/discover", "POST /api/providers/compatibility-test", "POST /api/providers/compatibility-adopt", ...MODEL_FIT_ROUTES];
export function ownsProviderRoute(method: string, parts: readonly string[]): boolean {
  if (ownsModelFitRoute(method, parts)) return true;
  return parts[0] === "api" && parts[1] === "providers" && (parts.length === 2 && ["GET", "POST"].includes(method) || parts.length === 3 && parts[2] !== "model-fit" && (method === "DELETE" || method === "POST" && ["default", "test", "probe", "discover", "compatibility-test", "compatibility-adopt"].includes(parts[2]!) || method === "GET" && ["default", "execution", "capabilities", "protocols"].includes(parts[2]!)));
}
export function createProvidersApi(options: ProvidersApiOptions) {
  const store = new ProfileStore(options.stateDir);
  const modelFit = createModelFitApi({ ...options.modelFit, stateDir: options.stateDir });
  const now = options.now ?? (() => new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000+00:00"));
  const allProfiles = (): Dict[] => store.listAll();
  /** With the reason a profile can not be used yet, so the page can say it where the profile is listed or saved. */
  const checked = (profile: Dict): Dict => { const record = profile.source === "subscription" ? null : store.read(String(profile.id)), problem = record && profileProblem(record); return problem ? { ...profile, problem } : profile; };
  const save = (data: unknown): Reply => { const [status, body] = store.save(data); return [status, status === 200 && isDict(body.provider) ? { ...body, provider: checked(body.provider) } : body]; };
  const resolveProvider = (id: string) => options.resolveProvider?.(id) ?? resolveSavedProvider(store, { providerId: id });
  const summary = (profile: Dict): Dict => ({ id: profile.id, name: profile.name, model: profile.model, protocol: profile.protocol ?? "openai" });
  const networkCheck = async (action: string, data: unknown): Promise<Reply> => {
    if (options.allowReal !== true) return [403, { error: "real model requests are disabled by the server" }];
    if (action === "compatibility-test") return checkCompatibility(data);
    if (!isDict(data) || Object.keys(data).join(",") !== "id") return [400, { error: "expected provider id only" }];
    if (!validId(data.id)) return [400, { error: "invalid provider id" }];
    let profile: Dict; let provider: ResolvedProvider | null = null; let service: ServiceTarget | null = null;
    const saved = store.read(data.id), spec = protocolOf(saved?.protocol);
    try {
      const raw = action === "test" ? allProfiles().find((r) => r.id === data.id) : saved;
      if (!raw) return [404, { error: "provider profile not found" }];
      if (!spec) return [400, { error: "provider profile uses an unsupported protocol" }];
      if (action === "discover" && !spec.list) return [400, { error: "this service does not list its models" }];
      profile = raw;
      if (saved && spec.kind !== "chat") service = serviceFromRecord(saved); else provider = resolveProvider(data.id);
    } catch (error) { return [400, { error: configurationError(error) }]; }
    // `getattr(provider, "test_connection")`: host adapters such as subscription providers have none.
    if (action === "test" && !service && !isOwnProvider(provider)) return [400, { error: "provider protocol does not support connection tests" }];
    const started = performance.now();
    try {
      // Recheck after resolving the saved snapshot and before starting network work.
      if (!options.enabled("providers")) return [403, { error: "plugin disabled or dependency unavailable: providers", plugin: "providers", code: "plugin_disabled" }];
      if (action === "discover") {
        if (!service && !isOwnProvider(provider)) return [400, { error: "provider protocol does not support model discovery" }];
        return [200, { ok: true, provider: summary(profile), models: service ? await listServiceModels(spec, service) : await listChatModels(spec, provider as OwnProvider) }];
      }
      if (action === "probe") {
        // Management endpoints of a loopback server only; an online or non-OpenAI profile answers `local: false` without a request.
        return [200, { ok: true, provider: summary(profile), ...(provider instanceof OpenAICompatible ? await probeLocalRuntime(provider) : { local: false, runtime: null, findings: [], suggestion: {} }) }];
      }
      const tested: Tested = service ? await testService(service) : await testChat(provider as OwnProvider);
      return [200, { ok: true, provider: summary(profile), latencyMs: Math.max(0, Math.floor(performance.now() - started)), ...tested }];
    } catch (error) {
      // The same words as for a failed run; the short `error` stays for callers that match it.
      const failure = classifyModelFailure(error), facts = { ...failure, errorCode: failure.code, providerErrorCode: failure.providerCode, serviceReason: rejectionReason(error), terminal: true };
      const told = publicModelFailure(facts);
      return [502, { error: action === "discover" ? "provider model discovery failed (details suppressed)" : "provider connection failed (details suppressed)", code: "model_request_failed", ...told ? { messageZh: told.messageZh, message: told.message } : {} }];
    }
  };
  const checkCompatibility = async (data: unknown): Promise<Reply> => {
    if (!isDict(data) || Object.keys(data).some((k) => !["id", "mode", "compatibility"].includes(k))) return [400, { error: "expected provider id, test mode and optional compatibility object" }];
    if (!Object.hasOwn(data, "id") || !Object.hasOwn(data, "mode")) return [400, { error: "provider id and test mode are required" }];
    if (!validId(data.id)) return [400, { error: "invalid provider id" }];
    if (typeof data.mode !== "string" || !TEST_MODES.has(data.mode)) return [400, { error: "unsupported provider compatibility test mode" }];
    const id = data.id, mode = data.mode;
    let compatibility: Dict | null = null;
    if (Object.hasOwn(data, "compatibility")) { try { compatibility = validateCompatibility(data.compatibility); } catch (error) { return [400, { error: (error as Error).message }]; } }
    let record: Dict; let provider: ResolvedProvider;
    try {
      const raw = store.read(id);
      if (!raw) return [404, { error: "provider profile not found" }];
      record = raw;
      if ((record.protocol ?? "openai") !== "openai") return [400, { error: "compatibility diagnostics require an OpenAI-compatible profile" }];
      if (typeof record._profileRevision !== "string" || !/^[0-9a-f]{32}$/.test(record._profileRevision)) { record._profileRevision = uuid4Hex(); store.write(id, record); }
      compatibility ??= validateCompatibility(record.compatibility ?? {});
      provider = resolveProvider(id);
    } catch (error) { return [400, { error: configurationError(error) }]; }
    if (mode.startsWith("json_") && provider.runtimeProfile !== "lightweight") return [400, { error: "JSON tool-call diagnostics require a lightweight profile" }];
    if (!(provider instanceof OpenAICompatible)) return [400, { error: "provider protocol does not support compatibility diagnostics" }];
    if (!options.enabled("providers")) return [403, { error: "plugin disabled or dependency unavailable: providers", plugin: "providers", code: "plugin_disabled" }];
    const hash = optionsHash(compatibility), revision = record._profileRevision, started = performance.now();
    const result = await compatibilityTest(provider, mode, compatibility);
    const d = result.details;
    const count = isDict(d) ? d.requestCount : null;
    if (typeof result.ok !== "boolean" || !isDict(d) || d.mode !== mode || typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > (mode.endsWith("roundtrip") ? 2 : 1)) return [502, { error: "invalid provider compatibility result" }];
    if (result.ok && !hasProof(mode, result)) return [502, { error: "provider compatibility result did not contain the required proof" }];
    const at = now(); const error = result.error !== undefined && result.error !== null ? safeError(result.error) : null;
    let updated: Dict;
    try {
      const current = store.read(id);
      if (!current || current._profileRevision !== revision) return [409, { error: "provider profile changed during diagnostics; rerun the check" }];
      const diagnostics = isDict(current._compatibilityDiagnostics) ? current._compatibilityDiagnostics : {};
      const prior = diagnostics[hash];
      const group: Dict = isDict(prior) && prior.profileRevision === revision && optionsHash(prior.compatibility) === hash ? prior : { profileRevision: revision, compatibility: { ...compatibility }, checks: {} };
      const checks = isDict(group.checks) ? group.checks : {};
      checks[mode] = storedCheck(mode, { ...result, ...(error ? { error } : {}) }, at);
      group.checks = checks; group.updatedAt = at; diagnostics[hash] = group;
      const oldest = Object.entries(diagnostics).sort((a, b) => String(isDict(a[1]) ? a[1].updatedAt ?? "" : "").localeCompare(String(isDict(b[1]) ? b[1].updatedAt ?? "" : "")));
      for (const [key] of oldest.slice(0, Math.max(0, oldest.length - 8))) delete diagnostics[key];
      current._compatibilityDiagnostics = diagnostics; store.write(id, current); updated = publicProfile(current);
    } catch { return [500, { error: "could not persist compatibility diagnostic metadata" }]; }
    const latencyMs = Math.max(0, Math.floor(performance.now() - started));
    const safe = publicCheck(mode, { ok: result.ok, error, requestCount: count, latencyMs, httpStatus: d.httpStatus, failedStep: d.failedStep, details: d }) ?? { mode, ok: result.ok, requestCount: count };
    return [200, { ...safe, provider: { ...summary(record), protocol: "openai" }, latencyMs, optionsHash: hash, testedAt: at, providerCompatibilityDiagnostics: updated.compatibilityDiagnostics ?? [] }];
  };
  const adopt = (data: unknown): Reply => {
    if (!isDict(data) || Object.keys(data).sort().join(",") !== "id,optionsHash") return [400, { error: "expected provider id and verified options hash" }];
    if (!validId(data.id) || typeof data.optionsHash !== "string" || !/^[0-9a-f]{64}$/.test(data.optionsHash)) return [400, { error: "invalid provider id or options hash" }];
    const record = store.read(data.id);
    if (!record) return [404, { error: "provider profile not found" }];
    if ((record.protocol ?? "openai") !== "openai") return [400, { error: "compatibility diagnostics require an OpenAI-compatible profile" }];
    const diagnostics = record._compatibilityDiagnostics;
    const group = isDict(diagnostics) ? diagnostics[data.optionsHash] : null;
    if (typeof record._profileRevision !== "string" || !isDict(group) || group.profileRevision !== record._profileRevision) return [409, { error: "verified diagnostics are stale or unavailable; rerun the checks" }];
    let candidate: Dict;
    try { candidate = validateCompatibility(group.compatibility); } catch { return [409, { error: "verified compatibility options are invalid; rerun the checks" }]; }
    if (optionsHash(candidate) !== data.optionsHash) return [409, { error: "verified compatibility options changed; rerun the checks" }];
    const checks = group.checks;
    const required = requiredModes(record);
    if (!isDict(checks) || required.some((mode) => !isDict(checks[mode]) || checks[mode].ok !== true)) return [409, { error: "all required compatibility checks must pass before adoption" }];
    const at = now(), revision = uuid4Hex();
    group.profileRevision = revision; group.updatedAt = at; record._profileRevision = revision; record.compatibility = candidate;
    record._compatibilityVerification = { profileRevision: revision, optionsHash: data.optionsHash, verifiedAt: at, checks: required.map((mode) => ({ ...checks[mode] as Dict, mode })) };
    try { store.write(data.id, record); return [200, { provider: publicProfile(record) }]; } catch { return [500, { error: "could not save verified compatibility options" }]; }
  };
  return {
    store, routes: PROVIDER_ROUTES, owns: ownsProviderRoute,
    resolve(selection: Selection = {}): ResolvedProvider {
      if (!options.enabled("providers")) throw new PyValueError("plugin disabled: providers");
      return resolveSavedProvider(store, selection);
    },
    async dispatch(method: string, parts: string[], query: Dict, data: unknown): Promise<Reply | null> {
      if (!ownsProviderRoute(method, parts)) return null;
      if (!options.enabled("providers")) return [403, { error: "plugin disabled or dependency unavailable: providers", plugin: "providers", code: "plugin_disabled" }];
      try {
        if (ownsModelFitRoute(method, parts)) return (await modelFit.dispatch(method, parts, query, data)) as Reply | null;
        if (parts.length === 2) return method === "GET" ? [200, { providers: allProfiles().map(checked) }] : save(data);
        const action = parts[2]!;
        if (method === "GET" && action === "execution") return [200, providerExecutionSnapshot(options.stateDir)];
        if (method === "GET" && action === "protocols") return [200, { protocols: publicProtocols() }];
        if (method === "GET" && action === "capabilities") {
          // Query values arrive as string arrays (`?id=x` is `["x"]`).
          const one = (value: unknown): unknown => Array.isArray(value) ? value[0] : value;
          const id = one(query.id), mode = one(query.mode);
          const wanted = typeof id === "string" && id ? id : (loadDefault(store).providerId as string | null);
          const record = wanted ? allProfiles().find((row) => row.id === wanted) : null;
          if (!record) return [404, { error: "provider profile not found" }];
          const requested = mode === "standard" || mode === "lightweight" ? mode : null;
          const announcement = announceExecutionCapabilities(record, options.capabilityFlags?.(record) ?? {}, requested);
          return [200, { announcement, capabilities: capabilityRows(announcement) }];
        }
        if (method === "DELETE") return store.delete(action);
        if (action === "default") return defaultSelection(method, data, store);
        if (action === "compatibility-adopt") return adopt(data);
        return await networkCheck(action, data);
      } catch (error) { if ((error as Error).name === "ValueError") return [400, { error: (error as Error).message }]; throw error; }
    },
  };
}
