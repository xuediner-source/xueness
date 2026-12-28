/**
 * `OpenAICompatible`: chat-completions adapter with Python's validation,
 * payload, retry, deadline and parse semantics (`provider.py`).
 * Profile tests, compatibility tests and model discovery stay on the Python
 * side until the providers routes move.
 */
import { isDict, pyCasefold, pyGetItem, pyJsonDumps, pyTruthy } from "@xueness/contracts";
import { completeAttempts, postSpec, streamAttempts, type AttemptContext } from "./attempts.ts";
import { ProviderRequestError } from "./errors.ts";
import { ProviderConfigError, checkTransport, isThisComputer, pyUrlSplit, type SplitUrl } from "./endpoint.ts";
import { openAiMessages, providerCapabilities, type MediaBinding } from "./media.ts";
import { withReportedUsage, withRequestAttempts } from "./metadata.ts";
import { buildOpenAiPayload, effectiveOptions, knownReasoningLevels, resolveRuntimeOptions } from "./options.ts";
import { MAX_PROVIDER_RESPONSE_BYTES, loadsBody, readBody } from "./sse.ts";
import { resolveModelStreamIdleTimeoutMs } from "./stream-idle-timeout.ts";
import { contentText, readOpenAiStream, type StreamObservers } from "./streams.ts";
import { buildResponsesPayload, chatCompletionsUrl, isResponsesEndpoint, parseResponsesBody, readResponsesStream, responsesUrl } from "./openai-responses.ts";
import { normalizeNative } from "./tool-protocol.ts";
import { normalizeOpenAiCompatibleSystemMessages } from "./system-message-compat.ts";
import type { ModelRequestAdmission } from "./request-admission.ts";
import { withoutThinkTags } from "./think-tags.ts";
import { DeadlineExpired, SYSTEM_CLOCK, openWithRetry, raiseStreamError, type ProviderClock } from "./transport.ts";

type Dict = Record<string, unknown>;

/** Whether an endpoint accepts `stream_options.include_usage`, learned from its answers; keyed by base and model. */
const STREAM_USAGE = new Map<string, "accepted" | "rejected">();
/** Whether an endpoint accepts `response_format: {type: "json_object"}`, learned the same way. */
const JSON_FORMAT = new Map<string, "accepted" | "rejected">();
/** Forget what was learned about endpoints (tests; a server restarted with other settings is a new process anyway). */
export function resetEndpointProbes(): void { STREAM_USAGE.clear(); JSON_FORMAT.clear(); }
export const REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

export interface ProviderCallOptions {
  /** Cooperative cancellation: settles as `ProviderCancelled` (a user stop). */
  signal?: AbortSignal | null;
  /** Invocation-scoped media authority for `_media_refs` messages. */
  media?: MediaBinding | null;
  /** Standard-profile HTTP attempts (default 3); the agent's ZCode model retry sets 1 and owns retries. */
  transportAttempts?: number;
  /** Idle time allowed between complete stream data payloads. */
  streamIdleTimeoutMs?: number;
  /** A providers extension has already projected reasoning history once for this logical request. */
  reasoningHistoryNormalized?: boolean;
  /** Runtime-only per-attempt admission port, installed by the providers plugin. */
  modelRequestAdmission?: ModelRequestAdmission;
  /** Per-request generation overrides (e.g. Tavern roleplay preset sampling & reasoning effort). */
  temperature?: number | null;
  topP?: number | null;
  maxOutputTokens?: number | null;
  reasoningEffort?: string | null;
  /** Ids of the conversation's earlier tool calls: a server that uses one of them again gets a fresh id for the new call. */
  usedCallIds?: ReadonlySet<string>;
  /** Omit `"tools": []` when `tools` is empty (e.g. Magpie gateway & Tavern `noTools` roleplay). */
  omitEmptyTools?: boolean;
}

/** A caller's standard-profile attempt count, bounded to 1..3. */
export function transportAttempts(options: ProviderCallOptions): number {
  const value = options.transportAttempts;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 3 ? value : 3;
}

/** Shared adapter surface used by the agent loop. */
export interface ChatProvider {
  readonly model: string;
  readonly capabilities: ReadonlySet<string>;
  readonly runtimeProfile: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly toolCalling: string;
  /** Absolute run-loop deadline (monotonic seconds on the adapter clock). */
  requestDeadline: number | null;
  complete(messages: Dict[], tools: Dict[], options?: ProviderCallOptions): Promise<Dict>;
  stream(messages: Dict[], tools: Dict[], observers?: StreamObservers, options?: ProviderCallOptions): Promise<Dict>;
}

/** `_explicit_request_deadline`. */
export function explicitRequestDeadline(provider: { requestDeadline: unknown }): number | null {
  const deadline = provider.requestDeadline;
  if (deadline === null || deadline === undefined) return null;
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) throw new ProviderConfigError("invalid provider request deadline");
  return deadline;
}

export interface LightweightFields {
  lightweightOptions: unknown;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  requestDeadline: unknown;
}

/** `_lightweight_request_settings`: one inference's total deadline and attempt count. */
export function lightweightRequestSettings(provider: LightweightFields, clock: ProviderClock): [number, number] {
  const options = effectiveOptions({ value: provider.lightweightOptions, context: provider.contextWindow, output: provider.maxOutputTokens });
  const now = clock.now();
  let deadline = now + (options["requestTimeoutSeconds"] as number);
  const runDeadline = explicitRequestDeadline(provider);
  if (runDeadline !== null) deadline = Math.min(deadline, runDeadline);
  if (deadline <= now) throw new DeadlineExpired();
  return [deadline, 1 + (options["transportRetries"] as number)];
}

export interface OpenAiInit {
  base?: string | null;
  model?: string | null;
  key?: string | null;
  allowLoopbackHttp?: boolean | null;
  /** Plain HTTP to another machine in the person's own network. */
  allowLanHttp?: boolean | null;
  capabilities?: Iterable<string> | null;
  reasoningEffort?: string | null;
  runtimeProfile?: unknown;
  contextWindow?: unknown;
  maxOutputTokens?: unknown;
  toolCalling?: unknown;
  compatibility?: unknown;
  allowEmptyKey?: boolean | null;
  lightweightOptions?: unknown;
  /** The endpoint is already known to reject `stream_options.include_usage` (learned in an earlier process). */
  streamUsageRejected?: boolean;
  env?: NodeJS.ProcessEnv;
  clock?: ProviderClock;
}

export class OpenAICompatible implements ChatProvider {
  readonly protocol = "openai";
  readonly base: string;
  readonly model: string;
  readonly key: string;
  readonly runtimeProfile: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly toolCalling: string;
  readonly compatibility: Dict;
  readonly lightweightOptions: Dict;
  readonly reasoningEffort: string | null;
  readonly capabilities: ReadonlySet<string>;
  /**
   * Chat Completions carries a PDF as a base64 `file` part. A gateway that
   * rejects it answers 400, which the attempt loop reports as a request error;
   * the declaration is what makes Read attach the document in the first place.
   */
  readonly acceptsPdfDocuments = true;
  readonly allowLanHttp: boolean;
  requestDeadline: number | null = null;
  /** Called once when a stream shows whether the endpoint accepts `stream_options.include_usage`, so the host can remember it. */
  onStreamUsage: ((state: "accepted" | "rejected") => void) | null = null;
  readonly clock: ProviderClock;
  readonly #url: SplitUrl;
  readonly #responses: boolean;

  constructor(init: OpenAiInit = {}) {
    const env = init.env ?? process.env;
    this.clock = init.clock ?? SYSTEM_CLOCK;
    this.base = init.base || env["XUENESS_API_BASE"] || "";
    this.model = init.model || env["XUENESS_MODEL"] || "";
    this.key = init.key ?? env["XUENESS_API_KEY"] ?? "";
    const record: Dict = {
      runtimeProfile: init.runtimeProfile ?? "standard", toolCalling: init.toolCalling ?? "native",
      compatibility: init.compatibility ?? {}, lightweightOptions: init.lightweightOptions ?? {},
    };
    if (init.contextWindow !== undefined && init.contextWindow !== null) record["contextWindow"] = init.contextWindow;
    if (init.maxOutputTokens !== undefined && init.maxOutputTokens !== null) record["maxOutputTokens"] = init.maxOutputTokens;
    const options = resolveRuntimeOptions(record);
    this.runtimeProfile = options.runtime_profile;
    this.contextWindow = options.context_window;
    this.maxOutputTokens = options.max_output_tokens;
    this.toolCalling = options.tool_calling;
    this.compatibility = options.compatibility;
    this.lightweightOptions = options.lightweight_options;
    let allowLoopback = init.allowLoopbackHttp ?? null;
    let allowEmptyKey = init.allowEmptyKey ?? null;
    this.allowLanHttp = init.allowLanHttp === true;
    // Choosing the local runtime profile is an explicit opt-in for a loopback endpoint.
    if (this.runtimeProfile === "lightweight") {
      allowLoopback ??= true;
      allowEmptyKey ??= true;
    }
    const url = pyUrlSplit(this.base);
    const shape = "XUENESS_API_BASE must be an HTTPS origin/path without credentials or query";
    if (url.username || url.password || url.query || url.fragment || !url.hostname) throw new ProviderConfigError(shape, "address");
    const plain = checkTransport(url, { allowLoopbackHttp: allowLoopback, allowLanHttp: this.allowLanHttp, env }, shape);
    if (!this.model) throw new ProviderConfigError("XUENESS_MODEL and XUENESS_API_KEY must be set", "model");
    // Servers on this computer or in the own network usually ask for no key.
    if (!this.key && !((allowEmptyKey ?? plain) && (plain || isThisComputer(url.hostname)))) throw new ProviderConfigError("an empty API key is allowed only for a server on this computer or in your own network", "key");
    const effort = init.reasoningEffort ?? null;
    if (effort !== null && !REASONING_EFFORTS.has(effort)) throw new ProviderConfigError("unsupported reasoning effort");
    this.reasoningEffort = effort;
    this.capabilities = providerCapabilities(this.model, init.capabilities);
    this.#responses = isResponsesEndpoint(this.base);
    this.#url = pyUrlSplit(this.#responses ? responsesUrl(this.base) : chatCompletionsUrl(this.base));
    if (init.streamUsageRejected) STREAM_USAGE.set(`${this.base}\n${this.model}`, "rejected");
  }

  /** Current OpenAI reasoning families use `max_completion_tokens`. */
  defaultMaxTokensField(): string {
    return knownReasoningLevels(this.model).length ? "max_completion_tokens" : "max_tokens";
  }

  /**
   * A request asks for constrained JSON only when the prompt view marked it as a JSON tool-protocol
   * request (`_response_format` on its system message); other calls through a JSON-mode profile, such
   * as titles or summaries, answer in prose. The profile's `jsonResponseFormat` forces it on or off.
   */
  #wantsJsonObject(messages: Dict[]): boolean {
    return !this.#responses && this.runtimeProfile === "lightweight" && this.toolCalling === "json" && messages[0]?._response_format === "json_object"
      && this.compatibility.jsonResponseFormat !== false;
  }

  #body(messages: Dict[], tools: Dict[], stream: boolean, media: MediaBinding | null, streamUsage?: boolean, jsonObject?: boolean, callOptions?: ProviderCallOptions): Uint8Array {
    const constrained = this.#wantsJsonObject(messages)
      && (this.compatibility.jsonResponseFormat === true || (jsonObject ?? JSON_FORMAT.get(`${this.base}\n${this.model}`) === "accepted"));
    let maxOutputTokens = this.maxOutputTokens;
    if (typeof callOptions?.maxOutputTokens === "number" && Number.isInteger(callOptions.maxOutputTokens) && callOptions.maxOutputTokens >= 128) {
      const cap = this.contextWindow !== null ? Math.min(32768, Math.floor(this.contextWindow / 2)) : 32768;
      maxOutputTokens = Math.max(128, Math.min(cap, callOptions.maxOutputTokens));
    }
    const reasoningEffort = callOptions?.reasoningEffort !== undefined
      ? (callOptions.reasoningEffort !== null && REASONING_EFFORTS.has(callOptions.reasoningEffort) ? callOptions.reasoningEffort : null)
      : this.reasoningEffort;
    const sampling = callOptions && (callOptions.temperature != null || callOptions.topP != null)
      ? { temperature: callOptions.temperature, topP: callOptions.topP }
      : null;
    const effectiveToolCalling = callOptions?.omitEmptyTools && tools.length === 0 && this.toolCalling === "native"
      ? "plain"
      : this.toolCalling;
    const payload = buildOpenAiPayload({
      jsonObject: constrained,
      model: this.model, messages: normalizeOpenAiCompatibleSystemMessages(openAiMessages(messages, this, media)), tools, runtimeProfile: this.runtimeProfile,
      contextWindow: this.contextWindow, maxOutputTokens, toolCalling: effectiveToolCalling,
      compatibility: streamUsage === undefined ? this.compatibility : { ...this.compatibility, streamUsage }, stream, reasoningEffort,
      defaultMaxTokensField: this.defaultMaxTokensField(), lightweightOptions: this.lightweightOptions, sampling,
    });
    return Buffer.from(pyJsonDumps(this.#responses ? buildResponsesPayload(payload) : payload, { ensureAscii: true }), "utf8");
  }

  #spec(body: Uint8Array, timeout: number, deadline: number | null, signal: AbortSignal | null | undefined, streaming = false) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.key) headers["Authorization"] = `Bearer ${this.key}`;
    return postSpec({
      url: this.#url, headers, body, timeout, deadline, clock: this.clock, signal, streaming,
      ...(isThisComputer(this.#url.hostname) ? { proxy: null } : {}),
    });
  }

  async complete(messages: Dict[], tools: Dict[], options: ProviderCallOptions = {}): Promise<Dict> {
    const body = this.#body(messages, tools, false, options.media ?? null, undefined, undefined, options);
    if (this.runtimeProfile === "lightweight") {
      const [deadline, attempts] = lightweightRequestSettings(this, this.clock);
      return this.requestJson(body, { attempts, absoluteDeadline: deadline, signal: options.signal, usedCallIds: options.usedCallIds });
    }
    const deadline = explicitRequestDeadline(this);
    return this.requestJson(body, { attempts: transportAttempts(options), absoluteDeadline: deadline, signal: options.signal, usedCallIds: options.usedCallIds });
  }

  /** `_request_json`: bounded attempts for a non-streamed completion. */
  async requestJson(body: Uint8Array, input: {
    timeout?: number; attempts?: number; totalTimeout?: number | null; absoluteDeadline?: number | null;
    maxResponseBytes?: number; signal?: AbortSignal | null; usedCallIds?: ReadonlySet<string>;
  }): Promise<Dict> {
    const timeout = input.timeout ?? 40;
    const absolute = input.absoluteDeadline ?? null;
    let deadline = input.totalTimeout !== undefined && input.totalTimeout !== null ? this.clock.now() + input.totalTimeout : absolute;
    if (absolute !== null) deadline = deadline !== null ? Math.min(deadline, absolute) : absolute;
    const maxBytes = input.maxResponseBytes ?? MAX_PROVIDER_RESPONSE_BYTES;
    return completeAttempts({
      attempts: input.attempts ?? 3, deadline, clock: this.clock, signal: input.signal,
      run: async ({ attempt, remaining }) => {
        const openTimeout = remaining === null ? timeout : Math.min(timeout, remaining);
        const response = await openWithRetry(this.#spec(body, openTimeout, deadline, input.signal));
        let raw: Buffer;
        try {
          raw = await readBody(response, maxBytes);
        } finally {
          response.close();
        }
        const parsed = loadsBody(raw);
        return this.#parseJson(parsed, attempt + 1, input.usedCallIds);
      },
    });
  }

  #parseJson(payload: unknown, attempts: number, usedCallIds?: ReadonlySet<string>): Dict {
    // Some gateways answer 200 and put the refusal into the body.
    if (isDict(payload) && pyTruthy(payload["error"]) && !pyTruthy(payload["choices"]) && !pyTruthy(payload["output"])) raiseStreamError(payload);
    const message = this.#responses ? parseResponsesBody(payload) : withReportedUsage(pyGetItem(pyGetItem(pyGetItem(payload, "choices"), 0), "message"), payload);
    const plain = isDict(message) && (Array.isArray(message.content) || typeof message.content === "string") ? { ...message, content: withoutThinkTags(contentText(message.content).text) } : message;
    return normalizeNative(withRequestAttempts(plain, attempts), usedCallIds) as Dict;
  }

  async stream(messages: Dict[], tools: Dict[], observers: StreamObservers = {}, options: ProviderCallOptions = {}): Promise<Dict> {
    let deadline: number | null;
    let attempts = transportAttempts(options);
    if (this.runtimeProfile === "lightweight") [deadline, attempts] = lightweightRequestSettings(this, this.clock);
    else deadline = explicitRequestDeadline(this);
    const run = (body: Uint8Array): Promise<Dict> => streamAttempts({
      attempts, deadline, clock: this.clock, signal: options.signal,
      run: (context) => this.#streamAttempt(body, deadline, context, observers, options),
    });
    // Every profile's streams ask for usage (budget calibration and usage reporting) unless the profile says otherwise.
    // A server that answers 400/422 is asked once more without the field; it is remembered as rejecting the field
    // only when that retry succeeds, so an unrelated bad request costs one extra request and is not misrecorded.
    const endpoint = `${this.base}\n${this.model}`;
    const usageProbe = !this.#responses && !Object.hasOwn(this.compatibility, "streamUsage") && STREAM_USAGE.get(endpoint) !== "rejected";
    // JSON tool mode also asks for constrained output, under the same rule: a server that rejects the
    // field is asked again without it and remembered. The profile setting skips the probe either way.
    const formatProbe = this.#wantsJsonObject(messages) && !Object.hasOwn(this.compatibility, "jsonResponseFormat") && JSON_FORMAT.get(endpoint) !== "rejected";
    let usage: boolean | undefined = usageProbe ? true : !Object.hasOwn(this.compatibility, "streamUsage") && STREAM_USAGE.get(endpoint) === "rejected" ? false : undefined;
    let format: boolean | undefined = formatProbe ? true : undefined;
    if (!usageProbe && !formatProbe) return run(this.#body(messages, tools, true, options.media ?? null, usage, undefined, options));
    let droppedFormat = false, droppedUsage = false;
    for (;;) {
      try {
        const result = await run(this.#body(messages, tools, true, options.media ?? null, usage, format, options));
        if (droppedUsage) { STREAM_USAGE.set(endpoint, "rejected"); this.onStreamUsage?.("rejected"); }
        else if (usageProbe) STREAM_USAGE.set(endpoint, "accepted");
        // Dropping both fields does not say which one the server refused: the format is asked again next time, alone.
        if (format === true) JSON_FORMAT.set(endpoint, "accepted");
        else if (droppedFormat && !droppedUsage) JSON_FORMAT.set(endpoint, "rejected");
        return result;
      } catch (error) {
        const rejected = error instanceof ProviderRequestError && (error.status === 400 || error.status === 422) && !error.contextOverflow && !error.reasoningSignatureRejected;
        if (!rejected) throw error;
        if (format === true && JSON_FORMAT.get(endpoint) !== "accepted") { format = false; droppedFormat = true; continue; }
        if (usage === true && usageProbe && STREAM_USAGE.get(endpoint) !== "accepted") { usage = false; droppedUsage = true; continue; }
        throw error;
      }
    }
  }

  async #streamAttempt(body: Uint8Array, deadline: number | null, context: AttemptContext, observers: StreamObservers,
    { signal, streamIdleTimeoutMs, usedCallIds }: ProviderCallOptions): Promise<Dict> {
    const timeout = context.remaining ?? 40;
    const response = await openWithRetry(this.#spec(body, timeout, deadline, signal, true), context.delivered);
    try {
      const effectiveStreamTimeoutMs = resolveModelStreamIdleTimeoutMs({
        baseTimeoutMs: streamIdleTimeoutMs, retryNumber: context.attempt,
      });
      if (effectiveStreamTimeoutMs > 0) response.setIdleTimeout(Math.max(40_000, effectiveStreamTimeoutMs));
      const contentType = response.header("content-type") ?? "";
      if (!pyCasefold(contentType).includes("text/event-stream")) {
        return this.#parseJson(loadsBody(await readBody(response)), context.attempt + 1, usedCallIds);
      }
      const metadata: Dict = {};
      const parser = this.#responses ? readResponsesStream : readOpenAiStream;
      const { text, calls, usage } = await parser(response, {
        ...observers, markDelivered: context.markDelivered, finishMetadata: metadata,
        idleTimeoutMs: effectiveStreamTimeoutMs, signal, usedCallIds,
      });
      const result: Dict = { content: text, tool_calls: calls, ...metadata };
      if (usage && Object.keys(usage).length) result["_usage"] = usage;
      return normalizeNative(withRequestAttempts(result, context.attempt + 1)) as Dict;
    } finally {
      response.close();
    }
  }
}
