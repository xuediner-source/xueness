import { isDict, pyJsonDumps, pyLen, pySlice, pyStr, pyStrip, pyTruthy } from "@xueness/contracts";
import type { Row } from "./delivery.ts";
const tail = (text: string, count: number): string => Array.from(text).slice(-count).join("");
export function boundedGoalValue(value: unknown, limit = 3200): string { let raw: string; try { raw = pyJsonDumps(value, { ensureAscii: false, separators: [",", ":"] }); } catch { raw = pyStr(value); } return pyLen(raw) > limit ? pySlice(raw, limit) + "… [truncated]" : raw; }
export function currentGoalTurn(session: Row): [number, Row][] {
  if (!Array.isArray(session.messages)) return [];
  const messages = session.messages; let last = messages.findLastIndex((row) => isDict(row) && row.role === "user" && row._input_kind !== "background_notice" && row._input_kind !== "guide"); if (last < 0) last = 0;
  return messages.slice(last).flatMap((row, i) => isDict(row) ? [[i + last, row] as [number, Row]] : []);
}
/** The supplied evidence, its ids, and the other names a verifier may use for it. */
export type GoalEvidence = [answer: string, rows: Row[], ids: ReadonlySet<string>, names?: ReadonlyMap<string, string>];
/**
 * A result carries the host's short number (`"evidence_id": "E3"`) and the final answer cites it, so a verifier that reads
 * both names the result by it, or by the bare id of its call. Both mean one supplied row.
 */
function evidenceNames(session: Row, ids: ReadonlySet<string>): Map<string, string> {
  const names = new Map<string, string>(), rowOf = (cid: string): string | undefined => ["result:", "tool:", "call:"].map((kind) => kind + cid).find((id) => ids.has(id));
  for (const id of ids) { const cid = /^(?:result|tool|call):(.+)$/su.exec(id)?.[1], row = cid ? rowOf(cid) : undefined; if (cid && row) names.set(cid, row); }
  for (const [number, cid] of Object.entries(isDict(session.evidence_aliases) ? session.evidence_aliases : {})) { const row = typeof cid === "string" ? rowOf(cid) : undefined; if (row) names.set(number.toUpperCase(), row); }
  return names;
}
const HOST_STEPS = 60;
/**
 * What the host itself knows about the whole goal. The rows above hold the last steps of the last round only, so a
 * checker could not tell that a file was left alone, or that an early step was ever done, and sent the model off to
 * prove it: a second round for work that was finished.
 */
function hostRecord(session: Row, goal: Row): Row | null {
  const all = [...Array.isArray(session.archived_messages) ? session.archived_messages : [], ...Array.isArray(session.messages) ? session.messages : []].filter(isDict);
  const results = isDict(session.results) ? session.results : {}, answers = new Map(all.filter((row) => row.role === "tool").map((row) => [row.tool_call_id, pyStr(row.content ?? "")]));
  const steps: string[] = [], seen = new Set<unknown>();
  for (const row of all.slice(Math.max(0, all.findIndex((item) => item._message_id === goal.messageId)))) for (const call of Array.isArray(row.tool_calls) ? row.tool_calls.filter(isDict) : []) {
    if (seen.has(call.id)) continue; seen.add(call.id);
    const fn = isDict(call.function) ? call.function : {}, stored = results[String(call.id)], said = answers.get(call.id) ?? "", code = /"output": ?"(Exit code \d+)/u.exec(said)?.[1];
    let args: unknown; try { args = JSON.parse(pyStr(fn.arguments ?? "{}")); } catch { args = {}; }
    const target = isDict(args) ? ["path", "file_path", "command", "pattern", "url", "query", "patch_text"].map((key) => (args as Row)[key]).find((value) => typeof value === "string") ?? "" : "";
    const ok = isDict(stored) ? stored.ok === true : /^\{[^{]{0,60}"ok": ?true/u.test(said);
    steps.push(`${pySlice(pyStr(fn.name ?? ""), 40)} ${pySlice(pyStr(target).replace(/\s+/gu, " "), 120)} -> ${ok ? "ok" : code ?? "failed"}`);
  }
  const since = Date.parse(pyStr(goal.setAt ?? "")), files = new Set<string>();
  for (const row of Array.isArray(session.file_history) ? session.file_history : []) if (isDict(row) && Array.isArray(row.paths) && !(Date.parse(pyStr(row.at ?? "")) < since - 1000)) for (const path of row.paths) if (typeof path === "string") files.add(path);
  if (!steps.length) return null;
  return { id: "host:record", kind: "host_record", filesWritten: [...files].slice(-80), steps: steps.slice(-HOST_STEPS), ...steps.length > HOST_STEPS ? { earlierSteps: steps.length - HOST_STEPS } : {} };
}
export function goalEvidence(session: Row, goal?: Row): [string, Row[], Set<string>, Map<string, string>] {
  let final = ""; let rows: Row[] = []; const calls: string[] = [];
  for (const [index, message] of currentGoalTurn(session)) {
    if (message.role === "assistant") {
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      for (const call of toolCalls.filter(isDict)) {
        if (typeof call.id !== "string" || !call.id) continue;
        const fn = isDict(call.function) ? call.function : {}; calls.push(call.id);
        rows.push({ id: "call:" + call.id, kind: "tool_call", name: pySlice(pyStr(pyTruthy(fn.name) ? fn.name : ""), 120), arguments: boundedGoalValue(Object.hasOwn(fn, "arguments") ? fn.arguments : "", 1200) });
      }
      if (typeof message.content === "string" && pyStrip(message.content)) {
        rows.push({ id: "answer:" + (typeof message._message_id === "string" && message._message_id ? message._message_id : index), kind: "assistant_answer", content: tail(message.content, 3200) });
        if (!toolCalls.length) final = message.content;
      }
    } else if (message.role === "tool" && typeof message.tool_call_id === "string" && message.tool_call_id) { calls.push(message.tool_call_id); rows.push({ id: "tool:" + message.tool_call_id, kind: "tool_result", content: pySlice(pyStr(pyTruthy(message.content) ? message.content : ""), 3200) }); }
  }
  if (isDict(session.results)) for (const cid of new Set(calls)) if (Object.hasOwn(session.results, cid)) rows.push({ id: "result:" + cid, kind: "stored_tool_result", content: boundedGoalValue(session.results[cid]) });
  const checks = isDict(session.completion) && isDict(session.completion.delivery_checks) ? session.completion.delivery_checks : {};
  for (const [owner, record] of Object.entries(checks)) if (isDict(record)) for (const item of Array.isArray(record.items) ? record.items : []) if (isDict(item) && item.id !== "session_goal") rows.push({ id: `delivery:${owner}:${item.id ?? "unknown"}`, kind: "host_delivery_check", status: record.status ?? null, item });
  const host = goal ? hostRecord(session, goal) : null;
  rows = host ? [...rows.slice(-27), host] : rows.slice(-28); const ids = new Set(rows.map((row) => String(row.id))); return [final, rows, ids, evidenceNames(session, ids)];
}
export function goalDeliveryFailures(session: Row): string[] {
  const completion = isDict(session.completion) ? session.completion : {}, failures: string[] = [];
  const checks = isDict(completion.delivery_checks) ? completion.delivery_checks : {};
  for (const [owner, record] of Object.entries(checks)) {
    if (!isDict(record)) continue;
    for (const item of Array.isArray(record.items) ? record.items : []) if (isDict(item) && item.id !== "session_goal" && item.passed !== true) failures.push(pyStr(item.label ?? item.id ?? owner) + ": " + (Array.isArray(item.missing) ? item.missing.slice(0, 8).map(pyStr).join("；") : "交付检查未通过"));
    if (record.status === "failed" && !pyTruthy(record.items)) failures.push(pySlice(pyStr(record.reason || `${owner} 交付检查未通过`), 500));
  }
  if (completion.delivery_status === "failed" && !failures.length) failures.push("主机交付检查未通过，请查看交付清单中的失败项。");
  return failures;
}
export function goalHasResponse(session: Row): boolean { return currentGoalTurn(session).some(([, row]) => row.role === "assistant" && (typeof row.content === "string" && !!pyStrip(row.content) || pyTruthy(row.tool_calls))) || isDict(session.streaming) && pyTruthy(session.streaming.text || session.streaming.reasoning); }
