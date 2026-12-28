/**
 * Streaming reply parsers: `_read_openai_stream` and `_read_anthropic_stream`.
 * Python's operators are reproduced through the `py*` helpers so malformed
 * events fail with the same exception family (and therefore stage).
 */
import {
  PyTypeError, PyValueError, isDict, pyJsonLoads, pySlice, pyTruthy, pyTypeName,
} from "@xueness/contracts";
import { ProviderTransportError, notifyStreamCallback } from "./errors.ts";
import type { HttpResponse } from "./http.ts";
import { finishReason, reportedModel, reportedUsage, type Usage } from "./metadata.ts";
import { readSse } from "./sse.ts";
import { NativeCallAssembler, type AssembledCall } from "./native-calls.ts";
import { raiseStreamError } from "./transport.ts";
import { ThinkTagSplitter } from "./think-tags.ts";

type Dict = Record<string, unknown>;

export interface ToolSnapshot {
  index: unknown;
  call_id: unknown;
  name: unknown;
  partial_input: unknown;
  input_chars: number;
  truncated: boolean;
}

export interface StreamObservers {
  onDelta?: ((text: unknown) => unknown) | null;
  onReasoningDelta?: ((text: unknown) => unknown) | null;
  onToolDelta?: ((snapshot: ToolSnapshot) => unknown) | null;
  /** Every raw piece of a tool call's arguments; unlike snapshots it is unbounded and an error from it ends the stream. */
  onToolInput?: ((piece: ToolInputPiece) => unknown) | null;
}
export interface ToolInputPiece { key: string; delta: string }

export interface StreamResult {
  text: string;
  calls: Dict[];
  usage: Usage | null;
}

function get(record: Dict, key: string, fallback: unknown = null): unknown {
  return Object.hasOwn(record, key) ? record[key] : fallback;
}

/** Content as text, or in the parts some services send: `[{type: "thinking", thinking: […]}, {type: "text", text}]`. */
export function contentText(content: unknown): { text: string; thinking: string } {
  if (typeof content === "string") return { text: content, thinking: "" };
  let text = "", thinking = "";
  for (const part of Array.isArray(content) ? content : []) {
    if (typeof part === "string") text += part;
    else if (isDict(part) && part.type === "thinking") thinking += contentText(part.thinking).text;
    else if (isDict(part) && typeof part.text === "string") text += part.text;
  }
  return { text, thinking };
}

function sliceValue(value: unknown, count: number): unknown {
  if (typeof value === "string") return pySlice(value, count);
  if (Array.isArray(value)) return value.slice(0, count);
  throw new PyTypeError(`'${pyTypeName(value)}' object is not subscriptable`);
}

function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

/** O(delta) code-point counter & bounded 4096-code-point preview accumulator. */
export class ToolSnapshotTracker {
  #chars = 0;
  #preview = "";
  #previewChars = 0;
  #truncated = false;
  readonly #limit: number;

  constructor(limit = 4096) { this.#limit = limit; }

  append(delta: string): void {
    if (!delta) return;
    if (this.#truncated) {
      this.#chars += codePointCount(delta);
      return;
    }
    if (this.#previewChars + delta.length <= this.#limit) {
      const count = codePointCount(delta);
      this.#preview += delta;
      this.#previewChars += count;
      this.#chars += count;
      return;
    }
    const n = delta.length;
    let i = 0;
    let cutEnd = 0;
    while (i < n) {
      const code = delta.charCodeAt(i);
      const step = code >= 0xd800 && code <= 0xdbff && i + 1 < n
        && delta.charCodeAt(i + 1) >= 0xdc00 && delta.charCodeAt(i + 1) <= 0xdfff ? 2 : 1;
      this.#chars += 1;
      if (this.#previewChars < this.#limit) {
        this.#previewChars += 1;
        cutEnd = i + step;
      } else {
        this.#truncated = true;
      }
      i += step;
    }
    if (cutEnd > 0) this.#preview += delta.slice(0, cutEnd);
  }

  get preview(): string { return this.#preview; }
  get chars(): number { return this.#chars; }
  get truncated(): boolean { return this.#truncated; }
}

function lengthOf(value: unknown): number {
  if (typeof value === "string") return codePointCount(value);
  if (Array.isArray(value)) return value.length;
  if (isDict(value)) return Object.keys(value).length;
  throw new PyTypeError(`object of type '${pyTypeName(value)}' has no len()`);
}

/** `_notify_tool_snapshot`: display-only facts; a failing observer never loses the call. */
export function notifyToolSnapshot(
  callback: (snapshot: ToolSnapshot) => unknown, markDelivered: () => void,
  index: unknown, callId: unknown, name: unknown, args: unknown,
  tracker?: ToolSnapshotTracker,
): void {
  markDelivered();
  try {
    const partial = tracker ? tracker.preview : sliceValue(args, 4096);
    const chars = tracker ? tracker.chars : lengthOf(args);
    const truncated = tracker ? tracker.truncated : chars > 4096;
    callback({
      index, call_id: sliceValue(callId, 256), name: sliceValue(name, 128), partial_input: partial,
      input_chars: chars, truncated,
    });
  } catch {
    // Observers are display-only (Python's `except Exception: pass`).
  }
}

const incomplete = (message: string): ProviderTransportError => new ProviderTransportError("connection_failed", "ConnectionError", message);

export interface OpenAiStreamOptions extends StreamObservers {
  markDelivered: () => void;
  requireDone?: boolean;
  finishMetadata?: Dict | null;
  idleTimeoutMs?: number;
  signal?: AbortSignal | null;
  /** Ids of earlier calls of the conversation; a server that starts again at `call_0` gets new ones. */
  usedCallIds?: Iterable<string>;
}

/** `_read_openai_stream`: text, assembled native calls and usage. */
export async function readOpenAiStream(response: HttpResponse, options: OpenAiStreamOptions): Promise<StreamResult> {
  const { markDelivered, finishMetadata = null } = options;
  const textParts: string[] = [];
  const calls = new NativeCallAssembler(options.usedCallIds);
  const trackers = new Map<number, { tracker: ToolSnapshotTracker; seenLen: number }>();
  let finished = false;
  let doneMarker = false;
  let usage: Usage | null = null;
  const tags = new ThinkTagSplitter();
  const think = (thinking: string): void => {
    if (!thinking || !options.onReasoningDelta) return;
    markDelivered();
    notifyStreamCallback(options.onReasoningDelta, thinking);
  };
  const say = (content: string): void => {
    if (!content) return;
    textParts.push(content);
    markDelivered();
    if (options.onDelta) notifyStreamCallback(options.onDelta, content);
  };
  for await (const payload of readSse(response, { idleTimeoutMs: options.idleTimeoutMs, signal: options.signal })) {
    if (payload === "[DONE]") {
      finished = true;
      doneMarker = true;
      calls.close();
      break;
    }
    const item = pyJsonLoads(payload);
    if (!isDict(item)) throw new PyValueError("provider SSE event must be an object");
    if (get(item, "error") !== null) raiseStreamError(item);
    reportedModel(finishMetadata, get(item, "model"));
    const rawUsage = get(item, "usage");
    if (isDict(rawUsage)) usage = { ...(usage ?? {}), ...reportedUsage(rawUsage) };
    const rawChoices = get(item, "choices");
    const choices = pyTruthy(rawChoices) ? rawChoices : [];
    if (!Array.isArray(choices)) throw new PyValueError("provider SSE choices must be a list");
    if (!choices.length) continue;
    const choice = choices[0];
    if (!isDict(choice)) throw new PyValueError("invalid provider SSE choice");
    const rawDelta = get(choice, "delta");
    const delta = pyTruthy(rawDelta) ? rawDelta : {};
    if (!isDict(delta)) throw new PyValueError("provider SSE delta must be an object");
    if (finished && ["content", "tool_calls", "reasoning_content", "reasoning", "thinking"].some((key) => pyTruthy(get(delta, key)))) {
      throw new PyValueError("provider SSE payload after completion");
    }
    if (get(choice, "finish_reason") !== null) {
      finished = true;
      calls.close();
      if (finishMetadata) finishMetadata["_finish_reason"] = finishReason(choice["finish_reason"]);
    }
    // Compatible APIs name reasoning differently; it only reaches the opt-in observer.
    for (const key of ["reasoning_content", "reasoning", "thinking"]) {
      const reasoning = get(delta, key);
      if (typeof reasoning === "string") think(reasoning);
    }
    const { text: content, thinking } = contentText(get(delta, "content")), piece = tags.push(content);
    think(thinking + piece.thinking);
    say(piece.text);
    const fragments = get(delta, "tool_calls");
    if (fragments !== null) {
      const pieces = calls.add(fragments);
      if (options.onToolInput) for (const { key, piece } of pieces) if (piece) notifyStreamCallback(options.onToolInput, { key: String(key), delta: piece });
      if (options.onToolDelta) {
        for (const index of new Set(pieces.map(({ key }) => key))) {
          const call = calls.calls.get(index) as AssembledCall;
          let state = trackers.get(index);
          if (!state) {
            state = { tracker: new ToolSnapshotTracker(), seenLen: 0 };
            trackers.set(index, state);
          }
          const rawArgs = call.function.arguments;
          if (rawArgs.length > state.seenLen) {
            state.tracker.append(rawArgs.slice(state.seenLen));
            state.seenLen = rawArgs.length;
          }
          notifyToolSnapshot(options.onToolDelta, markDelivered, index, call.id, call.function.name, rawArgs, state.tracker);
        }
      }
    }
  }
  if (!finished) throw incomplete("incomplete provider stream");
  const last = tags.end();
  think(last.thinking);
  say(last.text);
  if (options.requireDone && !doneMarker) throw incomplete("provider stream ended without the required done marker");
  return { text: textParts.join(""), calls: calls.finish(true) as unknown as Dict[], usage };
}

export { readAnthropicStream } from "./anthropic-stream.ts";
export type { AnthropicStreamOptions } from "./anthropic-stream.ts";
