import type { AgentContext, AgentExtension } from "@xueness/agent";
import { pyTruthy } from "@xueness/contracts";
import { bindSessionDeliveryOptions, finishDelivery, requestsFileOutput, seedDelivery, unbindSessionDeliveryOptions, type DeliveryCheckOptions } from "./delivery.ts";
import { checklistPolicy, workPolicy } from "./work-policy.ts";
import { goalReminder, mergeGoalCompletion, verifyGoalCompletion } from "./goal-completion.ts";
import { deliveryWrapup } from "./delivery-wrapup.ts";
import { budgetWrapup } from "./budget-wrapup.ts";
import { reportFinish } from "./report-finish.ts";
import { failureRepair } from "./failure-repair.ts";
import { deliveryVerification } from "./delivery-verify-extension.ts";
import { verifiedFinish } from "./verified-finish.ts";
import { importContract } from "./delivery-verification.ts";
export const DELIVERY_GUIDANCE = "The host registers explicit saved output paths from the task. Use delivery_plan to add missing requested outputs, exact strings they must hold (contains), section titles (headings), or source-link counts (min_links); do not register input/reference paths or repeat an already registered plan. A report written only in chat does not require a saved file unless requested. Save requested results and a truthful report during the work, including failed tests and unresolved issues; update them after fixes instead of waiting for every check to pass before creating them. Do not remove requirements to pass. Host file/content checks and successful tools do not establish behavioral correctness.";
const LIGHTWEIGHT_DELIVERY = "Host tracks requested paths. Use delivery_plan only for missing outputs or checks (contains: exact text; headings; min_links). Never add input paths or drop requirements. Chat-only reports need no file. Save real results as you go, including failures and gaps. Update after fixes; verify behavior.";
const IMPORT_GUIDANCE = "For the explicit Node module import contract, planning schedules delivery_verify after code changes. Fix its actual diagnostics and save missing files. A successful CLI does not prove an import passed.";
const LIGHTWEIGHT_IMPORT = "Imports need delivery_verify after edits. Fix errors and missing files. A CLI pass is insufficient.";
export function planningDeliveryExtension(options: (context: AgentContext) => DeliveryCheckOptions): AgentExtension {
  const repair = failureRepair(options), finish = verifiedFinish(repair.settled), wrapup = deliveryWrapup(options, undefined, finish.verified), report = reportFinish(options, repair.pendingFailure), verification = deliveryVerification(), budget = budgetWrapup();
  return { id: "planning", capabilities: ["planning.delivery", "planning.lightweight_wrapup", "planning.verified_finish", "planning.budget_wrapup", "planning.report_finish", "planning.failure_repair", "planning.delivery_verification"],
    runStarted(context) { bindSessionDeliveryOptions(context.session, () => options(context)); repair.runStarted(context); finish.runStarted(context); wrapup.runStarted(context); report.runStarted(context); verification.runStarted(context); budget.runStarted(context); },
    async toolResultRecorded(context, call, result) { await verification.toolResultRecorded(context, call, result); repair.toolResultRecorded(context, call, result); finish.toolResultRecorded(context, call, result); budget.toolResultRecorded(context, call, result); },
    beforeTool: verification.beforeTool,
    modelRequestStarted: report.modelRequestStarted,
    async beforeModelRequest(context) { await repair.beforeModelRequest(context); await finish.beforeModelRequest(context); await wrapup.beforeModelRequest(context); await report.beforeModelRequest(context); await budget.beforeModelRequest(context); },
    prepareRequest(context, request) {
      const next = finish.prepareRequest(context, verification.prepareRequest(context, report.prepareRequest(context, repair.prepareRequest(context, request))));
      return next.hostInstructions ? { ...next, hostInstructions: checklistPolicy(context, next.hostInstructions, next.tools) } : next;
    },
    async afterModelResponse(context, response) { return verification.afterModelResponse(context, await report.afterModelResponse(context, response)); },
    beforeFinalResponse: repair.beforeFinalResponse,
    close(context) { unbindSessionDeliveryOptions(context.session); repair.close(context); finish.close(context); wrapup.close(context); report.close(context); verification.close(context); budget.close(context); },
    completionInstructions(context) {
      const { session } = context, lightweight = session.runtime_profile === "lightweight";
      seedDelivery(session);
      const notes = [workPolicy(session)];
      if (pyTruthy(session.delivery_requirements) || requestsFileOutput(session.task)) notes.push(lightweight ? LIGHTWEIGHT_DELIVERY : DELIVERY_GUIDANCE);
      if (importContract(session).paths.length) notes.push(lightweight ? LIGHTWEIGHT_IMPORT : IMPORT_GUIDANCE);
      const goal = goalReminder(session);
      if (goal) notes.push(goal);
      const reportStep = report.instructions(context);
      if (reportStep) notes.push(reportStep);
      return notes;
    },
    async completionChecks(context, answer) { return { planning: mergeGoalCompletion(await finishDelivery(context.root, context.session, answer, options(context)), verifyGoalCompletion(context.session, answer)), module_import: verification.checks(context) }; },
  };
}
