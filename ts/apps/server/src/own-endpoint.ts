/** Asks a model service the user typed in for one feature (packages/sessions/src/model-endpoint.ts). */
import type { AgentProvider } from "@xueness/agent";
import { providerFromRecord } from "@xueness/plugin-providers";
import { ProviderRequestError, rejectionReason } from "@xueness/providers";
import { ENDPOINT_KEY_MISSING, ENDPOINT_UNREACHABLE, ENDPOINT_UNREADABLE, endpointKey, isLoopbackHost, type ModelEndpoint } from "@xueness/sessions";

/** The adapter for `endpoint`, with the key stored for its address in `directory`. */
export function endpointProvider(directory: string, endpoint: ModelEndpoint, capabilities: readonly string[] = []): AgentProvider {
  const local = isLoopbackHost(new URL(endpoint.baseUrl).hostname), key = endpointKey(directory, endpoint.baseUrl);
  if (!key && !local) throw Object.assign(new Error("no key is saved for this address"), { code: ENDPOINT_KEY_MISSING });
  // Ollama, llama.cpp and the like ask for no key; the adapter wants a non-empty one, so they get a word that means nothing.
  return providerFromRecord({ protocol: endpoint.protocol, baseUrl: endpoint.baseUrl, model: endpoint.model, apiKey: key || "local", capabilities: [...capabilities], allowLoopbackHttp: local }) as unknown as AgentProvider;
}

/** A refusal as the feature reports it: the status and the service's own words, redacted by the provider layer. */
export async function explained<T>(ask: () => Promise<T>): Promise<T> {
  try { return await ask(); }
  catch (error) {
    if (!(error instanceof ProviderRequestError)) throw error;
    const code = error.status !== null ? null : error.category === "connection_failed" || error.category === "service_unready" ? ENDPOINT_UNREACHABLE : error.category === "invalid_response" ? ENDPOINT_UNREADABLE : null;
    throw Object.assign(new Error("the model service refused the request", { cause: error }), { status: error.status, reason: rejectionReason(error), ...code ? { code } : {} });
  }
}
