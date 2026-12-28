/**
 * Decision models: typed questions about a text, answered with probabilities instead of words. Two spellings are in use.
 * System One (`POST /v1/systemone`; Jev, MOBIUS, Ollama, OpenRouter, Telnyx, …) and Google's `POST /v1beta/decisions`,
 * which asks the same three kinds of question. Which one an address wants is told from the address.
 */
import { PyValueError, isDict } from "@xueness/contracts";
import { askService, hostOf, jsonBody, keyHeader, serviceBase, type ServiceRequest, type ServiceTarget } from "./model-service.ts";

type Dict = Record<string, unknown>;
export type DecisionQuestion =
  /** Yes or no. */
  | { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } }
  /** One of several, each with what it means. */
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  /** A place on a scale, the lowest first. */
  | { type: "score"; instructions: string; criteria: string[] };
export type DecisionAnswer =
  | { type: "noul"; probability: number }
  | { type: "choice"; choice: string; probabilities: Record<string, number> }
  | { type: "score"; score: number; probabilities: Record<string, number> };
export interface Decision { model: string; answers: Record<string, DecisionAnswer>; inputTokens: number | null }
export interface DecisionRequest { state: string | Dict | unknown[]; questions: Record<string, DecisionQuestion> }

const isGoogle = (base: string): boolean => /(?:^|\.)googleapis\.com$/u.test(hostOf(base)) || /\/decisions$/u.test(base);
/** Every server takes these names: letters, digits, `_` and `-`, at most 64. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/u;

export function decisionRequest(target: ServiceTarget, { state, questions }: DecisionRequest): ServiceRequest {
  const names = Object.keys(questions);
  if (!names.length || names.length > 64 || names.some((name) => !NAME.test(name))) throw new PyValueError("a decision needs 1 to 64 questions with plain names");
  if (isGoogle(target.base)) {
    const asked = Object.fromEntries(Object.entries(questions).map(([name, row]) => [name, row.type === "noul" && row.criteria ? { ...row, criteria: { true_description: row.criteria.true ?? "yes", false_description: row.criteria.false ?? "no" } } : row]));
    return { url: `${serviceBase(target.base, "/decisions", "/v1beta")}/decisions`, headers: { "Content-Type": "application/json", ...keyHeader("x-goog-api-key", target.key) }, body: jsonBody({ model: target.model, input: typeof state === "string" ? state : JSON.stringify(state), questions: asked }) };
  }
  return { url: `${serviceBase(target.base, "/systemone")}/systemone`, headers: { "Content-Type": "application/json", ...keyHeader("Authorization", target.key, "Bearer ") }, body: jsonBody({ model: target.model, state, questions }) };
}

const share = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
const shares = (value: unknown): Record<string, number> => Object.fromEntries(Object.entries(isDict(value) ? value : {}).flatMap(([key, row]) => { const part = share(row); return part === null ? [] : [[key, part]]; }));
function answerOf(raw: unknown, question: DecisionQuestion): DecisionAnswer | null {
  if (!isDict(raw)) return null;
  if (question.type === "noul") { const probability = share(raw.noul) ?? share(raw.probability); return probability === null ? null : { type: "noul", probability }; }
  const probabilities = shares(raw.probabilities);
  if (question.type === "score") return typeof raw.score === "number" && Number.isFinite(raw.score) ? { type: "score", score: raw.score, probabilities } : null;
  // A name that was not offered is no answer.
  return typeof raw.choice === "string" && Object.hasOwn(question.criteria, raw.choice) ? { type: "choice", choice: raw.choice, probabilities: Object.keys(probabilities).length ? probabilities : { [raw.choice]: share(raw.confidence) ?? 1 } } : null;
}
/** Every question has to be answered in its own form; anything else counts as unreadable. */
export function readDecision(payload: unknown, questions: Record<string, DecisionQuestion>, model: string): Decision {
  const given = isDict(payload) && isDict(payload.answers) ? payload.answers : null, usage = isDict(payload) && isDict(payload.usage) ? payload.usage : {}, answers: Record<string, DecisionAnswer> = {};
  if (!given) throw new PyValueError("invalid decision response");
  for (const [name, question] of Object.entries(questions)) { const answer = answerOf(given[name], question); if (!answer) throw new PyValueError("invalid decision response"); answers[name] = answer; }
  const tokens = usage.input_tokens ?? usage.total_input_tokens;
  return { model: isDict(payload) && typeof payload.model === "string" ? payload.model : model, answers, inputTokens: typeof tokens === "number" ? tokens : null };
}

export async function decide(target: ServiceTarget, request: DecisionRequest, options: { timeoutMs?: number; signal?: AbortSignal | null; attempts?: number } = {}): Promise<Decision> {
  return readDecision(await askService(decisionRequest(target, request), { timeoutMs: options.timeoutMs ?? 20_000, signal: options.signal, ...(options.attempts ? { attempts: options.attempts } : {}) }), request.questions, target.model);
}
