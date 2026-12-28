/**
 * The settings page's two questions to a service, for every protocol of the table: does the saved profile work, and
 * which models does the service have. Each is one small request; nothing of the user's work is in it.
 */
import { performance } from "node:perf_hooks";
import { PyValueError, pyJsonLoadsBytes } from "@xueness/contracts";
import { askService, decide, isThisComputer, OpenAICompatible, openChecked, protocolOf, pyUrlSplit, readBody, testTone, tidyModels, type ListedModel, type Protocol, type ServiceTarget } from "@xueness/providers";
import { discoverModels, testConnection } from "./diagnostic-wire.ts";
import type { OwnProvider } from "./provider-config.ts";

/** What a test shows beside "it answered": the probability a decision model gave, for a question with a clear answer. */
export interface Tested { probability?: number }
const SECONDS = 20, MOST_BYTES = 4_194_304;

/** Asks a chat model for one word. A local server may first have to load it. */
export async function testChat(provider: OwnProvider): Promise<Tested> {
  if ("withOutputLimit" in provider) {
    provider.requestDeadline = performance.now() / 1000 + (isThisComputer(pyUrlSplit(provider.base).hostname) ? 120 : SECONDS);
    await provider.complete([{ role: "user", content: "Reply with exactly OK." }], [], { transportAttempts: 1, maxOutputTokens: 256, omitEmptyTools: true });
  } else await testConnection(provider);
  return {};
}
export async function testService(target: ServiceTarget): Promise<Tested> {
  const spec = protocolOf(target.protocol);
  if (spec?.kind === "decision") {
    const { answers } = await decide(target, { state: "The sky over the harbour was clear and blue all day.", questions: { blue: { type: "noul", instructions: "Does the text say that the sky was blue?" } } }, { timeoutMs: SECONDS * 1000, attempts: 1 }), { blue } = answers;
    return blue?.type === "noul" ? { probability: blue.probability } : {};
  }
  if (!spec?.audio) throw new PyValueError("this protocol has no test");
  // A tone holds no words; an empty answer in the right form is what a working service gives.
  if (spec.audio.words(await askService(spec.audio.request(target, { bytes: testTone(), mime: "audio/wav", filename: "tone.wav" }, null), { timeoutMs: SECONDS * 1000, attempts: 1 })) === null) throw new PyValueError("invalid provider response");
  return {};
}

/** The names of a service's models. A list in several parts counts when its main part arrives. */
export async function listServiceModels(spec: Protocol, target: { base: string; key: string }): Promise<ListedModel[]> {
  const { list } = spec, deadline = performance.now() + SECONDS * 1000;
  if (!list) throw new PyValueError("this service does not list its models");
  const parts = await Promise.all(list.requests(target).map(async ({ url: address, headers, optional }) => {
    try {
      const url = pyUrlSplit(address), response = await openChecked({ url, method: "GET", headers: { Accept: "application/json", ...headers }, body: null, timeoutMs: SECONDS * 1000, deadlineMs: deadline, ...(isThisComputer(url.hostname) ? { proxy: null } : {}) });
      try { return list.read(pyJsonLoadsBytes(await readBody(response, MOST_BYTES))); } finally { response.close(); }
    } catch (error) { if (optional) return []; throw error; }
  }));
  return tidyModels(parts.flat(), target.key);
}
/** The strict reading of OpenAI's own list stays for the servers it was made for. */
export const listChatModels = (spec: Protocol, provider: OwnProvider): Promise<unknown[]> => provider instanceof OpenAICompatible ? discoverModels(provider) : listServiceModels(spec, provider);
