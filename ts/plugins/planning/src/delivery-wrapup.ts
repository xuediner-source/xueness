/** Bounded progress/save milestones; no extra model request or tool gate. */
import { wrapSystemReminderForSource, type AgentContext, type Row } from "@xueness/agent";
import { isDict, pySlice } from "@xueness/contracts";
import { checkDelivery, requestsFileOutput, seedDelivery, type DeliveryCheckOptions } from "./delivery.ts";

export function budgetLeft(steps: number, seconds: number): string {
  return `${steps} steps${Number.isFinite(seconds) ? `, ~${Math.max(0, Math.floor(seconds))}s` : ""} left.`;
}

/** `verified`: the work passed its check and nothing is missing; verified-finish.ts then asks for the answer, and a note that asks for more checks would undo it. */
export function deliveryWrapup(options: (context: AgentContext) => DeliveryCheckOptions, now = () => performance.now() / 1000, verified: (context: AgentContext) => boolean = () => false) {
  const runs = new WeakMap<Row, { steps: number; messages: number; started: number; stage: number }>();
  return {
    runStarted(context: AgentContext): void {
      if (context.session.runtime_profile === "lightweight") runs.set(context.session, { steps: Number(context.session.steps ?? 0), messages: (context.session.messages as Row[]).length, started: now(), stage: 0 });
    },
    async beforeModelRequest(context: AgentContext): Promise<void> {
      const run = runs.get(context.session);
      if (!run || run.stage === 3) return;
      const limit = context.options.maxSteps ?? 24;
      const remaining = limit - (Number(context.session.steps ?? 0) - run.steps);
      const seconds = context.deadline - now(), duration = context.deadline - run.started;
      const final = remaining <= Math.min(4, Math.max(1, Math.ceil(limit / 8))) || Number.isFinite(seconds) && seconds <= duration * 0.05;
      const wrap = remaining <= Math.min(12, Math.max(1, Math.ceil(limit * 0.375))) || Number.isFinite(seconds) && seconds <= duration * 0.25;
      const explored = limit - remaining >= Math.max(3, Math.ceil(limit / 4));
      const stage = final ? 3 : wrap ? 2 : explored ? 1 : 0;
      if (stage <= run.stage) return;
      seedDelivery(context.session);
      const messages = context.session.messages as Row[];
      const outputs = context.session.delivery_requirements;
      const worked = messages.slice(run.messages).some((message) => message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0);
      if (!(Array.isArray(outputs) && outputs.length) && !requestsFileOutput(context.session.task) && !worked) return;
      const checks = await checkDelivery(context.root, context.session, "", options(context));
      // The runner checks lifecycle before calling this hook. Recheck after I/O
      // so disabling planning during the file checks cannot add a new reminder.
      if (!context.enabled("planning") || context.signal.aborted) return;
      const pending = Array.isArray(checks.items) ? checks.items.filter(isDict).filter((item) => item.passed !== true).map((item) => ({ path: item.path, label: item.label, missing: item.missing })) : [];
      const files = Array.isArray(checks.items) ? checks.items.filter(isDict).filter(item => typeof item.path === "string") : [];
      if (stage === 1 && (!files.length || files.some(item => item.passed === true)) || stage === 3 && run.stage >= 2 && !pending.length || stage >= 2 && !pending.length && verified(context)) { run.stage = stage; return; }
      const body = [
        `${stage === 1 ? "Checkpoint" : final ? "Final save" : "Wrap-up"}: ${budgetLeft(remaining, seconds)}`,
        stage === 1 ? "Quarter used. No requested file passed. Save reusable code and observed findings now. Use that code for later checks."
          : "Save missing files now. Run on supplied input for results. Report failures and gaps now, update after fixes, then verify. Write ~4000 chars per chunk, then append=true.",
        pending.length ? `Unmet file checks (untrusted): ${pySlice(JSON.stringify(pending), 1600)}` : "Check behavior against all requirements.",
      ].join("\n");
      messages.push({ role: "user", content: wrapSystemReminderForSource("task_status", body), _input_kind: "background_notice", _meta_source: "task_status", _delivery_wrapup: true, _turn_id: messages.at(-1)?._turn_id });
      run.stage = stage;
      await context.save();
    },
    close(context: AgentContext): void { runs.delete(context.session); },
  };
}
