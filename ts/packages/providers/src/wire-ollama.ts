/**
 * Ollama's own interface, `/api/chat`, one JSON object per line. Its OpenAI-compatible one has no place for the context
 * window and quietly works with a small one; here the window of the profile is what the model is loaded with.
 */
import { PyValueError, isDict, pyJsonLoads } from "@xueness/contracts";
import type { HttpResponse } from "./http.ts";
import { reportedModel, reportedUsage, type Usage } from "./metadata.ts";
import { keyHeader } from "./model-service.ts";
import { decodeUtf8 } from "./sse.ts";
import { readNextWithStreamIdleTimeout } from "./stream-idle-timeout.ts";
import type { StreamResult } from "./streams.ts";
import { raiseStreamError } from "./transport.ts";
import { incompleteStream, ReplySink, textOf, toolParts, type ChatWire, type WireMessage, type WireStream } from "./wire-chat.ts";

type Dict = Record<string, unknown>;
const MAX_LINE = 4_194_304, MAX_STREAM = 33_554_432;
/** People also paste the address of the compatible interface or of the call itself. */
export const ollamaRoot = (base: string): string => base.trim().replace(/\/+$/u, "").replace(/\/(?:v1|api(?:\/chat)?)$/u, "");

async function* lines(response: HttpResponse): AsyncGenerator<string, void, undefined> {
  for (let total = 0; ;) {
    const line = await response.readline(MAX_LINE + 1);
    if (!line.length) return;
    total += line.length;
    if (line.length > MAX_LINE || total > MAX_STREAM) throw new PyValueError("provider stream too large");
    const text = decodeUtf8(line).trim();
    if (text) yield text;
  }
}
/** One JSON object per line, with the same idle limit as an event stream. */
export async function* readJsonLines(response: HttpResponse, options: { idleTimeoutMs?: number; signal?: AbortSignal | null } = {}): AsyncGenerator<unknown, void, undefined> {
  const rows = lines(response)[Symbol.asyncIterator]();
  try {
    for (;;) {
      const item = await readNextWithStreamIdleTimeout(rows, { timeoutMs: options.idleTimeoutMs ?? 0, signal: options.signal, onTimeout: () => response.close() });
      if (item.done) return;
      yield pyJsonLoads(item.value);
    }
  } finally { void Promise.resolve(rows.return?.()).catch(() => undefined); }
}

function rowOf(message: WireMessage): Dict {
  const images = message.parts.flatMap((part) => part.kind === "media" && part.mime.startsWith("image/") ? [part.data] : []);
  return { role: message.role, content: textOf(message), ...(images.length ? { images } : {}), ...(message.role === "tool" ? { tool_name: message.tool } : {}), ...(message.calls.length ? { tool_calls: message.calls.map((call) => ({ function: { name: call.name, arguments: call.input } })) } : {}) };
}

class OllamaReply {
  readonly sink: ReplySink;
  readonly meta: Dict;
  usage: Usage | null = null;
  done = false;
  constructor(sink: ReplySink, meta: Dict) { this.sink = sink; this.meta = meta; }
  take(event: unknown): void {
    if (!isDict(event)) throw new PyValueError("provider event must be an object");
    // An error in the middle is plain text: {"error": "..."}.
    if (event.error) raiseStreamError(typeof event.error === "string" ? { error: { status: 500, message: event.error } } : event);
    reportedModel(this.meta, event.model);
    const message = isDict(event.message) ? event.message : {};
    this.sink.think(message.thinking);
    this.sink.say(message.content);
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls.filter(isDict) : []) { const fn = isDict(call.function) ? call.function : {}, at = this.sink.open(call.id, fn.name); this.sink.append(at, typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(isDict(fn.arguments) ? fn.arguments : {})); }
    if (event.done !== true) return;
    this.done = true;
    this.meta._finish_reason = event.done_reason === "length" ? "length" : this.sink.calls.length ? "tool_calls" : "stop";
    const prompt = event.prompt_eval_count, answer = event.eval_count;
    this.usage = reportedUsage({ prompt_tokens: prompt, completion_tokens: answer, ...(typeof prompt === "number" && typeof answer === "number" ? { total_tokens: prompt + answer } : {}), prompt_tokens_details: { cached_tokens: event.prompt_eval_cached_count } });
  }
  end(): StreamResult { return { text: this.sink.text, calls: this.sink.toolCalls(), usage: this.usage }; }
}

export const ollamaWire: ChatWire = {
  protocol: "ollama",
  media: ["image", "video"],
  // The first request loads the model from disk before anything comes back.
  patience: 300,
  url: (base) => `${ollamaRoot(base)}/api/chat`,
  headers: (key) => keyHeader("Authorization", key, "Bearer "),
  body(request) {
    const options: Dict = { ...(request.contextWindow !== null ? { num_ctx: request.contextWindow } : {}), ...(request.maxOutputTokens !== null ? { num_predict: request.maxOutputTokens } : {}), ...(request.temperature !== null ? { temperature: request.temperature } : {}), ...(request.topP !== null ? { top_p: request.topP } : {}), ...(request.seed !== null ? { seed: request.seed } : {}) }, { effort } = request;
    return {
      model: request.model, stream: request.stream, messages: request.messages.map(rowOf),
      ...(request.tools.length ? { tools: request.tools.map((tool) => { const { name, description, schema } = toolParts(tool); return { type: "function", function: { name, description, parameters: schema } }; }) } : {}),
      ...(Object.keys(options).length ? { options } : {}), ...(effort !== null ? { think: effort === "none" ? false : effort === "minimal" ? "low" : effort } : {}),
    };
  },
  read(payload) {
    const meta: Dict = {}, reply = new OllamaReply(new ReplySink(), meta);
    reply.take(payload);
    if (!reply.done) throw new PyValueError("invalid provider response");
    const { text, calls, usage } = reply.end();
    return { content: text, tool_calls: calls, ...meta, ...(usage ? { _usage: usage } : {}) };
  },
  async readStream(response, options: WireStream) {
    const reply = new OllamaReply(new ReplySink(options), options.finishMetadata);
    for await (const event of readJsonLines(response, options)) { reply.take(event); if (reply.done) break; }
    if (!reply.done) throw incompleteStream();
    return reply.end();
  },
};
