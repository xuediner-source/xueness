/**
 * The judge's question for a decision model (System One: MOBIUS, Jev, Gemini Decision, …). Such a model writes nothing;
 * it is asked what happens to each call, with the ways a call goes wrong as the choices. What that means for the call,
 * and what the agent is told about it, follows from the choice and how sure the model is. It can not correct arguments,
 * so a repair never comes from it.
 */
import type { Decision, DecisionRequest } from "@xueness/providers";
import { ARGS_CHARS, clip, GOAL_CHARS, RESULT_CHARS, type JudgeRequest } from "./verdicts.ts";
import { pyJsonDumps } from "@xueness/contracts";

type Row = Record<string, unknown>;
export type AskDecision = (request: DecisionRequest, options: { timeoutSeconds: number; signal?: AbortSignal }) => Promise<Decision>;

const RIGHT = "works";
/** What the model reads for each choice, and what the agent is told when it is the likely one. */
const OUTCOMES: Readonly<Record<string, { means: string; told: string }>> = {
  [RIGHT]: { means: "It runs on this platform as it is written and serves the goal.", told: "" },
  wrong_syntax: { means: "The shell or tool on this platform refuses how it is written: an operator, a command or an option that does not exist there.", told: "This platform probably refuses how the call is written: check the operators, the command and its options." },
  wrong_argument: { means: "An argument is missing, misspelled or does not fit what the tool takes.", told: "An argument is probably missing, misspelled or not what the tool takes." },
  not_there: { means: "It needs a file, folder, program or name that is not there, as the earlier results show.", told: "It probably needs a file, folder or program that is not there; the earlier results say so." },
  against_goal: { means: "It does something the goal rules out or never asked for, or destroys work without need.", told: "It probably does something the user did not ask for, or destroys work without need." },
};
/** From here on a call counts as sure to fail; from the second on it is worth a word; below, it passes. */
const SURE = 0.85, LIKELY = 0.5;
const nameOf = (index: number): string => `call_${index + 1}`;

export function judgeQuestions({ calls, goal, recent, platform }: JudgeRequest): DecisionRequest {
  const line = (text: string): string => text.replace(/\s+/gu, " ").trim(), schemas = Object.fromEntries(calls.flatMap((call) => call.schema ? [[call.name, call.schema]] : []));
  return {
    state: {
      platform, goal: clip(line(goal), GOAL_CHARS) || "(none)", tools: schemas,
      earlier_results: recent.map((row) => `${row.name} ${row.ok ? "ok" : `failed${row.code ? ` (${row.code})` : ""}`}: ${clip(line(row.text), RESULT_CHARS)}`),
      calls: Object.fromEntries(calls.map((call, index) => [nameOf(index), { tool: call.name, arguments: clip(pyJsonDumps(call.input, { separators: [",", ":"] }), ARGS_CHARS) }])),
    },
    questions: Object.fromEntries(calls.map((_, index) => [nameOf(index), { type: "choice" as const, instructions: `An AI coding agent is about to run ${nameOf(index)}. What happens?`, criteria: Object.fromEntries(Object.entries(OUTCOMES).map(([key, { means }]) => [key, means])) }])),
  };
}

/** The answer in the form a chat model gives, so that everything behind it stays the same. */
export function verdictsFrom(decision: Decision, count: number): Row {
  return { verdicts: Array.from({ length: count }, (_, index) => {
    const answer = decision.answers[nameOf(index)], call = index + 1;
    if (answer?.type !== "choice" || answer.choice === RIGHT) return { call, verdict: "pass" };
    const sure = answer.probabilities[answer.choice] ?? 0, told = OUTCOMES[answer.choice]?.told;
    return !told || sure < LIKELY ? { call, verdict: "pass" } : { call, verdict: sure >= SURE ? "reject" : "advise", reason: `${told} (${Math.round(sure * 100)}% sure)` };
  }) };
}
