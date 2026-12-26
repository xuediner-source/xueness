/**
 * Where a delivery requirement came from and whether it was delivered once. What the person undoes, edits
 * away, deletes or moves afterwards is no longer demanded of every following turn.
 *
 *   delivery_marks: [{ id, from: <user message id> | "task" | "user" | "", passed?: <user message id>, undone?: true }]
 *
 * "task": named in the first message; "user": the person's own list; "": saved before marks existed.
 */
import { relative, resolve } from "node:path";
import { isDict } from "@xueness/contracts";

type Row = Record<string, unknown>;
interface Mark { id: string; from: string; passed?: string; undone?: true }
/** Label of a requirement the host took from the first message. */
export const SEEDED_LABEL = "目标文件：";

const requirementsOf = (session: Row): Row[] => Array.isArray(session.delivery_requirements) ? session.delivery_requirements.filter(isDict) : [];
const isRequest = (message: unknown): message is Row => isDict(message) && message.role === "user" && !Object.hasOwn(message, "_meta_source") && message._input_kind !== "guide" && message._input_kind !== "background_notice";
const marksOf = (session: Row): Mark[] => (Array.isArray(session.delivery_marks) ? session.delivery_marks : []).filter((row): row is Mark & Row => isDict(row) && typeof row.id === "string" && typeof row.from === "string");
function markOf(session: Row, item: Row): Mark {
  const seeded = /^output_\d+$/.test(String(item.id)) && String(item.label).startsWith(SEEDED_LABEL);
  return marksOf(session).find((mark) => mark.id === item.id) ?? { id: String(item.id), from: seeded ? "task" : "" };
}
/** Keeps these requirements with their marks and forgets the others. */
function keepOnly(session: Row, kept: readonly { item: Row; mark: Mark }[]): void {
  session.delivery_requirements = kept.map(({ item }) => item);
  session.delivery_marks = kept.map(({ mark }) => mark);
}
const withMarks = (session: Row): { item: Row; mark: Mark }[] => requirementsOf(session).map((item) => ({ item, mark: markOf(session, item) }));

/** The person's message that the current turn answers. */
export function currentRequestId(session: Row): string {
  const message = (Array.isArray(session.messages) ? session.messages : []).findLast(isRequest);
  return message && typeof message._message_id === "string" ? message._message_id : "";
}
/** Remembers who asked for these requirements; one that is known already keeps its origin. */
export function markDelivery(session: Row, ids: readonly unknown[], from: string): void {
  const marks = marksOf(session);
  for (const id of ids) if (typeof id === "string" && !marks.some((mark) => mark.id === id)) marks.push({ id, from });
  session.delivery_marks = marks;
}
export function markDelivered(session: Row, ids: readonly unknown[]): void {
  const turn = currentRequestId(session);
  if (!turn || !ids.length) return;
  session.delivery_marks = withMarks(session).map(({ mark }) => ids.includes(mark.id) && !mark.passed ? { ...mark, passed: turn } : mark);
}
/** Passed at the end of an earlier turn. */
export function deliveredBefore(session: Row, item: Row): boolean {
  const { passed } = markOf(session, item);
  return !!passed && passed !== currentRequestId(session);
}
/**
 * Whether an unmet requirement may be dropped: the person put files back, or it was met in an earlier turn and this
 * turn cannot have broken it. A file that is gone was deleted or moved on purpose; an answer is checked once only.
 */
export function deliveryLapsed(session: Row, item: Row, gone: boolean, worked: boolean): boolean {
  return markOf(session, item).undone === true || deliveredBefore(session, item) && (item.path === null || gone || !worked);
}
export function releaseDelivery(session: Row, ids: readonly unknown[]): void {
  if (ids.length) keepOnly(session, withMarks(session).filter(({ item }) => !ids.includes(item.id)));
}
/** After a message was edited or the conversation went back: only what the remaining messages asked for stays. */
export function keepDelivery(session: Row, remaining: readonly unknown[]): void {
  const requests = remaining.filter(isRequest), ids = new Set(requests.map((message) => message._message_id));
  keepOnly(session, withMarks(session).filter(({ mark }) => mark.from === "user" || (mark.from === "task" ? requests.length > 0 : ids.has(mark.from)))
    .map(({ item, mark: { passed, ...mark } }) => ({ item, mark: { ...mark, ...passed && ids.has(passed) ? { passed } : {} } })));
  // The outputs named in the next first message are looked up again.
  if (!requests.length) delete session.delivery_seeded;
}
/** The person put these files back: they are not wanted any more. */
export function undoDelivery(session: Row, paths: readonly string[]): void {
  const root = String(session.root ?? ""), same = (a: string, b: string): boolean => relative(resolve(root, a), resolve(root, b)) === "";
  releaseDelivery(session, requirementsOf(session).filter((item) => typeof item.path === "string" && paths.some((path) => same(path, item.path as string))).map((item) => item.id));
}
/** The whole workspace went back to an earlier state; which files that touched is not known. Returns whether anything is marked. */
export function undoAllDelivery(session: Row): boolean {
  const rows = withMarks(session);
  if (!rows.some(({ item }) => typeof item.path === "string")) return false;
  keepOnly(session, rows.map(({ item, mark }) => ({ item, mark: typeof item.path === "string" ? { ...mark, undone: true } : mark })));
  return true;
}
/** Every requirement was met before, so a plain question needs no new evidence. */
export function deliveryMet(session: Row): boolean {
  const items = requirementsOf(session);
  return items.length > 0 && items.every((item) => deliveredBefore(session, item));
}
