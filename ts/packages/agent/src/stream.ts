import { isDict, uuid4Hex } from "@xueness/contracts";
import type { StreamObservers, ToolSnapshot } from "@xueness/providers";
import { ProviderCancelled } from "@xueness/providers";
import { boundReasoning, settleReasoningTiming } from "@xueness/sessions";
import type { AcceptedCallLike, DiscardedFragment } from "./accepted-call-ledger.ts";
import type { AgentContext, Row } from "./types.ts";

const TEXT_CODEPOINT_LIMIT = 24000;
const RAW_TEXT_CODEPOINT_LIMIT = TEXT_CODEPOINT_LIMIT * 6;
const REASONING_CODEPOINT_LIMIT = 32000;

function sliceCodepoints(text: string, limit: number): { text: string; count: number; truncated: boolean } {
  if (!text) return { text: "", count: 0, truncated: false };
  if (limit <= 0) return { text: "", count: 0, truncated: true };
  let count = 0;
  let index = 0;
  while (index < text.length) {
    if (count >= limit) return { text: text.slice(0, index), count, truncated: true };
    const code = text.charCodeAt(index);
    const step = code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff ? 2 : 1;
    index += step;
    count += 1;
  }
  return { text, count, truncated: false };
}

const stamp = (): string => new Date().toISOString().replace(/Z$/, "+00:00");
export function closeReasoning(record: unknown): void {
  if (isDict(record) && record.reasoning_started_at && !record.reasoning_ended_at) record.reasoning_ended_at = stamp();
}
export function archiveStream(context: AgentContext, record: Row): void {
  if (!record.id) return;
  closeReasoning(record);
  if (!Array.isArray(context.session.stream_history)) context.session.stream_history = [];
  const history = context.session.stream_history as Row[];
  const index = history.findIndex((item) => isDict(item) && item.id === record.id);
  if (index < 0) history.push({ ...record });
  else if (record.status === "completed" && history[index]!.status !== "completed") history[index] = { ...record };
  history.splice(0, Math.max(0, history.length - 20));
}

/** A new reply shows up on disk quickly; after that a snapshot a second is enough. Viewers in this process read the live session. */
const FIRST_PROGRESS_MS = 200, PROGRESS_MS = 1000;
/** How long a tool's input is written before it is shown without any text ahead of it. */
const PRELUDE_SHOWN_MS = 700;

/** One request's bounded progress; its snapshots are serialized and coalesced, and only its end is a logged revision. */
export class RequestStream {
  readonly record: Row;
  readonly #context: AgentContext;
  readonly #showReasoning: boolean;
  readonly #transform: ((accumulated: string) => string) | undefined;
  readonly #observe: ((text: string, reasoning: boolean) => void) | undefined;
  readonly #observeTool: ((snapshot: ToolSnapshot, streamId: string) => void) | undefined;
  #rawText = "";
  #textCodepoints = 0;
  #rawTextCodepoints = 0;
  #reasoningCodepoints = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #saves: Promise<void> = Promise.resolve();
  #progressed = false;
  #closed = false;
  #committed = false;
  #toolPrelude = new Map<string, ToolSnapshot>();
  #preludeSince: number | null = null;
  #acceptedCalls: AcceptedCallLike[] = [];
  #discardedFragments: DiscardedFragment[] = [];
  readonly #observerStarted = performance.now();
  readonly #diagnostics: Row = { textChunks: 0, textChars: 0, reasoningChunks: 0, reasoningChars: 0, toolSnapshots: 0 };
  constructor(context: AgentContext, showReasoning: boolean, transform?: (accumulated: string) => string, observe?: (text: string, reasoning: boolean) => void, observeTool?: (snapshot: ToolSnapshot, streamId: string) => void) {
    this.#context = context; this.#showReasoning = showReasoning;
    this.#transform = transform;
    this.#observe = observe;
    this.#observeTool = observeTool;
    this.record = { id: uuid4Hex(), text: "", truncated: false, interrupted: false, status: "streaming" };
    if (showReasoning) this.record.reasoning = "";
  }
  async start(): Promise<void> {
    const previous = this.#context.session.streaming;
    if (isDict(previous) && previous.interrupted) archiveStream(this.#context, previous);
    delete this.#context.session.tool_activity;
    this.#context.session.streaming = this.record;
    await this.#context.save();
  }
  get committed(): boolean { return this.#committed; }
  get diagnostics(): Row { return { ...this.#diagnostics }; }
  #count(text: string, reasoning: boolean): void {
    const chunks = reasoning ? "reasoningChunks" : "textChunks", chars = reasoning ? "reasoningChars" : "textChars";
    this.#diagnostics[chunks] = Number(this.#diagnostics[chunks]) + 1;
    this.#diagnostics[chars] = Number(this.#diagnostics[chars]) + text.length;
    this.#diagnostics[reasoning ? "firstReasoningMs" : "firstTextMs"] ??= Math.max(0, performance.now() - this.#observerStarted);
  }
  #toolKey(snapshot: ToolSnapshot): string {
    if (snapshot.index !== null && snapshot.index !== undefined) return `index:${typeof snapshot.index}:${String(snapshot.index)}`;
    if (snapshot.call_id !== null && snapshot.call_id !== undefined) return `id:${String(snapshot.call_id)}`;
    return `anonymous:${this.#toolPrelude.size}`;
  }
  #deliverTool(snapshot: ToolSnapshot): void {
    this.#observeTool?.(snapshot, String(this.record.id)); this.#schedule();
  }
  #commit(): void {
    if (this.#committed) return;
    this.#committed = true;
    const snapshots = [...this.#toolPrelude.values()];
    this.#toolPrelude.clear();
    // Committed prelude snapshots were accepted by the stream (C-MDL-03): they
    // enter the ledger view; discard tracking only keeps unaccepted fragments.
    for (const snapshot of snapshots) {
      if (typeof snapshot.call_id === "string" && snapshot.call_id) this.#acceptedCalls.push({ id: snapshot.call_id, name: snapshot.name });
      this.#deliverTool(snapshot);
    }
  }
  accept(response: Row): void {
    if (Array.isArray(response.tool_calls) && response.tool_calls.length > 0) {
      this.#commit();
      for (const call of response.tool_calls as Row[]) {
        if (typeof call.id === "string" && call.id) this.#acceptedCalls.push({ id: call.id, name: isDict(call.function) && typeof call.function.name === "string" ? call.function.name : "" });
      }
    } else if (!this.#committed) this.discardPrelude();
  }
  discardPrelude(): void {
    for (const snapshot of this.#toolPrelude.values()) {
      if (typeof snapshot.call_id === "string" && snapshot.call_id) this.#discardedFragments.push({ id: snapshot.call_id, name: typeof snapshot.name === "string" ? snapshot.name : undefined });
    }
    this.#toolPrelude.clear();
  }
  /** Accepted tool calls of this stream (committed prelude + accepted response calls). */
  acceptedToolCalls(): readonly AcceptedCallLike[] { return [...this.#acceptedCalls]; }
  /** Unaccepted partial tool_use fragments (captured discards plus a still-live prelude); never executed. */
  discardedPreludeFragments(): DiscardedFragment[] {
    const fragments = [...this.#discardedFragments];
    if (!this.#committed) {
      for (const snapshot of this.#toolPrelude.values()) {
        if (typeof snapshot.call_id === "string" && snapshot.call_id) fragments.push({ id: snapshot.call_id, name: typeof snapshot.name === "string" ? snapshot.name : undefined });
      }
    }
    return fragments;
  }
  #schedule(): void {
    if (this.#timer || this.#closed) return;
    this.#timer = setTimeout(() => { this.#timer = null; this.#progress(); }, this.#progressed ? PROGRESS_MS : FIRST_PROGRESS_MS);
    this.#timer.unref();
  }
  /** Best effort: a missed snapshot is replaced by the next one, and the end of the reply is saved for real. */
  #progress(): void {
    this.#progressed = true;
    this.#saves = this.#saves.then(() => this.#context.saveProgress ? this.#context.saveProgress() : this.#context.save()).catch(() => undefined);
  }
  async #close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    closeReasoning(this.record); await this.#saves;
  }
  observers(): StreamObservers {
    return {
      onToolDelta: (snapshot) => {
        if (this.#closed || this.#context.signal.aborted || this.#context.options.shouldStop?.()) return;
        this.#diagnostics.toolSnapshots = Number(this.#diagnostics.toolSnapshots) + 1;
        if (this.#committed) { this.#deliverTool(snapshot); return; }
        this.#toolPrelude.set(this.#toolKey(snapshot), snapshot);
        // Many models write the input of a tool without a word before it. What lasts is shown; a request that fails at once is tried again unseen.
        this.#preludeSince ??= performance.now();
        if (performance.now() - this.#preludeSince >= PRELUDE_SHOWN_MS) for (const held of this.#toolPrelude.values()) this.#deliverTool(held);
      },
      onDelta: (chunk) => {
        if (typeof chunk !== "string" || !chunk || this.#closed) return;
        this.#count(chunk, false);
        this.#commit();
        closeReasoning(this.record);
        this.#observe?.(chunk, false);
        const current = String(this.record.text ?? "");
        if (this.#transform) {
          const rawAvailable = Math.max(0, RAW_TEXT_CODEPOINT_LIMIT - this.#rawTextCodepoints);
          if (rawAvailable > 0) {
            const rawSlice = sliceCodepoints(chunk, rawAvailable);
            if (rawSlice.text) {
              this.#rawText += rawSlice.text;
              this.#rawTextCodepoints += rawSlice.count;
              const transformed = sliceCodepoints(this.#transform(this.#rawText), TEXT_CODEPOINT_LIMIT);
              this.record.text = transformed.text;
              this.#textCodepoints = transformed.count;
              if (transformed.truncated) this.record.truncated = true;
            }
          }
          this.record.text_format = "markdown";
        } else {
          const available = Math.max(0, TEXT_CODEPOINT_LIMIT - this.#textCodepoints);
          const sliced = sliceCodepoints(chunk, available);
          if (sliced.text) {
            this.record.text = current + sliced.text;
            this.#textCodepoints += sliced.count;
          }
          if (sliced.truncated) this.record.truncated = true;
        }
        this.record.updated_at = stamp(); this.#schedule();
        const visible = String(this.record.text);
        if (!this.#transform || visible.startsWith(current) && visible.length > current.length) this.#context.emit({ type: "assistant_delta", text: this.#transform ? visible.slice(current.length) : chunk, stream_id: this.record.id });
        if (this.#context.signal.aborted || this.#context.options.shouldStop?.()) throw new ProviderCancelled("run stopped during provider stream");
      },
      onReasoningDelta: (chunk: unknown) => {
        if (typeof chunk !== "string" || !chunk || this.#closed) return;
        this.#count(chunk, true);
        this.#commit();
        if (!this.#showReasoning) {
          if (this.#context.signal.aborted || this.#context.options.shouldStop?.()) throw new ProviderCancelled("run stopped during provider reasoning stream");
          return;
        }
        if (!this.record.reasoning_started_at) this.record.reasoning_started_at = stamp();
        this.#observe?.(chunk, true);
        const current = String(this.record.reasoning ?? "");
        const available = Math.max(0, REASONING_CODEPOINT_LIMIT - this.#reasoningCodepoints);
        const sliced = sliceCodepoints(chunk, available);
        if (sliced.text) {
          this.record.reasoning = current + sliced.text;
          this.#reasoningCodepoints += sliced.count;
        }
        if (sliced.truncated) this.record.reasoning_truncated = true;
        this.record.updated_at = stamp(); this.#schedule();
        if (sliced.text) this.#context.emit({ type: "reasoning_delta", text: sliced.text, stream_id: this.record.id });
        if (this.#context.signal.aborted || this.#context.options.shouldStop?.()) throw new ProviderCancelled("run stopped during provider reasoning stream");
      },
    };
  }
  async flush(): Promise<void> { await this.#close(); await this.#context.save(); }
  async interrupt(): Promise<void> {
    this.record.interrupted = true; this.record.status = "interrupted";
    this.record.interrupted_at ??= stamp();
    await this.flush();
  }
  async finish(messageIndex: number | null, interrupted = false): Promise<void> {
    await this.#close();
    this.record.status = interrupted ? "interrupted" : "completed";
    if (interrupted) this.record.interrupted = true;
    if (messageIndex !== null) this.record.final_message_index = messageIndex;
    this.record.completed_at = stamp(); archiveStream(this.#context, this.record);
    if (messageIndex !== null && typeof this.record.reasoning === "string" && this.record.reasoning) {
      if (!Array.isArray(this.#context.session.reasoning_history)) this.#context.session.reasoning_history = [];
      const history = this.#context.session.reasoning_history as Row[];
      history.push({ message_index: messageIndex, text: sliceCodepoints(this.record.reasoning, REASONING_CODEPOINT_LIMIT).text });
      boundReasoning(this.#context.session);
    }
    delete this.#context.session.streaming; settleReasoningTiming(this.#context.session); await this.#context.save();
  }
}
