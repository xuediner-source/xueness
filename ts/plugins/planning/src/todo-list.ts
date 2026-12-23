/**
 * The task list under the conversation (`planning.todos`): the steps of the current
 * task, what is done and what is being worked on. The model writes the whole list
 * once and then only says that a step is finished, so a small local model spends a
 * few tokens per step instead of repeating the list.
 */
import { isDict, pyLen, pySlice, pyStrip, PyValueError } from "@xueness/contracts";
import type { Row } from "./delivery.ts";

const STATUS: Record<string, string> = {
  pending: "pending", todo: "pending", not_started: "pending", open: "pending",
  in_progress: "in_progress", "in-progress": "in_progress", inprogress: "in_progress", doing: "in_progress", active: "in_progress", current: "in_progress",
  done: "done", completed: "done", complete: "done", finished: "done",
};
const MAX_INTRO = 200;

/** Accepts the field names models use for the same thing; a list whose meaning is unclear is refused. */
export function normalizeTodos(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new PyValueError("todos must be an array");
  if (value.length > 50) throw new PyValueError("todos capped at 50 items");
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const item = typeof raw === "string" ? { text: raw } : raw;
    if (!isDict(item)) throw new PyValueError("each todo must be an object");
    const text = [item.text, item.content, item.title, item.step].find((part) => typeof part === "string" && pyStrip(part));
    const id = item.id === undefined ? String(index + 1) : typeof item.id === "number" ? String(item.id) : item.id;
    if (typeof id !== "string" || !pyStrip(id) || pyLen(id) > 64) throw new PyValueError("todo id must be a 1..64 character string");
    if (seen.has(id)) throw new PyValueError("duplicate todo id"); seen.add(id);
    if (typeof text !== "string" || pyLen(text) > 2000) throw new PyValueError("todo text must be 1..2000 characters");
    const status = item.status === undefined ? "pending" : STATUS[String(item.status).toLowerCase()];
    if (!status) throw new PyValueError("todo status must be one of pending, in_progress, done");
    // ZCode TodoWrite carries a priority; kept when valid (TS only; the Python tool drops it).
    const priority = ["high", "medium", "low"].includes(String(item.priority)) ? item.priority : undefined;
    return { id, text: pyStrip(text), status, ...(priority ? { priority } : {}) };
  });
}

export const todosOf = (session: Row): Row[] => (Array.isArray(session.todos) ? session.todos : []).filter(isDict);
const position = (todos: readonly Row[]): string => {
  const now = todos.findIndex((item) => item.status === "in_progress"), done = todos.filter((item) => item.status === "done").length;
  return now >= 0 ? `Step ${now + 1} of ${todos.length} now: ${String(todos[now]!.text)}` : done === todos.length ? `All ${todos.length} steps done.` : `${done} of ${todos.length} steps done.`;
};

/** Finishes the current step and starts the next one. */
export function advanceTodos(session: Row): Row[] {
  const todos = todosOf(session);
  if (!todos.length) throw new PyValueError("there is no list yet; call todo_write with todos first");
  let started = false;
  return todos.map((item) => {
    if (item.status === "in_progress") return { ...item, status: "done" };
    if (item.status === "pending" && !started) { started = true; return { ...item, status: "in_progress" }; }
    return item;
  });
}

/** One `todo_write` call; the answer is one short line, not the list again. */
export function writeTodos(session: Row, input: Row): { todos: Row[]; oldTodos: Row[]; output: string } {
  const oldTodos = todosOf(session);
  if (input.intro !== undefined && typeof input.intro !== "string") throw new PyValueError("intro must be a string");
  if (input.todos === undefined && input.advance !== true) throw new PyValueError('pass todos (the whole list), or {"advance": true} to finish the current step');
  const todos = input.todos === undefined ? advanceTodos(session) : normalizeTodos(input.todos);
  session.todos = todos;
  if (typeof input.intro === "string" && pyStrip(input.intro)) session.todo_intro = pySlice(pyStrip(input.intro), MAX_INTRO);
  else if (input.todos !== undefined && !oldTodos.length) delete session.todo_intro;
  return { todos, oldTodos, output: todos.length ? position(todos) : "The list is empty." };
}

/**
 * The turn ended by itself with nothing but the current step open: that step was
 * the answer just given. Steps never started stay open, so an unfinished task
 * still reads as unfinished.
 */
export function settleTodos(session: Row): void {
  const todos = todosOf(session);
  if (session.status !== "completed" || !todos.some((item) => item.status === "in_progress") || todos.some((item) => item.status === "pending")) return;
  session.todos = todos.map((item) => item.status === "in_progress" ? { ...item, status: "done" } : item);
}

/** A finished list belongs to the task it was written for; the next message starts without it. */
export function retireTodos(session: Row): void {
  const todos = todosOf(session);
  if (!todos.length || todos.some((item) => item.status !== "done")) return;
  session.todos = []; delete session.todo_intro;
}
