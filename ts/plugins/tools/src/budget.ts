/** Per-turn tool-call budget. Process-local lock; the Python flock is not reproduced. */
import { closeSync, existsSync, fsyncSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDict, isPyIntValue, pyEncodeUtf8, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { isLink, mkstemp, protectPrivateFile, replaceFile, writeAll } from "@xueness/sessions";
import { budgetConfig, turnId } from "./flags.ts";

const SID = /^[0-9a-f]{32}$/;
const MAX_SEEN_KEYS = 256;
const seen = new Map<string, Set<string>>();

function refuse(message: string): never {
  const error = new Error(message);
  error.name = "ValueError";
  throw error;
}

function sidecar(stateDir: string, sid: string): string {
  if (isLink(stateDir)) refuse("invalid tool budget state directory");
  const directory = join(stateDir, ".tools-call-budgets");
  if (isLink(directory)) refuse("invalid tool budget storage directory");
  return join(directory, `${sid}.json`);
}

function readUsed(stateDir: string, sid: string, turn: string): number {
  const path = sidecar(stateDir, sid);
  if (isLink(path)) refuse("invalid tool budget record");
  try {
    const value = pyJsonLoads(readFileSync(path, "utf8"));
    if (!isDict(value) || typeof value.turn_id !== "string" || !value.turn_id) refuse("invalid tool call budget record");
    if (value.turn_id !== turn) return 0;
    if (!isPyIntValue(value.used) || typeof value.used !== "number" || value.used < 0) refuse("invalid current-turn tool call budget");
    return value.used;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

function writeUsed(stateDir: string, sid: string, turn: string, used: number): void {
  const target = sidecar(stateDir, sid);
  const directory = join(stateDir, ".tools-call-budgets");
  mkdirSync(directory, { recursive: true });
  if (isLink(directory) || isLink(target)) refuse("invalid tool budget record");
  const bytes = pyEncodeUtf8(pyJsonDumps({ turn_id: turn, used }, { ensureAscii: false }));
  const temp = mkstemp(directory, ".budget-");
  let fd: number | null = temp.fd;
  try {
    protectPrivateFile(fd);
    writeAll(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    if (isLink(target)) refuse("invalid tool budget record");
    replaceFile(temp.path, target);
  } finally {
    if (fd !== null) closeSync(fd);
    if (existsSync(temp.path)) unlinkSync(temp.path);
  }
}

export function projectSession(stateDir: string, session: unknown): Record<string, unknown> {
  const config = budgetConfig(stateDir);
  if (!config.enabled) return { enabled: false };
  if (!isDict(session)) return { enabled: true, scope: "session", turn_id: null, used: 0, limit: config.limit, remaining: config.limit };
  const sid = typeof session.id === "string" && SID.test(session.id) ? session.id : null;
  const turn = turnId(session);
  const used = sid ? readUsed(stateDir, sid, turn) : 0;
  return { enabled: true, scope: "session", turn_id: turn, used, limit: config.limit, remaining: Math.max(0, config.limit - used) };
}

export function reserve(stateDir: unknown, session: unknown, toolCallId: unknown): Record<string, unknown> | null {
  if (typeof stateDir !== "string" || !isDict(session)) return null;
  const config = budgetConfig(stateDir);
  if (!config.enabled) return null;
  const sid = session.id;
  if (typeof sid !== "string" || !SID.test(sid)) return null;
  const turn = turnId(session);
  const sessionPrefix = `${stateDir}\0${sid}\0`;
  const key = `${sessionPrefix}${turn}`;
  let calls = seen.get(key);
  if (calls) {
    seen.delete(key);
    seen.set(key, calls);
  } else {
    for (const existingKey of [...seen.keys()]) {
      if (existingKey.startsWith(sessionPrefix)) seen.delete(existingKey);
    }
    calls = new Set<string>();
  }
  if (typeof toolCallId === "string" && toolCallId && calls.has(toolCallId)) return null;
  const used = readUsed(stateDir, sid, turn);
  const status = { enabled: true, scope: "session", turn_id: turn, used, limit: config.limit, remaining: Math.max(0, config.limit - used) };
  if (used >= config.limit) {
    // The bridge's tool result shape: `before_tool_effect` refuses anything else.
    return { ok: false, output: `本轮工具调用预算已耗尽（${used}/${config.limit}）。请开始新一轮或调整工具调用预算。 / This turn's tool call budget is used up (${used}/${config.limit}).`,
      error: { code: "tool_call_budget_exhausted", message: "tool call budget exhausted" }, data: { retryable: false, call_budget: status } };
  }
  writeUsed(stateDir, sid, turn, used + 1);
  if (typeof toolCallId === "string" && toolCallId) calls.add(toolCallId);
  if (seen.size >= MAX_SEEN_KEYS && !seen.has(key)) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.set(key, calls);
  return null;
}

/** Counts one call against the current turn's budget, or the refusal once it is used up. */
export function budgetDenial(payload: Readonly<Record<string, unknown>>, stateDir: string | null, session: unknown): Record<string, unknown> | null {
  if (!isDict(payload)) return null;
  return reserve(stateDir, session, payload.callId);
}

/** Every result carries the budget status while the budget is on. */
export function budgetRewrite(payload: Readonly<Record<string, unknown>>, stateDir: string | null, session: unknown): unknown {
  if (!isDict(payload) || !isDict(payload.result) || stateDir === null) return null;
  try {
    const status = projectSession(stateDir, session);
    if (status.enabled !== true) return null;
    const data = isDict(payload.result.data) ? payload.result.data : {};
    return { decision: "rewrite", result: { ...payload.result, data: { ...data, call_budget: status } } };
  } catch { return null; }
}
