/**
 * Chat protocols beside the two historic ones. What differs between them is only how a request is written and how a
 * reply is read (`ChatWire`); deadlines, attempts, refusals and idle limits are the same for all of them and live here.
 */
import { PyValueError, isDict, pyJsonDumps } from "@xueness/contracts";
import { completeAttempts, postSpec, streamAttempts, type AttemptContext } from "./attempts.ts";
import { ProviderConfigError, checkTransport, isThisComputer, pyUrlSplit, type SplitUrl } from "./endpoint.ts";
import { ProviderRequestError, ProviderTransportError, notifyStreamCallback } from "./errors.ts";
import type { HttpResponse } from "./http.ts";
import { openAiMessages, providerCapabilities, type MediaBinding, type MediaProvider } from "./media.ts";
import { withRequestAttempts } from "./metadata.ts";
import { freshCallId } from "./native-calls.ts";
import { explicitRequestDeadline, lightweightRequestSettings, REASONING_EFFORTS, transportAttempts, type ChatProvider, type ProviderCallOptions } from "./openai.ts";
import { resolveRuntimeOptions } from "./options.ts";
import { reasoningOrigin, replayableReasoning, withReasoningMetadata } from "./reasoning-metadata.ts";
import { rejectionReason } from "./rejection.ts";
import { loadsBody, readBody } from "./sse.ts";
import { resolveModelStreamIdleTimeoutMs } from "./stream-idle-timeout.ts";
import { ToolSnapshotTracker, notifyToolSnapshot, type StreamObservers, type StreamResult } from "./streams.ts";
import { normalizeNative } from "./tool-protocol.ts";
import { SYSTEM_CLOCK, openWithRetry, type ProviderClock } from "./transport.ts";

type Dict = Record<string, unknown>;
export type Part = { kind: "text"; text: string } | { kind: "media"; mime: string; data: string; name: string };
export interface WireCall { id: string; name: string; input: Dict }
/** One row of the conversation without any protocol's spelling. */
export interface WireMessage {
  role: "system" | "user" | "assistant" | "tool";
  parts: Part[];
  calls: WireCall[];
  /** Of a tool's answer: the call it belongs to and the tool's name. */
  callId: string; tool: string;
  /** Signed thinking of this very model, to be handed back unchanged. */
  replay: Dict[];
}
export interface WireRequest {
  model: string; base: string; messages: readonly WireMessage[]; tools: readonly Dict[]; stream: boolean;
  maxOutputTokens: number | null; contextWindow: number | null; temperature: number | null; topP: number | null; seed: number | null;
  effort: string | null;
  /** Ask for the thinking to be shown; false once this model said that it has none. */
  thoughts: boolean;
}
export interface WireStream extends StreamObservers { markDelivered: () => void; finishMetadata: Dict; idleTimeoutMs?: number; signal?: AbortSignal | null }
export interface ChatWire {
  readonly protocol: string;
  /** Attachments the protocol can carry; what the model takes is the profile's to say. */
  readonly media: readonly string[];
  /** Attachments a model is known to take when the profile says nothing. */
  known?(model: string): readonly string[];
  /** Seconds the first byte may take; a server that loads the model first needs more. */
  readonly patience?: number;
  url(base: string, model: string, stream: boolean): string;
  headers(key: string): Record<string, string>;
  body(request: WireRequest): Dict;
  read(payload: unknown): Dict;
  readStream(response: HttpResponse, options: WireStream): Promise<StreamResult>;
}

const DATA_URL = /^data:([^;,]+);base64,([\s\S]*)$/u;
function partsOf(content: unknown): Part[] {
  if (typeof content === "string") return content.trim() ? [{ kind: "text", text: content }] : [];
  return (Array.isArray(content) ? content : []).filter(isDict).flatMap((part): Part[] => {
    if (part.type === "text") return typeof part.text === "string" && part.text.trim() ? [{ kind: "text", text: part.text }] : [];
    const file = isDict(part.file) ? part.file : null, address = part.type === "image_url" ? (isDict(part.image_url) ? part.image_url.url : part.image_url) : file?.file_data, found = typeof address === "string" ? DATA_URL.exec(address) : null;
    return found ? [{ kind: "media", mime: found[1]!, data: found[2]!, name: typeof file?.filename === "string" ? file.filename : "" }] : [];
  });
}
function inputOf(value: unknown): Dict {
  if (isDict(value)) return value;
  try { const parsed: unknown = JSON.parse(typeof value === "string" ? value : "{}"); return isDict(parsed) ? parsed : {}; } catch { return {}; }
}
/** The conversation in neutral rows; attachments are counted and checked like for every other adapter. */
export function wireMessages(messages: readonly Dict[], provider: MediaProvider & { model?: string; base?: string }, binding: MediaBinding | null = null): WireMessage[] {
  const origin = reasoningOrigin(provider), tools = new Map<string, string>();
  return openAiMessages(messages, provider, binding).map((row, index): WireMessage => {
    const source = messages[index]!, from = isDict(source._reasoning_origin) ? source._reasoning_origin : null, mine = from?.modelId === origin.modelId && from?.providerId === origin.providerId;
    const calls = (Array.isArray(row.tool_calls) ? row.tool_calls : []).filter(isDict).map((call): WireCall => { const fn = isDict(call.function) ? call.function : {}; return { id: String(call.id ?? ""), name: String(fn.name ?? ""), input: inputOf(fn.arguments) }; });
    for (const call of calls) tools.set(call.id, call.name);
    const callId = String(row.tool_call_id ?? ""), role = row.role === "assistant" || row.role === "tool" || row.role === "system" ? row.role : "user";
    return { role, parts: partsOf(row.content), calls, callId, tool: tools.get(callId) ?? String(row.name ?? "tool"), replay: mine ? replayableReasoning(source._reasoning_blocks) : [] };
  });
}
export const textOf = (message: WireMessage): string => message.parts.map((part) => part.kind === "text" ? part.text : "").filter(Boolean).join("\n\n");
/** A tool's description as every protocol needs it; which key takes the schema differs. */
export const toolParts = (tool: Dict): { name: string; description: string; schema: Dict } => {
  const fn = isDict(tool.function) ? tool.function : tool, { $schema: _dialect, ...schema } = isDict(fn.parameters) ? fn.parameters : { type: "object", properties: {} };
  return { name: String(fn.name ?? ""), description: typeof fn.description === "string" ? fn.description : "", schema };
};

/** Collects a reply while it comes and tells the observers, in the same way for all protocols. */
export class ReplySink {
  readonly #options: Partial<WireStream>;
  readonly #text: string[] = [];
  readonly calls: { id: string; name: string; input: string; tracker: ToolSnapshotTracker }[] = [];
  constructor(options: Partial<WireStream> = {}) { this.#options = options; }
  get text(): string { return this.#text.join(""); }
  say(text: unknown): void {
    if (typeof text !== "string" || !text) return;
    this.#text.push(text); this.#options.markDelivered?.();
    if (this.#options.onDelta) notifyStreamCallback(this.#options.onDelta, text);
  }
  think(text: unknown): void {
    if (typeof text !== "string" || !text || !this.#options.onReasoningDelta) return;
    this.#options.markDelivered?.(); notifyStreamCallback(this.#options.onReasoningDelta, text);
  }
  open(id: unknown, name: unknown): number {
    if (this.calls.length >= 128) throw new PyValueError("too many tool calls");
    const at = this.calls.push({ id: typeof id === "string" && id ? id : freshCallId(), name: typeof name === "string" ? name : "", input: "", tracker: new ToolSnapshotTracker() }) - 1;
    this.#show(at);
    return at;
  }
  append(at: number, piece: string): void {
    const call = this.calls[at];
    if (!call || !piece) return;
    call.input += piece; call.tracker.append(piece);
    if (this.#options.onToolInput) notifyStreamCallback(this.#options.onToolInput, { key: String(at), delta: piece });
    this.#show(at);
  }
  #show(at: number): void { const call = this.calls[at]!; if (this.#options.onToolDelta) notifyToolSnapshot(this.#options.onToolDelta, this.#options.markDelivered ?? (() => undefined), at, call.id, call.name, call.input, call.tracker); }
  toolCalls(): Dict[] { return this.calls.map(({ id, name, input }) => ({ id, type: "function", function: { name, arguments: input || "{}" } })); }
}
export const incompleteStream = (): ProviderTransportError => new ProviderTransportError("connection_failed", "ConnectionError", "incomplete provider stream");

/** Models that refused to be asked for their thinking, by address and name. */
const THOUGHTLESS = new Set<string>();
/** Forget what was learned about models (tests). */
export const forgetThoughtless = (): void => { THOUGHTLESS.clear(); };

export interface WireInit {
  wire: ChatWire; base: string; model: string; key: string;
  capabilities?: Iterable<string> | null; reasoningEffort?: string | null; runtimeProfile?: unknown; contextWindow?: unknown; maxOutputTokens?: unknown; lightweightOptions?: unknown;
  allowLoopbackHttp?: boolean | null; allowLanHttp?: boolean | null; env?: NodeJS.ProcessEnv; clock?: ProviderClock;
}

export class WireChat implements ChatProvider {
  readonly protocol: string;
  readonly base: string;
  readonly model: string;
  readonly key: string;
  readonly runtimeProfile: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly toolCalling = "native";
  readonly compatibility: Dict = {};
  readonly lightweightOptions: Dict;
  readonly reasoningEffort: string | null;
  readonly capabilities: ReadonlySet<string>;
  readonly acceptsPdfDocuments: boolean;
  requestDeadline: number | null = null;
  readonly clock: ProviderClock;
  readonly #init: WireInit;
  readonly #urls: Record<"whole" | "stream", SplitUrl>;

  constructor(init: WireInit) {
    const { wire } = init, base = init.base.trim().replace(/\/+$/u, ""), url = pyUrlSplit(base), shape = "the base address must be an HTTPS origin/path without credentials or query";
    if (url.username || url.password || url.query || url.fragment || !url.hostname) throw new ProviderConfigError(shape, "address");
    const plain = checkTransport(url, { allowLoopbackHttp: init.allowLoopbackHttp, allowLanHttp: init.allowLanHttp, ...(init.env ? { env: init.env } : {}) }, shape);
    if (!init.model) throw new ProviderConfigError("a model name is needed", "model");
    if (!init.key && !plain && !isThisComputer(url.hostname)) throw new ProviderConfigError("an empty API key is allowed only for a server on this computer or in your own network", "key");
    const effort = init.reasoningEffort ?? null;
    if (effort !== null && !REASONING_EFFORTS.has(effort)) throw new ProviderConfigError("unsupported reasoning effort");
    const options = resolveRuntimeOptions({
      runtimeProfile: init.runtimeProfile ?? "standard", lightweightOptions: init.lightweightOptions ?? {},
      ...(init.contextWindow !== undefined && init.contextWindow !== null ? { contextWindow: init.contextWindow } : {}), ...(init.maxOutputTokens !== undefined && init.maxOutputTokens !== null ? { maxOutputTokens: init.maxOutputTokens } : {}),
    }, wire.protocol);
    this.protocol = wire.protocol; this.base = base; this.model = init.model; this.key = init.key; this.reasoningEffort = effort; this.clock = init.clock ?? SYSTEM_CLOCK; this.#init = init;
    this.runtimeProfile = options.runtime_profile; this.contextWindow = options.context_window; this.maxOutputTokens = options.max_output_tokens; this.lightweightOptions = options.lightweight_options;
    const declared = init.capabilities ? new Set(init.capabilities) : new Set([...providerCapabilities(init.model, undefined), ...wire.known?.(init.model) ?? []]);
    this.capabilities = new Set([...declared].filter((item) => wire.media.includes(item)));
    this.acceptsPdfDocuments = wire.media.includes("pdf");
    this.#urls = { whole: pyUrlSplit(wire.url(base, init.model, false)), stream: pyUrlSplit(wire.url(base, init.model, true)) };
  }

  /** The same model with another limit for its answer. */
  withOutputLimit(maxOutputTokens: number): WireChat { return new WireChat({ ...this.#init, maxOutputTokens }); }

  #body(messages: Dict[], tools: Dict[], stream: boolean, options: ProviderCallOptions, thoughts: boolean): Uint8Array {
    const number = (value: unknown, low: number, high: number): number | null => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high ? value : null, local = this.runtimeProfile === "lightweight" ? this.lightweightOptions : {};
    let limit = this.maxOutputTokens;
    if (typeof options.maxOutputTokens === "number" && Number.isInteger(options.maxOutputTokens) && options.maxOutputTokens >= 128) limit = Math.min(options.maxOutputTokens, this.contextWindow !== null ? Math.min(32768, Math.floor(this.contextWindow / 2)) : 32768);
    const effort = options.reasoningEffort === undefined ? this.reasoningEffort : options.reasoningEffort !== null && REASONING_EFFORTS.has(options.reasoningEffort) ? options.reasoningEffort : null;
    const body = this.#init.wire.body({
      model: this.model, base: this.base, stream, tools, messages: wireMessages(messages, this, options.media ?? null), maxOutputTokens: limit, contextWindow: this.contextWindow, effort, thoughts,
      temperature: number(options.temperature ?? local.temperature, 0, 2), topP: number(options.topP ?? local.topP, 0.000001, 1), seed: number(local.seed, 0, 2147483647),
    });
    return Buffer.from(pyJsonDumps(body, { ensureAscii: true }), "utf8");
  }
  /**
   * Thinking is asked for by default, because it is worth seeing. A model without any refuses the whole request; it is
   * then asked once more without and remembered. An effort somebody chose is never dropped silently.
   */
  async #ask(messages: Dict[], tools: Dict[], stream: boolean, options: ProviderCallOptions, send: (body: Uint8Array) => Promise<Dict>): Promise<Dict> {
    const name = `${this.base}\n${this.model}`, known = THOUGHTLESS.has(name), chosen = (options.reasoningEffort === undefined ? this.reasoningEffort : options.reasoningEffort) !== null;
    try { return await send(this.#body(messages, tools, stream, options, !known)); }
    catch (error) {
      if (known || chosen || !(error instanceof ProviderRequestError) || error.status !== 400 || !/think|thought|reasoning/iu.test(rejectionReason(error) ?? "")) throw error;
      const result = await send(this.#body(messages, tools, stream, options, false));
      THOUGHTLESS.add(name);
      return result;
    }
  }
  #limits(options: ProviderCallOptions): [deadline: number | null, attempts: number] {
    return this.runtimeProfile === "lightweight" ? lightweightRequestSettings(this, this.clock) : [explicitRequestDeadline(this), transportAttempts(options)];
  }
  #open(body: Uint8Array, stream: boolean, context: AttemptContext, deadline: number | null, signal: AbortSignal | null | undefined): Promise<HttpResponse> {
    const url = this.#urls[stream ? "stream" : "whole"], patience = this.#init.wire.patience ?? 40;
    return openWithRetry(postSpec({
      url, headers: { "Content-Type": "application/json", ...this.#init.wire.headers(this.key) }, body, timeout: Math.min(context.remaining ?? Infinity, stream ? patience : Math.max(patience, 120)), deadline, clock: this.clock, signal, streaming: stream,
      ...(isThisComputer(url.hostname) ? { proxy: null } : {}),
    }), context.delivered);
  }
  #result(reply: Dict, attempts: number, options: ProviderCallOptions): Dict { return withReasoningMetadata(normalizeNative(withRequestAttempts(reply, attempts), options.usedCallIds) as Dict, this); }

  async complete(messages: Dict[], tools: Dict[], options: ProviderCallOptions = {}): Promise<Dict> {
    const [deadline, attempts] = this.#limits(options), { signal } = options;
    return this.#ask(messages, tools, false, options, (body) => completeAttempts({ attempts, deadline, clock: this.clock, signal, run: async (context) => {
      const response = await this.#open(body, false, context, deadline, signal);
      let raw: Buffer;
      try { raw = await readBody(response); } finally { response.close(); }
      return this.#result(this.#init.wire.read(loadsBody(raw)), context.attempt + 1, options);
    } }));
  }
  async stream(messages: Dict[], tools: Dict[], observers: StreamObservers = {}, options: ProviderCallOptions = {}): Promise<Dict> {
    const [deadline, attempts] = this.#limits(options), { signal } = options;
    return this.#ask(messages, tools, true, options, (body) => streamAttempts({ attempts, deadline, clock: this.clock, signal, run: async (context) => {
      const response = await this.#open(body, true, context, deadline, signal);
      try {
        const idleTimeoutMs = resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: options.streamIdleTimeoutMs, retryNumber: context.attempt }), finishMetadata: Dict = {};
        if (idleTimeoutMs > 0) response.setIdleTimeout(Math.max(40_000, idleTimeoutMs));
        const { text, calls, usage } = await this.#init.wire.readStream(response, { ...observers, markDelivered: context.markDelivered, finishMetadata, idleTimeoutMs, signal });
        return this.#result({ content: text, tool_calls: calls, ...finishMetadata, ...(usage && Object.keys(usage).length ? { _usage: usage } : {}) }, context.attempt + 1, options);
      } finally { response.close(); }
    } }));
  }
}
