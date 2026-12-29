/** Provider-owned bounded background transport (titles, a plugin's background text), using only the completed run's adapter. */
import { isDict, pyLen } from "@xueness/contracts";
import type { AgentProvider, Row } from "@xueness/agent";
import type { ModelRequestAdmission } from "@xueness/providers";
import { runWithModelAdmission } from "./aux-admission.ts";
import { isOwnProvider } from "./provider-config.ts";
import { cloneHandoffProvider } from "./semantic-model.ts";
function bound(provider: AgentProvider): AgentProvider { const fn = (provider as AgentProvider & { boundProvider?: () => AgentProvider }).boundProvider; return typeof fn === "function" ? fn() : provider; }
export function titleProviderSupported(provider: AgentProvider): boolean { const client = bound(provider); return isOwnProvider(client) || (client as { hostAdapter?: unknown }).hostAdapter === true; }
export interface TitleModelOptions { admission?: ModelRequestAdmission }
export interface AuxiliaryTextOptions extends TitleModelOptions { maxOutputTokens: number; timeoutMs: number; maxChars: number }
/** One tool-free request with the run's own model: bounded output, a deadline, and null for anything but a finished text. */
export async function requestAuxiliaryText(provider: AgentProvider, prompt: Row[], signal: AbortSignal, options: AuxiliaryTextOptions): Promise<string | null> {
  provider = bound(provider); if (!titleProviderSupported(provider)) return null;
  let cap = Math.min(options.maxOutputTokens, provider.maxOutputTokens || options.maxOutputTokens); if (provider.contextWindow && Number.isInteger(provider.contextWindow) && provider.contextWindow > 0) cap = Math.min(cap, Math.floor(provider.contextWindow / 2));
  const client = cloneHandoffProvider(provider, Math.max(128, cap)); client.requestDeadline = performance.now() / 1000 + options.timeoutMs / 1000;
  const chunks: string[] = []; let chars = 0;
  const onDelta = (chunk: unknown): void => { if (typeof chunk !== "string") throw new Error("invalid auxiliary stream"); chunks.push(chunk); chars += pyLen(chunk); if (chars > options.maxChars) throw new Error("auxiliary output exceeds bound"); };
  const call = { signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]), omitEmptyTools: true };
  const response = await runWithModelAdmission(options.admission, provider, call.signal, async () => client.stream ? await client.stream(prompt, [], { onDelta }, call) : await client.complete(prompt, [], call));
  if (!isDict(response) || Array.isArray(response.tool_calls) && response.tool_calls.length || response._finish_reason != null && response._finish_reason !== "stop") return null;
  const text = typeof response.content === "string" && response.content.trim() ? response.content : chunks.join("");
  return text && pyLen(text) <= options.maxChars ? text : null;
}
/** Room for a model that thinks before it answers: 256 were gone before the title began. It is a limit, not what a title costs. */
const TITLE_TOKENS = 2048, TITLE_MS = 60_000;
export function requestConversationTitle(provider: AgentProvider, prompt: Row[], signal: AbortSignal, options: TitleModelOptions = {}): Promise<string | null> {
  return requestAuxiliaryText(provider, prompt, signal, { ...options, maxOutputTokens: TITLE_TOKENS, timeoutMs: TITLE_MS, maxChars: 2000 });
}
