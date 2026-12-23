/**
 * Detects a reply that has degenerated into a loop while it is still streaming.
 *
 * Rules and thresholds follow ZCode v4.2.0 `core/src/runtime/helpers/repetition-loop.ts`
 * and its design notes §5 (Apache-2.0, Copyright 2026 Z.AI Co., Ltd.): each output
 * stream is checked on its own, on text only, so no provider logprobs are needed.
 * Ordinary prose deflates to about 0.4–0.5 of its size, a regular table to about
 * 0.15 and a word repeated over and over to about 0.01.
 */
import { deflateSync } from "node:zlib";
import { ModelRepetitionError, type RepetitionStream } from "./errors.ts";
import type { StreamObservers } from "./streams.ts";

const WINDOW_CHARS = 4_000;
const STEP_CHARS = 256;
const LOOP_RATIO = 0.08;
const DUPLICATE_CALLS = 5;
/** Only the tail matters; a 128k-token reply is not kept in memory twice. */
const KEEP_CHARS = WINDOW_CHARS * 2;
const TRIM_CHARS = WINDOW_CHARS * 4;

interface Buffer_ { text: string; nextCheck: number }

export class RepetitionDetector {
  readonly #buffers = new Map<string, Buffer_>();
  #chars = 0;

  /** Throws `ModelRepetitionError` once the last 4,000 characters of one stream are a loop. */
  observe(stream: RepetitionStream, key: string, delta: string): void {
    if (!delta) return;
    this.#chars += delta.length;
    const id = `${stream}:${key}`;
    const buffer = this.#buffers.get(id) ?? { text: "", nextCheck: WINDOW_CHARS };
    buffer.text += delta;
    if (buffer.text.length > TRIM_CHARS) {
      const dropped = buffer.text.length - KEEP_CHARS;
      buffer.text = buffer.text.slice(dropped);
      buffer.nextCheck = Math.max(WINDOW_CHARS, buffer.nextCheck - dropped);
    }
    this.#buffers.set(id, buffer);
    while (buffer.text.length >= buffer.nextCheck) {
      const end = buffer.nextCheck;
      buffer.nextCheck += STEP_CHARS;
      if (deflatedRatio(buffer.text.slice(end - WINDOW_CHARS, end)) < LOOP_RATIO) throw new ModelRepetitionError(stream, this.#chars);
    }
  }

  /** The same call, name and input alike, five times in one reply. */
  calls(calls: unknown): void {
    if (!Array.isArray(calls) || calls.length < DUPLICATE_CALLS) return;
    const seen = new Map<string, number>();
    for (const call of calls as { function?: { name?: unknown; arguments?: unknown } }[]) {
      const input = call?.function?.arguments;
      const signature = `${String(call?.function?.name ?? "")}:${typeof input === "string" ? input : JSON.stringify(input ?? null)}`;
      const count = (seen.get(signature) ?? 0) + 1;
      seen.set(signature, count);
      if (count >= DUPLICATE_CALLS) throw new ModelRepetitionError("tool_calls", this.#chars);
    }
  }
}

/** The caller's observers first (what the user saw stays recorded), then the check. */
export function withRepetitionCheck(observers: StreamObservers, detector: RepetitionDetector): StreamObservers {
  return {
    ...observers,
    onDelta: (text) => { observers.onDelta?.(text); if (typeof text === "string") detector.observe("text", "text", text); },
    onReasoningDelta: (text) => { observers.onReasoningDelta?.(text); if (typeof text === "string") detector.observe("reasoning", "reasoning", text); },
    onToolInput: (piece) => { observers.onToolInput?.(piece); detector.observe("tool_input", piece.key, piece.delta); },
  };
}

function deflatedRatio(window: string): number {
  const bytes = Buffer.from(window, "utf8");
  return bytes.byteLength ? deflateSync(bytes, { level: 6 }).byteLength / bytes.byteLength : 1;
}
