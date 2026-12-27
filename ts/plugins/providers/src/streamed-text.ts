/**
 * One tool-free request whose words are handed on while the model is still writing them, with pictures if there are any.
 * For work that acts on each line as it comes (Geodesic); everything else asks through `requestAuxiliaryText`.
 */
import type { AgentProvider, Row } from "@xueness/agent";
import { isDict, pyLen } from "@xueness/contracts";
import { bindToolMedia, type ModelRequestAdmission } from "@xueness/providers";
import { runWithModelAdmission } from "./aux-admission.ts";
import { cloneHandoffProvider } from "./semantic-model.ts";

export interface StreamedMessage { role: "system" | "user" | "assistant"; content: string; /** PNG pictures, base64. */ images?: readonly string[] }
export interface StreamedTextOptions { admission?: ModelRequestAdmission; maxOutputTokens: number; timeoutMs: number; maxChars: number; onText(text: string): void }

export async function requestStreamedText(provider: AgentProvider, messages: readonly StreamedMessage[], signal: AbortSignal, options: StreamedTextOptions): Promise<{ text: string; finish: string | null }> {
  const cap = Math.min(options.maxOutputTokens, provider.maxOutputTokens || options.maxOutputTokens), client = cloneHandoffProvider(provider, cap);
  // Whoever sends a picture chose this model for it; a profile that does not declare the capability must not veto that.
  if (messages.some((message) => message.images?.length)) Object.defineProperty(client, "capabilities", { configurable: true, enumerable: true, writable: true, value: new Set([...provider.capabilities ?? [], "image"]) });
  client.requestDeadline = performance.now() / 1000 + options.timeoutMs / 1000;
  const rows = messages.map(({ role, content, images }): Row => images?.length ? bindToolMedia({ role, content }, images.map((data) => ({ mimeType: "image/png", data, placeholder: "screen.png" }))) : { role, content });
  let text = "", chars = 0;
  const onDelta = (chunk: unknown): void => {
    if (typeof chunk !== "string" || !chunk) return;
    chars += pyLen(chunk);
    if (chars > options.maxChars) throw new Error("the reply is longer than allowed");
    text += chunk; options.onText(chunk);
  };
  const call = { signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]), omitEmptyTools: true };
  const response = await runWithModelAdmission(options.admission, provider, call.signal, async () => client.stream ? await client.stream(rows, [], { onDelta }, call) : await client.complete(rows, [], call));
  const whole = isDict(response) && typeof response.content === "string" ? response.content : "";
  // A model that does not stream answers all at once.
  if (!text && whole) onDelta(whole);
  return { text, finish: isDict(response) && typeof response._finish_reason === "string" ? response._finish_reason : null };
}
