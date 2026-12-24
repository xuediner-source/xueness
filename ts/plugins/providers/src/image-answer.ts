/** Provider-owned bounded request that shows images to one chosen model and takes back text. */
import type { AgentProvider, Row } from "@xueness/agent";
import { pyLen, PyValueError } from "@xueness/contracts";
import { bindToolMedia, ProviderRequestError, rejectionReason, reportedUsage, type ModelRequestAdmission } from "@xueness/providers";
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

/** What the usual services call the reply length when they refuse it. */
const REPLY_LENGTH = /max[_ -]?(?:completion|output|new)?[_ -]?tokens?|(?:completion|output) (?:tokens?|length)|输出长度|输出.{0,6}token/iu;
/** Accepted by the smallest hosted image models (GLM-4V-Flash and similar: 1 to 1024). */
const SMALL_REPLY = 1024;
/** Lengths a service accepted after refusing a longer one, so only the first picture pays for the refusal. */
const ACCEPTED = new Map<string, number>();

/** The longest reply the refusal itself allows: `[1, 1024]`, "at most 2048", "<= 512", "4096 > 1000". */
function statedLimit(reason: string, cap: number): number | null {
  const usable = (values: string[]): number[] => values.map(Number).filter((value) => value >= 16 && value < cap);
  const ranges = usable([...reason.matchAll(/[[(（【]\s*\d+\s*[,，~\-–至到]\s*(\d+)\s*[\])）】]/gu)].map((match) => match[1]!));
  const worded = usable([...reason.matchAll(/(?:at most|up to|maximum(?: \w+){0,3}(?: is| of)?|less than(?: or equal(?: to)?)?|[<>]=?|≤|不(?:能|得)?(?:超过|大于)|最大(?:值)?(?:为|是)?|小于(?:等于)?)\s*(\d+)/giu)].map((match) => match[1]!));
  return ranges.length ? Math.max(...ranges) : worded.length ? Math.max(...worded) : null;
}

/**
 * The next reply length to try after a refusal, or null when length was not the reason. A refusal without
 * any reason is tried once more at the small length: that is the common cause a text-only answer hides.
 */
export function shorterReply(error: unknown, cap: number): number | null {
  if (!(error instanceof ProviderRequestError) || (error.status !== 400 && error.status !== 422) || error.contextOverflow) return null;
  const reason = rejectionReason(error);
  if (reason !== null && !REPLY_LENGTH.test(reason)) return null;
  const stated = reason === null ? null : statedLimit(reason, cap);
  if (stated !== null) return stated;
  return cap > SMALL_REPLY ? SMALL_REPLY : reason !== null && cap > 256 ? 256 : null;
}

export async function requestImageAnswer(provider: AgentProvider, request: ImageAnswerRequest, admission?: ModelRequestAdmission): Promise<{ text: string; truncated: boolean; usage: Row }> {
  let cap = request.maxOutputTokens;
  if (provider.contextWindow && Number.isInteger(provider.contextWindow)) cap = Math.min(cap, Math.floor(provider.contextWindow / 4));
  const service = `${provider.base ?? ""}\n${provider.model ?? ""}`;
  cap = Math.min(cap, ACCEPTED.get(service) ?? cap);
  const deadline = performance.now() / 1000 + request.timeoutMs / 1000;
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const call = { signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout, omitEmptyTools: true };
  const messages: Row[] = [{ role: "system", content: request.system },
    bindToolMedia({ role: "user", content: request.question }, request.images.map((image) => ({ ...image })))];
  let chunks: string[] = [];
  let response: Row;
  for (let shortened = false; ;) {
    const client = cloneHandoffProvider(provider, cap);
    // The user picked this model to look at images; a profile that does not declare the capability must not veto that.
    Object.defineProperty(client, "capabilities", { configurable: true, enumerable: true, writable: true, value: new Set([...provider.capabilities ?? [], "image"]) });
    client.requestDeadline = deadline;
    chunks = [];
    try {
      response = await runWithModelAdmission(admission, provider, call.signal, async () => client.stream
        ? await client.stream(messages, [], { onDelta: (chunk: unknown) => { if (typeof chunk === "string") chunks.push(chunk); } }, call)
        : await client.complete(messages, [], call));
      if (shortened) ACCEPTED.set(service, cap);
      break;
    } catch (error) {
      if (timeout.aborted && !request.signal?.aborted) throw Object.assign(new Error("the image model did not answer in time", { cause: error }), { name: "TimeoutError" });
      const shorter = call.signal.aborted ? null : shorterReply(error, cap);
      if (shorter === null) throw error;
      cap = shorter; shortened = true;
    }
  }
  const text = typeof response.content === "string" && response.content.trim() ? response.content : chunks.join("");
  if (pyLen(text) > 200_000) throw new PyValueError("image answer exceeds bounds");
  return { text, truncated: response._finish_reason != null && response._finish_reason !== "stop", usage: reportedUsage(response._usage) as Row };
}
