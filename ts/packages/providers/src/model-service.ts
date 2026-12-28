/**
 * Models that do not chat: where one is, what it is called and what opens it, checked by the same rules as the chat
 * adapters. A protocol of this kind is two pure functions, one writing the request and one reading the answer, so the
 * same code serves the settings page's test and the feature that uses the model.
 */
import { ProviderConfigError, checkTransport, isThisComputer, pyUrlSplit } from "./endpoint.ts";
import { ProviderTransportError } from "./errors.ts";
import type { HttpResponse } from "./http.ts";
import { completeAttempts, postSpec } from "./attempts.ts";
import { loadsBody, readBody } from "./sse.ts";
import { SYSTEM_CLOCK, openWithRetry } from "./transport.ts";

type Dict = Record<string, unknown>;
export interface ServiceTarget { protocol: string; base: string; model: string; key: string }
export interface ServiceRequest { url: string; headers: Record<string, string>; body: Uint8Array }

export function serviceTarget(init: ServiceTarget & { allowLoopbackHttp?: boolean | null; allowLanHttp?: boolean | null; env?: NodeJS.ProcessEnv }): ServiceTarget {
  const base = init.base.trim().replace(/\/+$/u, ""), url = pyUrlSplit(base), shape = "the base address must be an HTTPS origin/path without credentials or query";
  if (url.username || url.password || url.query || url.fragment || !url.hostname) throw new ProviderConfigError(shape, "address");
  const plain = checkTransport(url, { allowLoopbackHttp: init.allowLoopbackHttp, allowLanHttp: init.allowLanHttp, ...(init.env ? { env: init.env } : {}) }, shape);
  if (!init.model.trim()) throw new ProviderConfigError("a model name is needed", "model");
  if (!init.key && !plain && !isThisComputer(url.hostname)) throw new ProviderConfigError("an empty API key is allowed only for a server on this computer or in your own network", "key");
  return { protocol: init.protocol, base, model: init.model.trim(), key: init.key };
}

/** An address people pasted: the whole request path is understood, and a bare host gets the version it needs. */
export function serviceBase(base: string, call: string, version = "/v1"): string {
  const clean = base.trim().replace(/\/+$/u, ""), root = clean.endsWith(call) ? clean.slice(0, -call.length) : clean;
  return /^https?:\/\/[^/]+$/u.test(root) ? root + version : root;
}
/** The header a key travels in, or none without a key. */
export const keyHeader = (name: string, key: string, scheme = ""): Record<string, string> => key ? { [name]: scheme + key } : {};
export const jsonBody = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value), "utf8");
export const hostOf = (base: string): string => { try { return pyUrlSplit(base).hostname ?? ""; } catch { return ""; } };

/** Sends one request of a service and reads its JSON answer: busy services are asked again, refusals keep their reason. */
export async function askService(request: ServiceRequest, options: { timeoutMs: number; signal?: AbortSignal | null; attempts?: number }): Promise<Dict> {
  const url = pyUrlSplit(request.url), clock = SYSTEM_CLOCK, deadline = clock.now() + options.timeoutMs / 1000;
  return completeAttempts({ attempts: options.attempts ?? 2, deadline, clock, signal: options.signal, run: async ({ remaining }) => {
    const response: HttpResponse = await openWithRetry(postSpec({ url, headers: request.headers, body: request.body, timeout: remaining ?? options.timeoutMs / 1000, deadline, clock, signal: options.signal, ...(isThisComputer(url.hostname) ? { proxy: null } : {}) }));
    let raw: Buffer;
    try { raw = await readBody(response); } finally { response.close(); }
    let value: unknown;
    try { value = loadsBody(raw); } catch { throw new ProviderTransportError("connection_failed", "ValueError", "the service did not answer with JSON"); }
    return { value };
  } }).then(({ value }) => value as Dict);
}
