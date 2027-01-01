/**
 * `browser_batch`: several steps on one page in one call, approved as a whole. Each step is one of the single actions with
 * the same fields and the same checks; the page is read once, at the end or where it stopped.
 */
import type { JsonSchema } from "@xueness/contracts";
import { checkArguments, fieldsOf, type BrowserAction } from "./schemas.ts";
import type { BrowserRuntimePolicy } from "./policy.ts";

type Row = Record<string, unknown>;
export const BATCH_TOOL = "browser_batch";
export const MAX_STEPS = 20;
/** Reading belongs to the end of a batch; files, page scripts and tabs are decided one at a time. */
export const STEP_ACTIONS = ["click", "hover", "scroll", "drag", "fill", "type", "fill_form", "select_option", "press_key", "wait_for", "dialog", "navigate"] as const satisfies readonly BrowserAction[];
export type StepAction = typeof STEP_ACTIONS[number];

export const BATCH_DESCRIPTION = "Do several steps on one page in one call (click, fill, type, select_option, press_key, scroll, hover, drag, fill_form, wait_for, dialog, navigate), each with the fields of the tool of that name. Use it whenever the next steps are already clear: it is much faster than one call per step. Refs stay valid while their elements stay. It stops at the first step that fails and returns the page as it is then.";

export const batchSchema: JsonSchema = {
  type: "object", required: ["steps"], additionalProperties: false,
  properties: {
    tabId: { type: "string", maxLength: 96, description: "Optional tab ID from browser_tabs (default: the tab you are working in)." },
    steps: {
      type: "array", minItems: 1, maxItems: MAX_STEPS,
      items: { type: "object", required: ["action"], additionalProperties: true, properties: {
        action: { type: "string", enum: [...STEP_ACTIONS] },
        ref: { type: "string", maxLength: 20 }, element: { type: "string", maxLength: 200, description: "Short description of the element, shown to the person approving." },
        text: { type: "string", maxLength: 5000 }, key: { type: "string", maxLength: 40 }, values: { type: "array", items: { type: "string", maxLength: 500 } }, url: { type: "string", maxLength: 4096 },
      } },
      description: "In order. Example: [{\"action\":\"fill\",\"ref\":\"e5\",\"text\":\"Ann\"},{\"action\":\"click\",\"ref\":\"e9\"},{\"action\":\"wait_for\",\"text\":\"Saved\"}]",
    },
  },
} as JsonSchema;

const wrong = (message: string): Error => Object.assign(new Error(message), { code: "invalid_argument" });
export interface Step { action: StepAction; input: Row }

/** Every step is checked before the first one runs. */
export function checkBatch(input: Row, policy: Partial<BrowserRuntimePolicy> = {}): Step[] {
  const { steps } = input;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) throw wrong(`1-${MAX_STEPS} steps required`);
  checkArguments("batch", input, policy);
  return steps.map((raw, index) => {
    const at = `step ${index + 1}`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw wrong(`${at}: an object with an action is required`);
    const { action, ...rest } = raw as Row;
    if (!(STEP_ACTIONS as readonly unknown[]).includes(action)) throw wrong(`${at}: action must be one of ${STEP_ACTIONS.join(", ")}`);
    if (rest.tabId !== undefined) throw wrong(`${at}: give tabId beside steps, not inside one`);
    const known = fieldsOf(action as BrowserAction), unknown = Object.keys(rest).find((key) => !known.includes(key));
    if (unknown !== undefined) throw wrong(`${at}: ${String(action)} has no field ${JSON.stringify(unknown.slice(0, 40))}`);
    const step = { action: action as StepAction, input: { ...rest, ...(input.tabId !== undefined ? { tabId: input.tabId } : {}) } };
    try { checkArguments(step.action, step.input, policy); } catch (error) { throw wrong(`${at} (${step.action}): ${(error as Error).message}`); }
    return step;
  });
}
