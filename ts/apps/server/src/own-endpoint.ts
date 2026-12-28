/** Asks a model service the user typed in for one feature (packages/sessions/src/model-endpoint.ts). */
import type { AgentProvider } from "@xueness/agent";
import { providerFromRecord, runWithModelAdmission, savedService, type ProfileStore } from "@xueness/plugin-providers";
import { decide, kindOf, ProviderRequestError, rejectionReason, serviceTarget, type Decision, type DecisionRequest, type ModelRequestAdmission, type ServiceTarget } from "@xueness/providers";
import { ENDPOINT_KEY_MISSING, ENDPOINT_UNREACHABLE, ENDPOINT_UNREADABLE, endpointKey, isLoopbackHost, type ModelEndpoint } from "@xueness/sessions";

function opened(directory: string, endpoint: ModelEndpoint): { key: string; local: boolean } {
  const local = isLoopbackHost(new URL(endpoint.baseUrl).hostname), key = endpointKey(directory, endpoint.baseUrl);
  if (!key && !local) throw Object.assign(new Error("no key is saved for this address"), { code: ENDPOINT_KEY_MISSING });
  return { key, local };
}
/** The adapter for `endpoint`, with the key stored for its address in `directory`. */
export function endpointProvider(directory: string, endpoint: ModelEndpoint, capabilities: readonly string[] = []): AgentProvider {
  const { key, local } = opened(directory, endpoint);
  // Ollama, llama.cpp and the like ask for no key; the adapter wants a non-empty one, so they get a word that means nothing.
  return providerFromRecord({ protocol: endpoint.protocol, baseUrl: endpoint.baseUrl, model: endpoint.model, apiKey: key || "local", capabilities: [...capabilities], allowLoopbackHttp: local }) as unknown as AgentProvider;
}

type Chosen = { providerId: string; model: string | null } | ModelEndpoint;
/** The decision model behind a feature's choice, saved or typed in; null when the choice is a chat model. */
export function decisionTarget(store: ProfileStore, directory: string, chosen: Chosen): ServiceTarget | null {
  if (!("baseUrl" in chosen)) return kindOf(store.read(chosen.providerId)?.protocol) === "decision" ? savedService(store, chosen, "decision") : null;
  if (kindOf(chosen.protocol) !== "decision") return null;
  const { key, local } = opened(directory, chosen);
  return serviceTarget({ protocol: chosen.protocol, base: chosen.baseUrl, model: chosen.model, key, allowLoopbackHttp: local });
}
/** How that model is asked, under the same limit on requests at once as the chat models. */
export const askDecision = (target: ServiceTarget, admission?: ModelRequestAdmission) => (request: DecisionRequest, options: { timeoutSeconds: number; signal?: AbortSignal }): Promise<Decision> =>
  runWithModelAdmission(admission, target, options.signal, () => decide(target, request, { timeoutMs: options.timeoutSeconds * 1000, signal: options.signal, attempts: 1 }));

/** A refusal as the feature reports it: the status and the service's own words, redacted by the provider layer. */
export async function explained<T>(ask: () => Promise<T>): Promise<T> {
  try { return await ask(); }
  catch (error) {
    if (!(error instanceof ProviderRequestError)) throw error;
    const code = error.status !== null ? null : error.category === "connection_failed" || error.category === "service_unready" ? ENDPOINT_UNREACHABLE : error.category === "invalid_response" ? ENDPOINT_UNREADABLE : null;
    throw Object.assign(new Error("the model service refused the request", { cause: error }), { status: error.status, reason: rejectionReason(error), ...code ? { code } : {}, ...(error.category === "timeout" ? { name: "TimeoutError" } : {}) });
  }
}
