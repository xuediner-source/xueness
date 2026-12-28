/**
 * Amazon Bedrock's Converse interface, the same for every model there, opened with a Bedrock API key. Streams come as
 * binary frames (`application/vnd.amazon.eventstream`): lengths, a checksum, headers, a JSON body, a checksum.
 */
import { crc32 } from "node:zlib";
import { PyValueError, isDict, pyJsonLoadsBytes } from "@xueness/contracts";
import type { HttpResponse } from "./http.ts";
import { reportedUsage, type Usage } from "./metadata.ts";
import { keyHeader } from "./model-service.ts";
import { readNextWithStreamIdleTimeout } from "./stream-idle-timeout.ts";
import type { StreamResult } from "./streams.ts";
import { raiseStreamError } from "./transport.ts";
import { incompleteStream, ReplySink, textOf, toolParts, type ChatWire, type WireMessage, type WireRequest, type WireStream } from "./wire-chat.ts";

type Dict = Record<string, unknown>;
export interface Frame { headers: Record<string, string>; payload: unknown }
const MAX_FRAME = 16 * 1024 * 1024, MAX_STREAM = 64 * 1024 * 1024;
/** Bytes a header value takes, by its type; texts and byte strings bring their own length. */
const WIDTHS: Record<number, number> = { 0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 };

function headersOf(bytes: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; at < bytes.length;) {
    const size = bytes.readUInt8(at), name = bytes.toString("utf8", at + 1, at + 1 + size), type = bytes.readUInt8(at + 1 + size);
    at += 2 + size;
    if (type === 6 || type === 7) { const length = bytes.readUInt16BE(at); if (type === 7) out[name] = bytes.toString("utf8", at + 2, at + 2 + length); at += 2 + length; }
    else if (type in WIDTHS) at += WIDTHS[type]!;
    else throw new PyValueError("unknown header in the event stream");
  }
  return out;
}
async function* frames(response: HttpResponse): AsyncGenerator<Frame, void, undefined> {
  for (let all = 0; ;) {
    const head = await response.read(12);
    if (!head.length) return;
    if (head.length < 12) throw incompleteStream();
    const total = head.readUInt32BE(0), named = head.readUInt32BE(4);
    all += total;
    if (crc32(head.subarray(0, 8)) !== head.readUInt32BE(8) || total < 16 || total > MAX_FRAME || all > MAX_STREAM || named > total - 16) throw new PyValueError("damaged event stream");
    const rest = await response.read(total - 12);
    if (rest.length < total - 12) throw incompleteStream();
    if (crc32(rest.subarray(0, -4), crc32(head)) !== rest.readUInt32BE(rest.length - 4)) throw new PyValueError("damaged event stream");
    const body = rest.subarray(named, -4);
    yield { headers: headersOf(rest.subarray(0, named)), payload: body.length ? pyJsonLoadsBytes(body) : {} };
  }
}
async function* readFrames(response: HttpResponse, options: Pick<WireStream, "idleTimeoutMs" | "signal">): AsyncGenerator<Frame, void, undefined> {
  const rows = frames(response)[Symbol.asyncIterator]();
  try {
    for (;;) {
      const item = await readNextWithStreamIdleTimeout(rows, { timeoutMs: options.idleTimeoutMs ?? 0, signal: options.signal, onTimeout: () => response.close() });
      if (item.done) return;
      yield item.value;
    }
  } finally { void Promise.resolve(rows.return?.()).catch(() => undefined); }
}

const IMAGES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp" };
/** A document needs a name of letters, digits, spaces, hyphens and brackets. */
const documentName = (name: string, index: number): string => name.replace(/\.pdf$/iu, "").replace(/[^A-Za-z0-9 ()[\]-]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 120) || `document ${index + 1}`;
function turnsOf(request: WireRequest): { system: Dict[]; messages: { role: string; content: Dict[] }[] } {
  const system: Dict[] = [], messages: { role: string; content: Dict[] }[] = [];
  const add = (role: string, content: Dict[]): void => { if (!content.length) return; const last = messages.at(-1); if (last?.role === role) last.content.push(...content); else messages.push({ role, content }); };
  const blocks = (message: WireMessage): Dict[] => message.parts.map((part, index) => part.kind === "text" ? { text: part.text } : part.mime === "application/pdf" ? { document: { format: "pdf", name: documentName(part.name, index), source: { bytes: part.data } } } : { image: { format: IMAGES[part.mime] ?? "png", source: { bytes: part.data } } });
  for (const message of request.messages) {
    const text = textOf(message);
    if (message.role === "system") { if (text) system.push({ text }); }
    else if (message.role === "tool") add("user", [{ toolResult: { toolUseId: message.callId, content: [{ text: text || "(empty)" }] } }]);
    else if (message.role === "assistant") add("assistant", [...message.replay.map((row): Dict => row.type === "redacted_thinking" ? { reasoningContent: { redactedContent: row.data } } : { reasoningContent: { reasoningText: { text: row.thinking, signature: row.signature } } }), ...(text ? [{ text }] : []), ...message.calls.map((call) => ({ toolUse: { toolUseId: call.id, name: call.name, input: call.input } }))]);
    // A document may not stand without a word beside it.
    else { const content = blocks(message); add("user", content.some((row) => row.document) && !text ? [{ text: "See the attached document." }, ...content] : content); }
  }
  return { system, messages };
}

const FINISH: Record<string, string> = { end_turn: "stop", stop_sequence: "stop", tool_use: "tool_calls", max_tokens: "length", guardrail_intervened: "content_filter", content_filtered: "content_filter", model_context_window_exceeded: "context_limit" };
const usageOf = (raw: unknown): Usage | null => isDict(raw) ? reportedUsage({ input_tokens: raw.inputTokens, output_tokens: raw.outputTokens, total_tokens: raw.totalTokens, cache_read_input_tokens: raw.cacheReadInputTokens, cache_creation_input_tokens: raw.cacheWriteInputTokens }) : null;
const STATUS: Record<string, number> = { throttlingException: 429, validationException: 400, accessDeniedException: 403, resourceNotFoundException: 404, modelTimeoutException: 408, serviceUnavailableException: 503, internalServerException: 500, modelStreamErrorException: 500 };
const block = (thinking: string, signature: string): Dict => ({ type: "thinking", thinking, signature });

export const bedrockWire: ChatWire = {
  protocol: "bedrock",
  media: ["image", "pdf", "video"],
  known: (model) => /anthropic\.claude|amazon\.nova-(?!micro)/u.test(model) ? ["image", "pdf"] : [],
  url: (base, model, stream) => `${base.replace(/\/+$/u, "").replace(/\/model$/u, "")}/model/${encodeURIComponent(model)}/${stream ? "converse-stream" : "converse"}`,
  headers: (key) => keyHeader("Authorization", key, "Bearer "),
  body(request) {
    const { system, messages } = turnsOf(request), config: Dict = { ...(request.maxOutputTokens !== null ? { maxTokens: request.maxOutputTokens } : {}), ...(request.temperature !== null ? { temperature: request.temperature } : {}), ...(request.topP !== null ? { topP: request.topP } : {}) };
    return {
      messages, ...(system.length ? { system } : {}), ...(Object.keys(config).length ? { inferenceConfig: config } : {}), ...(request.effort !== null ? { outputConfig: { effort: request.effort } } : {}),
      ...(request.tools.length ? { toolConfig: { tools: request.tools.map((tool) => { const { name, description, schema } = toolParts(tool); return { toolSpec: { name, description: description || name, inputSchema: { json: schema } } }; }) } } : {}),
    };
  },
  read(payload) {
    const message = isDict(payload) && isDict(payload.output) && isDict(payload.output.message) ? payload.output.message : null;
    if (!isDict(payload) || !message || !Array.isArray(message.content)) throw new PyValueError("invalid provider response");
    const sink = new ReplySink(), signed: Dict[] = [];
    for (const row of message.content.filter(isDict)) {
      if (typeof row.text === "string") sink.say(row.text);
      else if (isDict(row.toolUse)) sink.append(sink.open(row.toolUse.toolUseId, row.toolUse.name), JSON.stringify(isDict(row.toolUse.input) ? row.toolUse.input : {}));
      else if (isDict(row.reasoningContent) && isDict(row.reasoningContent.reasoningText) && row.reasoningContent.reasoningText.signature) signed.push(block(String(row.reasoningContent.reasoningText.text ?? ""), String(row.reasoningContent.reasoningText.signature)));
    }
    const usage = usageOf(payload.usage);
    return { content: sink.text, tool_calls: sink.toolCalls(), _finish_reason: FINISH[String(payload.stopReason)] ?? "unknown", ...(usage ? { _usage: usage } : {}), ...(signed.length ? { _reasoning_blocks: signed } : {}) };
  },
  async readStream(response, options: WireStream): Promise<StreamResult> {
    const sink = new ReplySink(options), open = new Map<unknown, number>(), thoughts = new Map<unknown, { text: string; signature: string }>();
    let usage: Usage | null = null, finish: string | null = null;
    for await (const { headers, payload } of readFrames(response, options)) {
      const event = isDict(payload) ? payload : {}, at = event.contentBlockIndex;
      if (headers[":message-type"] === "exception" || headers[":message-type"] === "error") { const code = headers[":exception-type"] ?? headers[":error-code"] ?? headers[":event-type"] ?? "error"; raiseStreamError({ error: { status: STATUS[code] ?? 500, code, message: event.message ?? headers[":error-message"] ?? "" } }); }
      switch (headers[":event-type"]) {
        case "contentBlockStart": { const use = isDict(event.start) && isDict(event.start.toolUse) ? event.start.toolUse : null; if (use) open.set(at, sink.open(use.toolUseId, use.name)); break; }
        case "contentBlockDelta": {
          const delta = isDict(event.delta) ? event.delta : {}, thought = isDict(delta.reasoningContent) ? delta.reasoningContent : null;
          sink.say(delta.text);
          if (isDict(delta.toolUse) && typeof delta.toolUse.input === "string") sink.append(open.get(at) ?? -1, delta.toolUse.input);
          if (thought) { const row = thoughts.get(at) ?? { text: "", signature: "" }; if (typeof thought.text === "string") { row.text += thought.text; sink.think(thought.text); } if (typeof thought.signature === "string") row.signature += thought.signature; thoughts.set(at, row); }
          break;
        }
        case "messageStop": finish = FINISH[String(event.stopReason)] ?? "unknown"; break;
        // The counts come behind the end of the message.
        case "metadata": usage = usageOf(event.usage) ?? usage; break;
        default: break;
      }
    }
    if (finish === null) throw incompleteStream();
    const signed = [...thoughts.values()].filter((row) => row.signature).map((row) => block(row.text, row.signature));
    Object.assign(options.finishMetadata, { _finish_reason: finish }, signed.length ? { _reasoning_blocks: signed } : {});
    return { text: sink.text, calls: sink.toolCalls(), usage };
  },
};
