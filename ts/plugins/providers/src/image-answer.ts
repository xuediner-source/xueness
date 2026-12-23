/** Provider-owned bounded request that shows images to one chosen model and takes back text. */
import type { AgentProvider, Row } from "@xueness/agent";
import { pyLen, PyValueError } from "@xueness/contracts";
import { bindToolMedia, reportedUsage, type ModelRequestAdmission } from "@xueness/providers";
import { runWithModelAdmission } from "./aux-admission.ts";
import { cloneHandoffProvider } from "./semantic-model.ts";

export interface ImageAnswerRequest {
  system: string;
  question: string;
  images: readonly { mimeType: string; data: string; placeholder: string }[];
  signal?: AbortSignal;
  maxOutputTokens: number;
  timeoutMs: number;
}

export async function requestImageAnswer(provider: AgentProvider, request: ImageAnswerRequest, admission?: ModelRequestAdmission): Promise<{ text: string; truncated: boolean; usage: Row }> {
  let cap = request.maxOutputTokens;
  if (provider.contextWindow && Number.isInteger(provider.contextWindow)) cap = Math.min(cap, Math.floor(provider.contextWindow / 4));
  const client = cloneHandoffProvider(provider, cap);
  // The user picked this model to look at images; a profile that does not declare the capability must not veto that.
  Object.defineProperty(client, "capabilities", { configurable: true, enumerable: true, writable: true, value: new Set([...provider.capabilities ?? [], "image"]) });
  client.requestDeadline = performance.now() / 1000 + request.timeoutMs / 1000;
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const call = { signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout, omitEmptyTools: true };
  const messages: Row[] = [{ role: "system", content: request.system },
    bindToolMedia({ role: "user", content: request.question }, request.images.map((image) => ({ ...image })))];
  const chunks: string[] = [];
  let response: Row;
  try {
    response = await runWithModelAdmission(admission, provider, call.signal, async () => client.stream
      ? await client.stream(messages, [], { onDelta: (chunk: unknown) => { if (typeof chunk === "string") chunks.push(chunk); } }, call)
      : await client.complete(messages, [], call));
  } catch (error) {
    if (timeout.aborted && !request.signal?.aborted) throw Object.assign(new Error("the image model did not answer in time", { cause: error }), { name: "TimeoutError" });
    throw error;
  }
  const text = typeof response.content === "string" && response.content.trim() ? response.content : chunks.join("");
  if (pyLen(text) > 200_000) throw new PyValueError("image answer exceeds bounds");
  return { text, truncated: response._finish_reason != null && response._finish_reason !== "stop", usage: reportedUsage(response._usage) as Row };
}
