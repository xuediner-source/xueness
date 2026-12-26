/**
 * ZCode-aligned turn-loop guards, adapted from ZCode v3.15.1 core runtime
 * (`runtime/helpers/model-anomaly.ts`, `runtime/methods/turn-output-token-continuation.ts`;
 * Apache-2.0, Copyright 2026 Z.AI Co., Ltd.). Repeated identical tool calls or results
 * add a reminder, and an output-token cut resumes with a turn-local prompt at most three
 * times. Xueness adds one brake of its own: a model that keeps making the very same call
 * after the reminders is paused (`stuckOnCall`); small local models do get caught in this.
 */
import { createHash } from "node:crypto";
import { argumentsObject } from "@xueness/providers";
import type { Row } from "./types.ts";

/** Said once in a turn that would end without a word; small models do that, mostly right after a tool's result. */
export const EMPTY_ANSWER_PROMPT = "Your last reply was empty. If the task is done, tell the user what you found or did, in their language. If it is not, take the next step now.";
export const OUTPUT_TOKEN_CONTINUE_PROMPT = "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.";
export const MAX_OUTPUT_TOKEN_CONTINUATIONS = 3;
const OUTPUT_LIMIT_RAW_REASONS = new Set(["max_tokens", "max_output_tokens", "model_context_window_exceeded"]);
const REPEATED_TOOL_CALL_THRESHOLD = 3;
const MAX_ANOMALY_WARNINGS_PER_TURN = 3;

/** A successful response cut by the output budget (normalized `length` or a raw provider limit reason). */
export function isOutputTokenLimit(finish: string | null, raw: unknown): boolean {
  return finish === "length" || typeof raw === "string" && OUTPUT_LIMIT_RAW_REASONS.has(raw);
}

/** Inserts the turn-local continuation prompt after each recorded partial; prompts are never persisted. */
export function withContinuationPrompts(messages: Row[], anchors: ReadonlySet<string>): Row[] {
  if (!anchors.size) return messages;
  let inserted = false;
  const result = messages.flatMap((message) => {
    if (typeof message._message_id !== "string" || !anchors.has(message._message_id)) return [message];
    inserted = true; return [message, { role: "user", content: OUTPUT_TOKEN_CONTINUE_PROMPT }];
  });
  return inserted ? result : [...messages, { role: "user", content: OUTPUT_TOKEN_CONTINUE_PROMPT }];
}

export interface RepeatedCallState { signature?: string; streak: number; warnings: number }

/** Per-call streak of identical name+input; the third repeat yields a reminder, at most three per turn. */
export function repeatedToolCallReminders(calls: Row[], state: RepeatedCallState): string[] {
  const reminders: string[] = [];
  for (const call of calls) {
    const fn = (call.function ?? {}) as Row;
    const name = String(fn.name ?? "");
    let input: unknown;
    try { input = argumentsObject(fn.arguments); } catch { input = fn.arguments ?? null; }
    const signature = `${JSON.stringify(name)}:${stableJson(input)}`;
    if (state.signature === signature) state.streak += 1; else { state.signature = signature; state.streak = 1; }
    if (state.streak !== REPEATED_TOOL_CALL_THRESHOLD || state.warnings >= MAX_ANOMALY_WARNINGS_PER_TURN) continue;
    state.warnings += 1;
    reminders.push([
      `You have called ${name} with the same input ${state.streak} times in a row.`,
      "Do not repeat the exact same tool call again unless the user explicitly asked you to retry it unchanged.",
      "Use the existing result to take a different next step, explain the blocker, or ask the user for guidance.",
    ].join("\n"));
  }
  return reminders;
}

/** Identical calls in a row after which the turn pauses: a reminder at the third did not help, and nothing will change. */
export const REPEATED_CALL_LIMIT = 25;
/** Waiting for something means asking again with the same words. */
const WAITING = /(?:_poll|_output|_collect|_wait|_status|_read|_list)$|^(?:task_|exec_|workflow_|swarm_|browser_|computer_|os_)|^mcp__/u;
export function stuckOnCall(calls: Row[], state: RepeatedCallState, limit = REPEATED_CALL_LIMIT): string | null {
  const name = String(((calls.at(-1)?.function ?? {}) as Row).name ?? "");
  return state.streak >= limit && name && !WAITING.test(name) ? name : null;
}

const RESULT_WINDOW = 10;
/** Tools whose repeated call can only answer the same thing; polling and task tools are meant to be called again. */
const DETERMINISTIC = /^(?:read|list|glob|grep|edit|write|apply_patch|exec|remote_exec|web_fetch|web_search|image_search|office_read|skill_read|xops_\w+)$/u;
const VOLATILE = new Set(["evidence_id", "timing", "durationMs", "duration_ms", "elapsedMs", "elapsed_ms", "startedAt", "endedAt", "started_at", "finished_at", "fullOutputPath"]);

/** ZCode v4.2.0 model-anomaly rule §4.3, one entry per settled tool batch of this turn. */
export interface RepeatedResultState { batches: Set<string>[]; warned: Set<string> }

/** The same call that got exactly the same answer: the first repeat is already a sign of being stuck. */
export function repeatedToolResultReminders(calls: Row[], results: Row, state: RepeatedResultState, repeated: RepeatedCallState): string[] {
  const reminders: string[] = [], batch = new Set<string>();
  for (const call of calls) {
    const fn = (call.function ?? {}) as Row, name = String(fn.name ?? ""), result = results[String(call.id)];
    if (!DETERMINISTIC.test(name) || typeof result !== "object" || result === null) continue;
    let input: unknown;
    try { input = argumentsObject(fn.arguments); } catch { input = fn.arguments ?? null; }
    const key = createHash("sha256").update(stableJson([name, input, result], VOLATILE)).digest("hex");
    if (batch.has(key)) continue;
    batch.add(key);
    if (state.warned.has(key) || !state.batches.some((earlier) => earlier.has(key))) continue;
    state.warned.add(key);
    if (repeated.warnings >= MAX_ANOMALY_WARNINGS_PER_TURN) continue;
    repeated.warnings += 1;
    reminders.push([
      `${name} returned exactly the same result as an earlier call with the same input.`,
      "Calling it again will not change that. If you are waiting for something to change, carry on; otherwise use what you already know to try a different approach, or explain what is blocking you.",
    ].join("\n"));
  }
  state.batches.push(batch);
  state.batches.splice(0, Math.max(0, state.batches.length - (RESULT_WINDOW - 1)));
  return reminders;
}

/** Identity of the latest human message; a new one (including steering) resets the repeat streak. */
export function lastUserMessageId(messages: Row[]): unknown {
  for (let index = messages.length - 1; index >= 0; index -= 1) if (messages[index]?.role === "user" && messages[index]!._input_kind !== "background_notice") return messages[index]!._message_id ?? index;
  return null;
}

function stableJson(value: unknown, skip?: ReadonlySet<string>): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item, skip)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Row;
    return `{${Object.keys(record).filter((key) => !skip?.has(key)).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key], skip)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
