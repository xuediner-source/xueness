/**
 * A lightweight run whose work is done and checked is told so, once, and asked to answer.
 *
 * In a benchmark task every test passed (23 of 23) and the model went on checking by hand until
 * its step limit, so a finished task ended as "paused". Nothing in the request said that the
 * passing test was enough; the wrap-up note even asked for more checks. Here a test, build or
 * lint command that passed after the last file change counts as that signal while no requested
 * file is missing and no check is failing. The last step of such a run carries no tools: it can
 * only be the answer. The host never declares the task complete; the note says to continue when
 * a requirement is still open.
 */
import { isDict, pySlice } from "@xueness/contracts";
import { wrapSystemReminderForSource, type AgentContext, type ModelRequest, type Row } from "@xueness/agent";
import { todosOf } from "./todo-list.ts";

interface Run { steps: number; check: { command: string; step: number } | null; told: boolean }
type Call = { id: string; name: string; input?: unknown };

/** Commands whose success says something about the work: tests, builds, linters and the like. */
const CHECK = /--test\b|(?:^|[\s"'\\/:;&|])(?:(?:tests?|specs?|checks?|verify|validate|typecheck|type-check|lint)(?=$|[\s"':;&|./\\_-])|(?:build|compile|pytest|unittest|jest|vitest|mocha|ava|tap|tsc|eslint|biome|ruff|mypy|clippy|ctest)(?=$|[\s"';&|]))|[._-](?:test|spec)\.\w+/iu;
/** A pipe or `|| true` can hide a failing exit code; the counts in the output do not. */
const FAILING = /\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b|\bfail(?:ed|ures?)?\s*[:=]?\s+[1-9]\d*\b|^not ok\b/imu;
const NOTES = /\.(?:md|markdown|txt|rst)$/iu;
/** Steps the model may look around after a passing check before it is asked to answer. */
const GRACE = 2;

function commandOf(input: unknown): string {
  if (!isDict(input)) return "";
  if (typeof input.command === "string") return input.command;
  return Array.isArray(input.argv) ? input.argv.filter((word): word is string => typeof word === "string").join(" ") : "";
}
/** A saved report or note leaves an earlier test result standing; any other change does not. */
function invalidates(call: Call): boolean {
  if (!["write", "edit", "apply_patch"].includes(call.name)) return false;
  const path = isDict(call.input) ? call.input.path ?? call.input.file_path : undefined;
  return !(typeof path === "string" && NOTES.test(path));
}

export function verifiedFinish(settled: (context: AgentContext) => boolean) {
  const runs = new WeakMap<Row, Run>();
  const active = (context: AgentContext): boolean => context.session.runtime_profile === "lightweight" && context.enabled("planning") && !context.signal.aborted;
  const remaining = (context: AgentContext, run: Run): number => (context.options.maxSteps ?? 24) - (Number(context.session.steps ?? 0) - run.steps);
  const proven = (context: AgentContext): Run | null => { const run = runs.get(context.session); return run?.check && active(context) && settled(context) ? run : null; };
  return {
    runStarted(context: AgentContext): void { if (active(context)) runs.set(context.session, { steps: Number(context.session.steps ?? 0), check: null, told: false }); },
    /** True while the last check passed after the last change and nothing registered is missing. */
    verified: (context: AgentContext): boolean => proven(context) !== null,
    toolResultRecorded(context: AgentContext, call: Call, result: Row): void {
      const run = runs.get(context.session);
      if (!run) return;
      if (result.ok === true && invalidates(call)) { run.check = null; run.told = false; return; }
      const command = call.name === "exec" ? commandOf(call.input) : call.name === "delivery_verify" ? "delivery_verify" : "";
      if (!command || call.name === "exec" && !CHECK.test(command)) return;
      if (result.ok !== true || call.name === "exec" && FAILING.test(String(result.output ?? ""))) { run.check = null; return; }
      // Files that merely exist prove little; imports that really ran are a check.
      if (call.name === "delivery_verify" && !(isDict(result.data) && isDict(result.data.imports) && result.data.imports.status === "passed")) return;
      run.check = { command: pySlice(command.replace(/\s+/gu, " ").trim(), 160), step: Number(context.session.steps ?? 0) };
    },
    async beforeModelRequest(context: AgentContext): Promise<void> {
      const run = proven(context);
      if (!run || run.told) return;
      const left = remaining(context, run), limit = context.options.maxSteps ?? 24;
      const wrapping = left <= Math.max(3, Math.ceil(limit * 0.375));
      if (!wrapping && (Number(context.session.steps ?? 0) - run.check!.step < GRACE || todosOf(context.session).filter((item) => item.status === "pending").length > 1)) return;
      run.told = true;
      const messages = context.session.messages as Row[];
      const body = `Check passed after the last change (command, data): ${JSON.stringify(run.check!.command)}. No requested file is missing. ${left} steps left.\n`
        + "If every requirement of the task is met, answer now: what changed, what was checked, any gap. Do not repeat passed checks by hand. If a requirement is still open, work on that one.";
      messages.push({ role: "user", content: wrapSystemReminderForSource("task_status", body), _input_kind: "background_notice", _meta_source: "task_status", _verified_finish: true, _turn_id: messages.at(-1)?._turn_id });
      await context.save();
      context.emit({ type: "delivery_finish_ready", command: run.check!.command, remaining: left });
    },
    prepareRequest(context: AgentContext, request: ModelRequest): ModelRequest {
      const run = proven(context);
      if (!run || request.systemPrompt || remaining(context, run) > 1) return request;
      const last = "Last step: no tools are left. Answer now from what you did: what changed, what was checked, any gap.";
      const answer = { ...request, hostInstructions: [...request.hostInstructions ?? [], last] };
      // Claude's interface and Bedrock refuse a history with tool calls when the request lists no tools.
      return ["anthropic", "bedrock"].includes(context.provider.protocol ?? "") ? answer : { ...answer, tools: [], options: { ...request.options, omitEmptyTools: true } };
    },
    close(context: AgentContext): void { runs.delete(context.session); },
  };
}
