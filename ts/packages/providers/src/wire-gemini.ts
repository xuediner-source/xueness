/**
 * Google's own interface: `models/<name>:generateContent`, streamed as server-sent events. Beside the OpenAI-compatible
 * one it shows the thinking, takes PDFs as they are and keeps the thought signatures tool calls depend on.
 */
import { PyValueError, isDict, pyJsonLoads } from "@xueness/contracts";
import { RetryableProviderError } from "./errors.ts";
import { reportedModel, reportedUsage, type Usage } from "./metadata.ts";
import { keyHeader } from "./model-service.ts";
import { readSse } from "./sse.ts";
import type { StreamResult } from "./streams.ts";
import { raiseStreamError } from "./transport.ts";
import { incompleteStream, ReplySink, textOf, toolParts, type ChatWire, type WireMessage, type WireRequest, type WireStream } from "./wire-chat.ts";

type Dict = Record<string, unknown>;
/** People also paste the address of the OpenAI-compatible interface, or only the host. */
export const geminiBase = (base: string): string => { const clean = base.trim().replace(/\/+$/u, "").replace(/\/(?:openai|models)$/u, ""); return /^https?:\/\/[^/]+$/u.test(clean) ? `${clean}/v1beta` : clean; };
const plain = (model: string): string => model.replace(/^models\//u, "").toLowerCase();
/** Whether the model can be asked for its thinking at all; the rest answers such a request with an error. */
const thinks = (model: string): boolean => /^gemini-/u.test(plain(model)) && !/^gemini-(?:1|2\.0)|image|tts|embedding|live|audio/u.test(plain(model));
/** The 2.5 family counts thinking in tokens, everything newer in levels. */
const counted = (model: string): boolean => /^gemini-2/u.test(plain(model));
const LEVELS: Record<string, string> = { none: "MINIMAL", minimal: "MINIMAL", low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "XHIGH", max: "XHIGH" };
const BUDGETS: Record<string, number> = { none: 0, minimal: 512, low: 2048, medium: 8192, high: 16_384, xhigh: 24_576, max: 24_576 };

/**
 * A signature belongs to the part it came with. It is kept as signed thinking of this model, with the place in front:
 * `gemini:text:…` or `gemini:<number of the call>:…`.
 */
const MARK = "gemini:", SKIP = "skip_thought_signature_validator";
const signaturesOf = (message: WireMessage): Map<string, string> => new Map(message.replay.flatMap((row): [string, string][] => { const found = /^gemini:(text|\d+):([\s\S]+)$/u.exec(String(row.signature ?? "")); return found ? [[found[1]!, found[2]!]] : []; }));
/** An id the service did not give (native-calls.ts makes them) is left out again; it would not know it. */
const OURS = /^[a-z0-9]{9}$/u;

function answerOf(text: string): Dict {
  try { const value: unknown = JSON.parse(text); if (isDict(value)) return value; } catch { /* plain text */ }
  return { result: text };
}
function contentsOf(request: WireRequest): { system: string[]; contents: Dict[] } {
  const system: string[] = [], contents: { role: string; from: string; parts: Dict[] }[] = [], vertex = /aiplatform\.googleapis\.com/u.test(request.base), named = (id: string): Dict => id && !vertex && !OURS.test(id) ? { id } : {};
  // Newer models refuse a call of an earlier turn without its signature. History of another model has none; the documented word stands in for it.
  const strict = thinks(request.model) && !counted(request.model);
  const add = (role: "user" | "model", from: string, parts: Dict[]): void => { if (!parts.length) return; const last = contents.at(-1); if (last?.from === from) last.parts.push(...parts); else contents.push({ role, from, parts }); };
  for (const message of request.messages) {
    if (message.role === "system") { const text = textOf(message); if (text) system.push(text); }
    else if (message.role === "tool") add("user", "tool", [{ functionResponse: { ...named(message.callId), name: message.tool, response: answerOf(textOf(message)) } }]);
    else if (message.role === "assistant") {
      const signed = signaturesOf(message), text = textOf(message), mark = signed.get("text");
      add("model", "model", [...(text ? [{ text, ...(mark ? { thoughtSignature: mark } : {}) }] : []), ...message.calls.map((call, index) => { const signature = signed.get(String(index)) ?? (strict && index === 0 ? SKIP : null); return { functionCall: { ...named(call.id), name: call.name, args: call.input }, ...(signature ? { thoughtSignature: signature } : {}) }; })]);
    } else add("user", "user", message.parts.map((part) => part.kind === "text" ? { text: part.text } : { inlineData: { mimeType: part.mime, data: part.data } }));
  }
  return { system, contents: contents.map(({ role, parts }) => ({ role, parts })) };
}

const FINISH: Record<string, string> = { STOP: "stop", MAX_TOKENS: "length", ...Object.fromEntries(["SAFETY", "RECITATION", "LANGUAGE", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION"].map((name) => [name, "content_filter"])) };
function usageOf(raw: unknown): Usage | null {
  if (!isDict(raw)) return null;
  const count = (key: string): number => typeof raw[key] === "number" ? raw[key] as number : 0, thought = count("thoughtsTokenCount"), prompt = count("promptTokenCount") + count("toolUsePromptTokenCount"), answer = count("candidatesTokenCount") + thought;
  return reportedUsage({ prompt_tokens: prompt, completion_tokens: answer, total_tokens: count("totalTokenCount") || prompt + answer, prompt_tokens_details: { cached_tokens: count("cachedContentTokenCount") }, completion_tokens_details: { reasoning_tokens: thought } });
}

/** Reads one answer, whole or in pieces: every piece has the shape of the whole. */
class GeminiReply {
  readonly sink: ReplySink;
  readonly meta: Dict;
  usage: Usage | null = null;
  finish: string | null = null;
  #blocks: Dict[] = [];
  constructor(sink: ReplySink, meta: Dict) { this.sink = sink; this.meta = meta; }
  take(event: unknown): void {
    if (!isDict(event)) throw new PyValueError("provider event must be an object");
    if (event.error) raiseStreamError(event);
    reportedModel(this.meta, event.modelVersion);
    this.usage = usageOf(event.usageMetadata) ?? this.usage;
    if (isDict(event.promptFeedback) && typeof event.promptFeedback.blockReason === "string") this.finish = "content_filter";
    const candidate = Array.isArray(event.candidates) && isDict(event.candidates[0]) ? event.candidates[0] : null, parts = isDict(candidate?.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts.filter(isDict) : [];
    for (const part of parts) {
      if (part.thought === true) { this.sink.think(part.text); continue; }
      const call = isDict(part.functionCall) ? part.functionCall : null;
      let place = "text";
      if (call) { const at = this.sink.open(call.id, call.name); this.sink.append(at, JSON.stringify(isDict(call.args) ? call.args : {})); place = String(at); }
      else this.sink.say(part.text);
      if (typeof part.thoughtSignature === "string" && part.thoughtSignature) this.#blocks.push({ type: "thinking", thinking: "", signature: `${MARK}${place}:${part.thoughtSignature}` });
    }
    if (typeof candidate?.finishReason === "string") this.finish = candidate.finishReason;
  }
  end(): StreamResult {
    const calls = this.sink.toolCalls(), { text } = this.sink;
    // Nothing usable came out, and the same request usually works the next time.
    if (this.finish === "MALFORMED_FUNCTION_CALL" && !calls.length && !text) throw new RetryableProviderError({ retryable: true, status: 502 });
    this.meta._finish_reason = calls.length && this.finish === "STOP" ? "tool_calls" : this.finish === "content_filter" ? this.finish : FINISH[this.finish ?? ""] ?? "unknown";
    if (this.#blocks.length) this.meta._reasoning_blocks = this.#blocks;
    return { text, calls, usage: this.usage };
  }
}

export const geminiWire: ChatWire = {
  protocol: "gemini",
  media: ["image", "pdf", "video"],
  url: (base, model, stream) => `${geminiBase(base)}/${/^(?:models|tunedModels|publishers|endpoints)\//u.test(model) ? "" : "models/"}${model.split("/").map(encodeURIComponent).join("/")}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`,
  headers: (key) => keyHeader("x-goog-api-key", key),
  body(request) {
    const { system, contents } = contentsOf(request), { effort, model } = request, config: Dict = {};
    if (request.maxOutputTokens !== null) config.maxOutputTokens = request.maxOutputTokens;
    if (request.temperature !== null) config.temperature = request.temperature;
    if (request.topP !== null) config.topP = request.topP;
    if (request.seed !== null) config.seed = request.seed;
    if (request.thoughts && (thinks(model) || effort !== null)) config.thinkingConfig = { includeThoughts: true, ...(effort === null ? {} : counted(model) ? { thinkingBudget: BUDGETS[effort] } : { thinkingLevel: LEVELS[effort] }) };
    const declared = request.tools.map((tool) => { const { name, description, schema } = toolParts(tool); return { name, description, parametersJsonSchema: schema }; });
    return { contents, ...(system.length ? { systemInstruction: { parts: [{ text: system.join("\n\n") }] } } : {}), ...(declared.length ? { tools: [{ functionDeclarations: declared }] } : {}), ...(Object.keys(config).length ? { generationConfig: config } : {}) };
  },
  read(payload) {
    const meta: Dict = {}, reply = new GeminiReply(new ReplySink(), meta);
    reply.take(payload);
    if (reply.finish === null) throw new PyValueError("invalid provider response");
    const { text, calls, usage } = reply.end();
    return { content: text, tool_calls: calls, ...meta, ...(usage ? { _usage: usage } : {}) };
  },
  async readStream(response, options: WireStream) {
    const reply = new GeminiReply(new ReplySink(options), options.finishMetadata);
    for await (const payload of readSse(response, { idleTimeoutMs: options.idleTimeoutMs, signal: options.signal })) if (payload && payload !== "[DONE]") reply.take(pyJsonLoads(payload));
    if (reply.finish === null) throw incompleteStream();
    return reply.end();
  },
};
