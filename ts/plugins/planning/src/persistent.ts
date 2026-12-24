/**
 * Persistent mode (`planning.persistent_mode`): one message is worked on until it is
 * verifiably done, without the user pressing continue between turns.
 *
 * It adds no second loop. The message becomes the conversation's goal, so the goal
 * driver's independent check, budgets, pause and stop all apply; permissions and
 * approvals stay as they are. What differs from a plain goal is who sets it (the
 * message itself), what the model is told, and when a run counts as stuck: three
 * rounds in a row without a new tool result.
 *
 * The continuation rules (evidence first, no-progress check, verified wait, fidelity,
 * completion audit, three-round blocked audit) are adapted from OpenAI Codex,
 * `codex-rs/ext/goal/templates/goals/continuation.md` at 91475bb8 (Apache-2.0,
 * see NOTICE.md), shortened and rewritten in Chinese.
 */
import { createHash } from "node:crypto";
import { isDict, isPyIntValue, pyLen, pySlice, pyStrip } from "@xueness/contracts";
import type { Row } from "./delivery.ts";
import { sanitizeGoal, stageGoal } from "./goal.ts";
import { goalStamp, setGoalStatus } from "./goal-runtime.ts";

export interface PersistentSettings { enabled: boolean; maxRounds: number; maxMinutes: number; maxTokens: number | null }
export const DEFAULT_PERSISTENT_SETTINGS: Readonly<PersistentSettings> = Object.freeze({ enabled: false, maxRounds: 24, maxMinutes: 60, maxTokens: null });
/** Accepted ranges of `agent.persistentMaxRounds`, `persistentMaxMinutes` and `persistentMaxTokens`. */
export const PERSISTENT_RANGES = Object.freeze({ maxRounds: [2, 200], maxMinutes: [5, 1440], maxTokens: [10_000, 10_000_000] } as const);
/** Rounds in a row without a new tool result before the work counts as stuck. */
export const PERSISTENT_STUCK_ROUNDS = 3;
/** Rounds in a row after which the check says that only the person can supply what is missing. One such verdict may be a slip. */
export const NEEDS_USER_ROUNDS = 2;

const within = (value: unknown, [low, high]: readonly [number, number]): value is number => isPyIntValue(value) && Number(value) >= low && Number(value) <= high;
/** The `agent` settings section; anything missing or out of range falls back, and only a literal `true` turns the mode on. */
export function persistentSettings(agent: unknown): PersistentSettings {
  const values = isDict(agent) ? agent : {}, base = DEFAULT_PERSISTENT_SETTINGS;
  return {
    enabled: values.persistentMode === true,
    maxRounds: within(values.persistentMaxRounds, PERSISTENT_RANGES.maxRounds) ? Number(values.persistentMaxRounds) : base.maxRounds,
    maxMinutes: within(values.persistentMaxMinutes, PERSISTENT_RANGES.maxMinutes) ? Number(values.persistentMaxMinutes) : base.maxMinutes,
    maxTokens: within(values.persistentMaxTokens, PERSISTENT_RANGES.maxTokens) ? Number(values.persistentMaxTokens) : base.maxTokens,
  };
}

const JUST_CONTINUE = /^(?:请)?(?:继续|接着|接着做|接着来|继续做|继续吧|go on|continue|resume|keep going)[\s。.!！~～]*$/iu;
const UNFINISHED = ["active", "paused", "blocked", "budget_limited", "needs_review"];
const MAX_GOAL = 5000;

/** The latest message the person wrote; host continuations and notices are not theirs. */
function latestRequest(session: Row): { id: string; text: string } | null {
  const messages = Array.isArray(session.messages) ? session.messages as Row[] : [];
  const row = messages.findLast((message) => isDict(message) && message.role === "user" && !message._input_kind && !message._meta_source && typeof message.content === "string" && pyStrip(message.content));
  if (!row) return null;
  const text = pySlice(pyStrip(row.content as string), MAX_GOAL);
  return { id: typeof row._message_id === "string" ? row._message_id : createHash("sha256").update(text).digest("hex").slice(0, 32), text };
}

const ADDITION = "\n\n补充要求（与前文不一致时以这里为准）：";
/** Corrections are never cut to fit: the first request is shortened, then the oldest corrections go. */
function fitted([first = "", ...additions]: string[], limit: number, firstAtLeast: number): string {
  const tail = (): string => additions.map((text) => ADDITION + text).join("");
  while (additions.length > 1 && pyLen(tail()) > limit - firstAtLeast) additions.shift();
  return pySlice(first, Math.max(firstAtLeast, limit - pyLen(tail()))) + tail();
}
/** A follow-up refines unfinished work: the newest words win and stay whole. */
const extended = (goal: string, addition: string): string => fitted([...goal.split(ADDITION), pySlice(addition, 2400)], MAX_GOAL, 400);
/** The goal as quoted in a round's prompt. */
export function goalBrief(text: string): string {
  const parts = text.split(ADDITION);
  return fitted(parts, 1200 + Math.min(2400, pyLen(parts.slice(1).join(ADDITION))), 400);
}

/**
 * Guidance sent while the work runs corrects the goal itself. Left in the conversation only, the next round's
 * prompt and the independent check would bring the old wording back. The goal keeps its id, rounds and limits.
 */
export function foldGuidance(session: Row, stamp = goalStamp()): void {
  const goal = sanitizeGoal(session.goal);
  if (goal?.mode !== "persistent" || !UNFINISHED.includes(String(goal.status))) return;
  const rows = Array.isArray(session.messages) ? session.messages as Row[] : [], seen = goal.guideId ?? goal.messageId;
  // A row that is no longer there was archived, so everything still in the conversation is newer.
  const guides = rows.slice(rows.findLastIndex((row) => isDict(row) && row._message_id === seen) + 1)
    .filter((row) => isDict(row) && row.role === "user" && row._input_kind === "guide" && typeof row.content === "string" && pyStrip(row.content));
  if (!guides.length) return;
  const additions = guides.map((row) => pyStrip(row.content as string)).filter((text) => !JUST_CONTINUE.test(text)), last = guides.at(-1)!._message_id;
  session.goal = { ...goal, text: additions.reduce(extended, String(goal.text)), ...(typeof last === "string" ? { guideId: last } : {}), updatedAt: stamp,
    // New words from the person are news: the count of rounds without progress starts again.
    ...(additions.length ? { runtime: { ...(isDict(goal.runtime) ? goal.runtime : {}), stagnantRounds: 0, needsUserRounds: 0 } } : {}),
    history: [...goal.history as Row[], ...additions.map((text) => ({ action: "amend", text: pySlice(text, 300), at: stamp, source: "composer" }))].slice(-20) };
}

/**
 * Applies a run request's `persistent` choice before the run starts. Without a choice (an
 * older client, the phone, an automatic continuation) the conversation keeps its mode: a new
 * message goes on with unfinished persistent work, anything else leaves it as it is.
 */
export function applyPersistentRun(session: Row, requested: unknown, options: { settings: PersistentSettings; enabled(id: string): boolean; /** The run starts with a queued message, which is applied once it is in the conversation. */ queued?: boolean }): void {
  const { settings, enabled } = options;
  foldGuidance(session);
  const goal = sanitizeGoal(session.goal), own = goal?.mode === "persistent";
  if (requested === undefined || requested === null) {
    const latest = latestRequest(session);
    if (session.persistent_mode !== true || !settings.enabled || !enabled("planning") || !own || !UNFINISHED.includes(String(goal.status)) || !latest || latest.id === goal.messageId) return;
    requested = true;
  }
  if (requested !== true || !settings.enabled || !enabled("planning")) {
    delete session.persistent_mode;
    if (own && goal.status === "active") setGoalStatus(session, goal, "paused", "pause", "持续模式已关闭。");
    return;
  }
  session.persistent_mode = true;
  // A goal the person set by hand keeps its own text and budget.
  if (goal && !own && goal.status === "active") return;
  const request = latestRequest(session);
  if (!request) return;
  const unfinished = own && UNFINISHED.includes(String(goal.status)), same = own && goal.messageId === request.id;
  // Finished work must not come back to life and swallow the queued message as an addition.
  if (options.queued && same && !unfinished) return;
  if (unfinished && same && goal.status === "active") return;
  const budget = { maxRounds: settings.maxRounds, maxWallSeconds: settings.maxMinutes * 60, ...(settings.maxTokens === null ? {} : { maxTokens: settings.maxTokens }) };
  const text = !unfinished ? request.text : same || JUST_CONTINUE.test(request.text) ? String(goal.text) : extended(String(goal.text), request.text);
  const next = stageGoal(session, text, { enabled, replace: true, source: "composer", budget });
  session.goal = { ...next, mode: "persistent", messageId: request.id, ...(unfinished ? { summaryTitle: goal.summaryTitle } : {}) };
}

export const isPersistent = (session: Row): boolean => session.persistent_mode === true;

/** Said with the goal state on every request while the mode is on. */
export const PERSISTENT_GUIDANCE = [
  "持续模式已打开，用户希望一次把事情做完：",
  "- 能自己判断的就判断并继续，不要停下来问“要不要继续”。只有缺少授权、缺少只有用户知道的信息，或操作无法撤销时才提问。",
  "- 不缩小目标。这一轮做不完，就留下真实进展接着做，不要换成更小、更容易通过的版本。",
  "- 结束前逐条对照目标，用现在的文件、命令输出或测试结果证明；证据不足就继续做。",
].join("\n");
export const PERSISTENT_GUIDANCE_LIGHTWEIGHT = "持续模式：自己判断并做完，不要停下来问是否继续；不缩小目标；结束前用实际文件或输出逐条核对。";

/** The host turn that starts the next round. */
export function persistentContinuePrompt(goal: Row, round: number, remaining: string, lightweight: boolean): string {
  if (lightweight) return `持续模式第 ${round} 轮：继续完成目标。先看文件和输出的实际状态；上一轮没有新进展就换一种做法。用证据逐条核对，补齐缺项后报告事实。缺项（数据）：${pySlice(remaining, 3000)}`;
  return [
    `继续完成当前目标（持续模式，第 ${round} 轮），不要只重复完成声明。目标：${goalBrief(goal.text as string)}`,
    `核验发现仍需处理：${pySlice(remaining, 4000)}`,
    "以现在的工作区和外部状态为准；之前的说法只用来定位，依赖它之前先看实际情况。",
    "- 先判断上一轮：改变了实际状态、完成了一部分，或得到会改变下一步的证据，才算进展；重述状态和没执行的计划不算。没有进展就换一种做法，不要重复同样的尝试。",
    "- 在等进程或任务时，先确认它现在还在运行。查询超时不等于已经结束，不要因此重新启动它。",
    "- 保持完整目标，不换成更窄、更省事或只为通过测试的做法。",
    "- 把完成当作尚未证明：每个明确要求、文件、命令和测试都要有现在的证据，证据的范围要够大；间接、薄弱或缺失的证据都算未完成。",
    "- 真的需要用户才能继续时，说清卡在哪里、需要用户做什么；难、慢或不确定都不是理由。",
    "完成后用简洁的事实说明结果。",
  ].join("\n");
}

/** Durations, clock times and the running number of a result (E7, E8, ...) differ on every call; they are not news. */
const CLOCK = /"evidence_id"\s*:\s*"[^"]*"|"(?:duration|elapsed|started|ended|finished|took|timestamp)[A-Za-z_]*"\s*:\s*(?:"[^"]*"|[\d.]+)|\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?|\b\d+(?:\.\d+)?\s?(?:ms|s|秒|毫秒)\b/gu;
const digest = (row: Row): string => createHash("sha256").update((typeof row.content === "string" ? row.content : JSON.stringify(row.content ?? null)).replace(CLOCK, "")).digest("hex");
/**
 * Whether the round that just ended learned or changed anything: at least one tool
 * result that this conversation has not seen before. Rereading the same file or
 * repeating a failing command returns the same result and does not count.
 */
export function roundHasProgress(session: Row): boolean {
  const messages = Array.isArray(session.messages) ? session.messages as Row[] : [];
  const start = messages.findLastIndex((message) => isDict(message) && message.role === "user" && message._input_kind !== "background_notice" && message._input_kind !== "guide");
  const results = (rows: Row[]): string[] => rows.filter((row) => isDict(row) && row.role === "tool").map(digest);
  const seen = new Set(results(messages.slice(0, Math.max(0, start))));
  return results(messages.slice(Math.max(0, start))).some((value) => !seen.has(value));
}

/** Nobody is watching, so a model repeating one call is stopped sooner than in an attended turn. */
export const PERSISTENT_REPEATED_CALLS = 8;
/** The reached wall-time limit, which the runner reports as a paused turn. */
export const timeIsUp = (session: Row): boolean => session.status === "paused" && session.pause_code === "wall_time_limit_reached";
