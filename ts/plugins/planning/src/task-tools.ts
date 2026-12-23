/** Session-scoped tasks and questions are owned by planning, not the agent loop. */
import { isDict, pyJsonDumps, pyLen, pyStrip, PyValueError, type JsonSchema } from "@xueness/contracts";
import type { ToolDefinition } from "@xueness/engine-tools";
import { publicGoal } from "./goal.ts";
import type { DeliveryCheckOptions, Row } from "./delivery.ts";
import { writeTodos } from "./todo-list.ts";
import { enterPlanModeTool, exitPlanModeTool, type PlanModePort } from "./plan-exit.ts";
export interface PlanningToolsOptions { session(): Row | null; enabled?(id: string): boolean; normalizeQuestions?: (value: unknown) => unknown; questionsSchema?: JsonSchema; planMode?: () => PlanModePort | null; officeText?: DeliveryCheckOptions["officeText"]; hostRoots?: readonly string[] | (() => readonly string[]) }
export function planningTaskTools(options: PlanningToolsOptions): ToolDefinition<any, unknown>[] {
  const result = (data: Row) => ({ ok: true, output: pyJsonDumps(data), data, ...data });
  return [
    { name: "goal_read", description: "Read the current session's durable goal and its public status, budget, and reported usage (read-only)", gate: "goal_read", mutating: false, concurrencySafe: true, requires: {}, inputSchema: { type: "object", additionalProperties: false, properties: {} },
      async run() { const session = options.session(); return result({ goal: session ? publicGoal(session) : null }); } },
    { name: "todo_read", description: "Read the session-scoped todo list (no filesystem access)", gate: "todo_read", mutating: false, concurrencySafe: true, requires: {}, inputSchema: { type: "object", additionalProperties: false, properties: {} },
      async run() { const todos = options.session()?.todos; return result({ todos: Array.isArray(todos) ? [...todos] : [] }); } },
    { name: "todo_write", gate: "todo_write", mutating: false, concurrencySafe: false, requires: {},
      description: "The checklist of this task, shown to the user under the conversation. For work of three or more steps, call it before starting: todos lists every step in order, the first one in_progress; intro says in one sentence what you are about to do. When a step is finished, send only {\"advance\": true}. Send todos again only when the plan changes.",
      inputSchema: { type: "object", additionalProperties: false, properties: {
        todos: { type: "array", description: "The whole list, in order.", items: { type: "object", required: ["text"], properties: {
          id: { type: "string" }, text: { type: "string", description: "The step, in a few words, in the user's language." }, status: { type: "string", enum: ["pending", "in_progress", "done"] } } } },
        advance: { type: "boolean", description: "Finish the current step and start the next." },
        intro: { type: "string", description: "One sentence shown above the list." } } },
      async run(input: Row) {
        const session = options.session(); if (!session) throw new PyValueError("todo_write needs a session");
        const { todos, oldTodos, output } = writeTodos(session, input);
        return { ok: true, output, todos, count: todos.length, data: { todos, count: todos.length, oldTodos, ...input.todos === undefined ? { position: output } : {} } };
      } },
    { name: "ask_user", description: "Ask the operator a question; pauses the run until answered", gate: "ask_user", mutating: false, concurrencySafe: false, requires: {}, inputSchema: { type: "object", additionalProperties: false, required: ["question"], properties: { question: { type: "string" }, ...(options.questionsSchema ? { questions: options.questionsSchema } : {}) } },
      async run(input: Row) {
        if (typeof input.question !== "string" || !pyStrip(input.question) || pyLen(input.question) > 2000) throw new PyValueError("question must be 1..2000 characters");
        const data: Row = { awaiting_user: true, question: pyStrip(input.question) };
        if (Object.hasOwn(input, "questions")) { if (!options.normalizeQuestions) throw new PyValueError("structured questions require the planning and sessions plugins"); data.questions = options.normalizeQuestions(input.questions); }
        return result(data);
      } },
    exitPlanModeTool(() => options.planMode?.() ?? null),
    enterPlanModeTool(() => options.planMode?.() ?? null),
  ];
}
