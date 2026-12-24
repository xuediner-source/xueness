import type { AgentExtension, ModelRequest } from "@xueness/agent";
import { appendUserTurn, turnId } from "@xueness/agent";
import { goalDecisionFromRun, journalGoalStop, stopCodeIsTerminal } from "./goal-contract.ts";
import { afterGoalRun } from "./goal-driver.ts";
import { sanitizeGoal } from "./goal.ts";
import { goalStamp } from "./goal-runtime.ts";
import { beforeGoalRun } from "./goal-runtime.ts";
import { goalStateReminder } from "./goal-state.ts";
import { foldGuidance, isPersistent, PERSISTENT_REPEATED_CALLS } from "./persistent.ts";
import type { GoalModelJson } from "./goal-verifier.ts";
import type { Row } from "./delivery.ts";
import { retireTodos, settleTodos } from "./todo-list.ts";

function lightweight(context: Parameters<NonNullable<AgentExtension["prepareRequest"]>>[0]): boolean {
  return (context.session.runtime_profile ?? context.provider.runtimeProfile) === "lightweight";
}

function prepareGoalState(context: Parameters<NonNullable<AgentExtension["prepareRequest"]>>[0], request: ModelRequest, elapsedSeconds?: number): ModelRequest {
  const atTail = lightweight(context);
  const reminder = goalStateReminder(context.session, elapsedSeconds, atTail);
  if (!reminder) return request;
  // The reminder carries elapsed time and token counts, so it changes every step. Delivering it
  // via hostInstructions places it at the request tail for both standard and lightweight profiles,
  // keeping the system prompt and conversation history byte-stable for provider prefix caching.
  const prior = request.messages.some((message) => message._meta_source === "goal_state_change")
    ? request.messages.filter((message) => message._meta_source !== "goal_state_change")
    : request.messages;
  const hostInstructions = request.hostInstructions ?? [];
  const nextInstructions = hostInstructions.includes(reminder) ? hostInstructions : [...hostInstructions, reminder];
  return { ...request, messages: prior, hostInstructions: nextInstructions };
}

export function planningGoalExtension(model: GoalModelJson, now = () => performance.now() / 1000): AgentExtension {
  let started: number | null = null, runGoalId: string | null = null;
  /** A queued message sent in persistent mode replaces the finished goal in the middle of a run. */
  const adopt = (context: Parameters<NonNullable<AgentExtension["prepareRequest"]>>[0]): void => {
    const goal = sanitizeGoal(context.session.goal);
    if (goal?.mode !== "persistent" || goal.status !== "active" || goal.id === runGoalId || !context.enabled("planning")) return;
    started = now(); const result = beforeGoalRun(context.session, true); runGoalId = result.enabled ? String(goal.id) : null;
    if (typeof result.deadline_seconds === "number") { context.options.maxWallSeconds = result.deadline_seconds; context.deadline = now() + result.deadline_seconds; }
  };
  return { id: "planning", capabilities: ["planning.goal_driver"],
    beforeRun(context) {
      delete context.session.goal_check; // left behind when the process ended during a check
      if (context.enabled("planning")) retireTodos(context.session);
      started = now(); const result = beforeGoalRun(context.session, context.enabled("planning"));
      const goal = sanitizeGoal(context.session.goal);
      runGoalId = result.enabled && goal?.status === "active" ? String(goal.id) : null;
      if (runGoalId && isPersistent(context.session)) context.options.repeatedCallLimit ??= PERSISTENT_REPEATED_CALLS;
      const seconds = typeof result.deadline_seconds === "number" ? result.deadline_seconds : undefined;
      if (seconds !== undefined && context.options.maxWallSeconds === undefined) { context.options.maxWallSeconds = seconds; context.deadline = now() + seconds; }
      return { stop: result.stop === true, ...(seconds !== undefined ? { deadlineSeconds: seconds } : {}) };
    },
    prepareRequest(context, request) { if (started !== null) adopt(context); if (context.enabled("planning")) foldGuidance(context.session); return prepareGoalState(context, request, started === null ? undefined : Math.max(0, now() - started)); },
    async afterRun(context) {
      if (context.enabled("planning")) settleTodos(context.session);
      const elapsedSeconds = started === null ? null : Math.max(0, now() - started);
      const decisionRow = await afterGoalRun(context.session, context.provider, { enabled: context.enabled("planning"), model, goalId: runGoalId ?? undefined, shouldStop: () => context.signal.aborted || !context.enabled("planning") || !context.enabled("providers") || !!context.options.shouldStop?.(), signal: context.signal, requestDeadline: context.deadline, elapsedSeconds, now,
        // The turn is over but the run is not. The session says so, and names the turn a stop can refer to.
        async onCheck(running) { if (running) { context.session.goal_check = { turn_id: turnId(context.session) }; await context.save(); } else delete context.session.goal_check; } });
      // Planning only owns the continuation vote when this run actually drove
      // an active goal; sessions queue draining stays free to continue instead.
      if (runGoalId === null) return;
      // Unified C-WFL-03 contract: continuation stays exclusive and is journaled
      // as goal_continuation input (never a new human utterance); terminal stops
      // carry a stop code the runner honors for the rest of the run.
      const decision = goalDecisionFromRun(context.session, decisionRow);
      journalGoalStop(context.session, decision, goalStamp());
      if (decision.action === "stop" && decision.stopCode && !stopCodeIsTerminal(decision.stopCode)) return;
      return decision;
    },
    async appendTurn(context, text) {
      const goal = sanitizeGoal(context.session.goal);
      if (!goal || goal.status !== "active") return false;
      await appendUserTurn(context.session, context.store, text);
      const journal = (context.session.messages ?? []) as Row[];
      const last = journal[journal.length - 1];
      if (last && last.role === "user") Object.assign(last, { _input_kind: "goal_continuation", _meta_source: "target_continuation", _goal_id: String(goal.id) });
      await context.save();
      return true;
    },
  };
}
