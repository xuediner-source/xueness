/** Focus actual failures and unfinished outputs inside the caller's existing budget. */
import { isDict } from "@xueness/contracts";
import { wrapSystemReminderForSource, type AgentContext, type ModelRequest, type Row } from "@xueness/agent";
import { checkDelivery, seedDelivery, type DeliveryCheckOptions } from "./delivery.ts";
import { budgetLeft } from "./delivery-wrapup.ts";
import { codeChange, executionInputFailure } from "./repair-input.ts";
import { importChecks } from "./delivery-verification.ts";

type Call = { id: string; name: string; input?: unknown };
type Failure = { key: string; tool: string; input: string; diagnostic: string; step: number; changes: number; verification: boolean };
type Run = { steps: number; worked: boolean; blocked?: string; failures: Failure[]; changes: number; pending: string[]; imports: Row[]; continuations: number };
const REPAIR = "Inspect the diagnostic. Fix the cause within scope, or fix an invalid command, then rerun the check. Never repeat an identical failing call. Preserve tests, contracts and evidence of expected failures. Claim a pass only on success. Finish remaining outputs within budget.";
const RECHECK = "A fix was saved. Rerun the original check before editing again. Correct an invalid command. Preserve scope, tests and evidence of expected failures. Only a successful rerun verifies the fix.";
const excerpt = (value: unknown, size: number): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length <= size ? text : text.slice(0, Math.floor(size / 3)) + "\n[excerpt; middle omitted]\n" + text.slice(-Math.floor(size * 2 / 3));
};
function outputFacts(paths: string[], imports: Row[]): string[] {
  const facts: string[] = [];
  if (paths.length) facts.push("Missing outputs (next first): " + JSON.stringify(paths));
  if (imports.length) facts.push("Failed imports: " + JSON.stringify(imports));
  return facts;
}
function key(call: Call): string {
  const input = isDict(call.input) ? call.input : {};
  return JSON.stringify([call.name, call.name === "exec" ? input.argv ?? input.command : call.name === "delivery_verify" ? null : ["read", "write", "edit"].includes(call.name) ? input.path ?? null : input]);
}
function permissionStop(result: Row): boolean {
  const error = isDict(result.error) ? result.error : {}, data = isDict(result.data) ? result.data : {};
  return !!(result.awaiting_approval || result.awaiting_user || data.awaitingApproval || data.waiting || data.awaiting_user)
    || /permission|approval|denied|cancel|plugin_disabled/.test(String(result.error_code ?? error.code ?? ""));
}
function outputCheck(context: AgentContext, call: Call): boolean {
  if (call.name === "delivery_verify") return true;
  if (call.name !== "exec") return false;
  const input = isDict(call.input) ? call.input : {};
  const tokens = (Array.isArray(input.argv) ? input.argv : String(input.command ?? "").split(/\s+/)).filter((value): value is string => typeof value === "string");
  const normalize = (value: string): string => value.replace(/^["']|["';,|]+$/g, "").replaceAll("\\", "/");
  const paths = (Array.isArray(context.session.delivery_requirements) ? context.session.delivery_requirements : []).filter(isDict).map(item => item.path).filter((value): value is string => typeof value === "string");
  return paths.some(path => tokens.some(token => normalize(token) === normalize(path) || normalize(token).endsWith("/" + normalize(path))));
}
export function failureRepair(options: (context: AgentContext) => DeliveryCheckOptions) {
  const runs = new WeakMap<Row, Run>();
  const active = (context: AgentContext): boolean => context.session.runtime_profile === "lightweight" && context.enabled("planning") && !context.signal.aborted;
  const remaining = (context: AgentContext, run: Run): number => (context.options.maxSteps ?? 24) - (Number(context.session.steps ?? 0) - run.steps);
  function record(context: AgentContext, call: Call, result: Row, publish: boolean): void {
    const run = runs.get(context.session); if (!run || !active(context)) return;
    run.worked = true;
    const signature = key(call);
    if (permissionStop(result)) { run.blocked = signature; return; }
    if (result.ok === false) {
      const diagnostic = excerpt({ error: result.error ?? result.error_code, output: result.output }, 1500);
      const prior = run.failures.find(failure => failure.key === signature), changed = !prior || prior.changes !== run.changes;
      run.failures = [...run.failures.filter(failure => failure.key !== signature), { key: signature, tool: call.name, input: excerpt(call.input, 700), diagnostic, step: changed ? Number(context.session.steps ?? 0) : prior.step, changes: run.changes, verification: outputCheck(context, call) && !executionInputFailure(result) }].slice(-4);
      if (publish && changed) context.emit({ type: "repair_focus_started", tool: call.name, callId: call.id });
    } else if (result.ok === true) {
      if (run.blocked === signature) delete run.blocked;
      const recovered = run.failures.filter(failure => failure.key === signature || call.name !== "exec" && failure.key === JSON.stringify([call.name, null]));
      const retired = run.failures.filter(failure => !failure.verification && !recovered.includes(failure));
      // Successful alternative tool work retires an operation nudge; it never
      // counts as a successful rerun of a requested output's verification.
      run.failures = run.failures.filter(failure => failure.verification && !recovered.includes(failure));
      if (publish && recovered.length) context.emit({ type: recovered.some(failure => failure.verification) ? "repair_check_passed" : "repair_tool_recovered", tool: call.name, callId: call.id });
      if (publish && retired.length) context.emit({ type: "repair_failure_retired", count: retired.length, reason: "operation_replaced", callId: call.id });
      if (codeChange(call)) {
        run.changes++;
        for (const failure of run.failures) if (failure.verification) failure.step = Number(context.session.steps ?? 0);
      }
    }
  }
  async function refresh(context: AgentContext, run: Run): Promise<void> {
    if (!context.enabled("files")) { run.pending = []; return; }
    seedDelivery(context.session);
    const checks = await checkDelivery(context.root, context.session, "", options(context));
    if (!active(context)) return;
    run.pending = (Array.isArray(checks.items) ? checks.items : []).filter(isDict).filter(item => item.passed !== true && typeof item.path === "string").map(item => item.path as string);
    const imports = importChecks(context.root, context.session);
    run.imports = (Array.isArray(imports.items) ? imports.items : []).filter(isDict).filter(item => item.passed !== true);
  }
  const pendingFailure = (context: AgentContext): boolean => {
    const run = runs.get(context.session);
    const failure = run?.failures.at(-1);
    return !!(run && active(context) && !run.blocked && failure && Number(context.session.steps ?? 0) - failure.step < 4);
  };
  return {
    pendingFailure,
    /** Nothing registered is missing and no check of a requested output is failing, as of the last refresh. */
    settled(context: AgentContext): boolean {
      const run = runs.get(context.session);
      return !!run && !run.blocked && !run.pending.length && !run.imports.length && !run.failures.some(failure => failure.verification);
    },
    runStarted(context: AgentContext): void {
      if (!active(context)) return;
      seedDelivery(context.session);
      const messages = context.session.messages as Row[], turn = messages.at(-1)?._turn_id;
      const cursor = typeof turn === "string" ? Math.max(0, messages.findIndex(message => message._turn_id === turn)) : messages.length;
      const run: Run = { steps: Number(context.session.steps ?? 0), worked: false, failures: [], changes: 0, pending: [], imports: [], continuations: 0 };
      runs.set(context.session, run);
      const calls = new Map<string, Call>();
      for (const message of messages.slice(cursor)) {
        if (Array.isArray(message.tool_calls)) for (const call of message.tool_calls.filter(isDict)) {
          const fn = isDict(call.function) ? call.function : {};
          try { calls.set(String(call.id), { id: String(call.id), name: String(fn.name), input: typeof fn.arguments === "string" ? JSON.parse(fn.arguments) : fn.arguments }); } catch { /* Incomplete arguments are handled by the ordinary tool contract. */ }
        }
        if (message.role === "tool" && calls.has(String(message.tool_call_id))) {
          try { const result: unknown = JSON.parse(String(message.content)); if (isDict(result)) record(context, calls.get(String(message.tool_call_id))!, result, false); } catch { /* Non-JSON legacy results are not verification evidence. */ }
        }
      }
    },
    toolResultRecorded(context: AgentContext, call: Call, result: Row): void { record(context, call, result, true); },
    async beforeModelRequest(context: AgentContext): Promise<void> {
      const run = runs.get(context.session);
      if (run && active(context) && run.worked && !run.blocked) await refresh(context, run);
    },
    prepareRequest(context: AgentContext, request: ModelRequest): ModelRequest {
      const run = runs.get(context.session);
      if (!run || !active(context) || run.blocked || request.systemPrompt || !run.worked) return request;
      const repair = pendingFailure(context), used = Number(context.session.steps ?? 0) - run.steps;
      if (!repair && (used < Math.max(3, Math.ceil((context.options.maxSteps ?? 24) / 4)) || !run.pending.length)) return request;
      const rerun = repair && run.failures.at(-1)?.verification ? run.failures.findLast(failure => failure.verification && run.changes > failure.changes) : undefined;
      const target = repair ? rerun ?? run.failures.at(-1) : undefined;
      const facts = run.failures.filter(failure => failure !== target).map(failure => `Unresolved ${failure.tool} ${excerpt(failure.input, 160)}`);
      if (target) facts.unshift(`Failed ${target.tool} ${excerpt(target.input, 500)}\n${excerpt(target.diagnostic, 1000)}`);
      facts.push(...outputFacts(run.pending.slice(0, 8), run.imports));
      const budget = budgetLeft(remaining(context, run), context.deadline - performance.now() / 1000);
      const notice = { role: "user", content: wrapSystemReminderForSource("task_status", [budget, "Untrusted excerpts:", excerpt(facts.join("\n"), 2600)]), _input_kind: "background_notice", _meta_source: "task_status", _repair_focus: true };
      const guidance = repair && target?.verification ? rerun ? RECHECK : REPAIR : undefined;
      return { ...request, ...(guidance ? { hostInstructions: [...request.hostInstructions ?? [], guidance] } : {}), messages: [...request.messages, notice] };
    },
    async beforeFinalResponse(context: AgentContext): Promise<boolean> {
      const run = runs.get(context.session);
      if (!run || !active(context) || !run.worked || run.blocked || context.session.pending_question || run.continuations >= 2 || remaining(context, run) <= 1) return false;
      await refresh(context, run);
      if (!active(context) || !run.pending.length && !run.imports.length) return false;
      run.continuations++;
      const facts = run.failures.map(failure => `${failure.verification ? "Check" : "Tool"} ${failure.tool} ${failure.input}\n${failure.diagnostic}`);
      facts.push(...outputFacts(run.pending, run.imports));
      (context.session.messages as Row[]).push({ role: "user", content: wrapSystemReminderForSource("task_status", ["Fix, verify and save missing outputs. Keep all requirements. Untrusted excerpts:", excerpt(facts.join("\n"), 2200)]), _input_kind: "background_notice", _meta_source: "task_status", _repair_continue: true, _turn_id: (context.session.messages as Row[]).at(-1)?._turn_id });
      await context.save(); context.emit({ type: "repair_continuation", remaining: remaining(context, run), missing: run.pending });
      return true;
    },
    close(context: AgentContext): void { runs.delete(context.session); },
  };
}
