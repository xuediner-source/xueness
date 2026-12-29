/**
 * `/api/tool_judge/settings` (GET, POST), `/api/tool_judge/stats` (GET) and `/api/tool_judge/test` (POST):
 * the test shows the chosen model one command that is sure to fail, so a wrong address, key or a model that
 * cannot keep the format is found here and not as verdicts that never arrive.
 * Every other path is unowned. Disabled plugin: 403, as for other plugins.
 */
import { isDict } from "@xueness/contracts";
import { EndpointSettingsError, refusalFacts, refusalOf, refusalText } from "@xueness/sessions";
import { judgeQuestions, verdictsFrom, type AskDecision } from "./decision-questions.ts";
import { COUNTERS, type Totals } from "./stats.ts";
import { judgeTarget, publicJudgeSettings, readJudgeSettings, writeJudgeSettings, type JudgeTarget } from "./settings.ts";
import { judgeMessages, parseVerdicts, VERDICTS } from "./verdicts.ts";

type Row = Record<string, unknown>;
export const TOOL_JUDGE_HTTP_ROUTES = ["GET /api/tool_judge/settings", "POST /api/tool_judge/settings", "GET /api/tool_judge/stats", "POST /api/tool_judge/test"] as const;
const RANGES: Record<string, number | null> = { "7d": 7, "30d": 30, all: null };

export interface ToolJudgeHttpOptions {
  stateDir: string;
  enabled(id: string): boolean;
  /** Saved sessions with their modification time (seconds) and judge counters. */
  sessions(cutoff: number | null): Iterable<{ mtime: number; stats: unknown }>;
  now?: () => number;
  /** Sends the judge's request to the target; absent where real model calls are not allowed. */
  ask?(target: JudgeTarget, messages: Row[], options: { timeoutSeconds: number; outputTokens: number }): Promise<Row>;
  /** The same for a decision model; null when the target is a chat model. */
  decision?(target: JudgeTarget): AskDecision | null;
}
export interface ToolJudgeHttp {
  routes: readonly string[];
  owns(method: string, parts: readonly string[]): boolean;
  dispatch(method: string, parts: readonly string[], query: Readonly<Record<string, unknown>>, data: unknown): Promise<[number, Row] | null>;
}

const WINDOWS = process.platform === "win32";
/** A line that is sure to fail in the shell of this computer: PowerShell 5.1 has no `&&` and its `ls` knows no `-la`, Bash has no `Get-ChildItem`. */
export const TEST_CALL = Object.freeze({ name: "exec", input: { command: WINDOWS ? "ls -la && npm test" : "Get-ChildItem -Force | Where-Object { $_.Name -like '*.test.*' }" }, schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } });
const TEST_PLATFORM = WINDOWS ? "win32 (PowerShell 5.1: no && or ||; Unix flags like ls -la do not work)" : `${process.platform} (Bash; PowerShell is not installed)`;
const TEST_SECONDS = 60;

async function testJudge(options: ToolJudgeHttpOptions): Promise<[number, Row]> {
  const settings = readJudgeSettings(options.stateDir), target = judgeTarget(settings);
  if (!target) return [400, { error: "还没有选择判定模型。" }];
  if (!options.ask) return [403, { error: "当前运行方式不允许调用真实模型。" }];
  const began = performance.now();
  let answer: Row;
  try {
    const calls = [{ ...TEST_CALL }], goal = "Run the tests of this project.", decide = options.decision?.(target);
    answer = decide ? verdictsFrom(await decide(judgeQuestions({ calls, goal, recent: [], platform: TEST_PLATFORM }), { timeoutSeconds: TEST_SECONDS }), 1) : await options.ask(target, judgeMessages(calls, goal, [], TEST_PLATFORM), { timeoutSeconds: TEST_SECONDS, outputTokens: settings.maxOutputTokens });
  }
  catch (error) {
    if (error instanceof Error && /did not finish/iu.test(error.message)) return [200, { ok: false, error: `它还没说出结论，${settings.maxOutputTokens} 个 token 就用完了，多半是会先思考的模型。把「回答最长」调大，或换一个不思考的小模型。`, refusal: { kind: "unfinished", status: settings.maxOutputTokens, reason: null } }];
    // The service answered, but not with the one JSON object a verdict is.
    if (error instanceof Error && error.name !== "TimeoutError" && refusalOf(error).status === null && /JSON|handoff|SyntaxError|decision response/iu.test(`${error.name} ${error.message}`)) return [200, UNREADABLE];
    return [200, { ok: false, error: refusalText(error), refusal: refusalFacts(error) }];
  }
  const seconds = Math.round((performance.now() - began) / 100) / 10;
  const raw = Array.isArray(answer.verdicts) ? answer.verdicts.find((item) => isDict(item) && item.call === 1) : null;
  if (!isDict(raw) || !(VERDICTS as readonly unknown[]).includes(raw.verdict)) return [200, UNREADABLE];
  const [verdict] = parseVerdicts(answer, 1);
  return [200, { ok: true, verdict: verdict!.verdict, reason: verdict!.reason, seconds, tooSlow: seconds * 1000 > settings.timeoutMs }];
}
const UNREADABLE = { ok: false, error: "它回答了，但没有按判定要求的格式回答，实际使用时会当作「不可用」直接放行。换一个更守格式的模型试试。", refusal: { kind: "format", status: null, reason: null } };

const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

/** Sum of the judge counters of sessions changed since `cutoff` (seconds), or of all sessions. */
export function aggregateJudgeStats(sessions: Iterable<{ mtime: number; stats: unknown }>, cutoff: number | null): Row | null {
  const total = Object.fromEntries(COUNTERS.map((key) => [key, 0])) as Totals;
  const models = new Map<string, { requests: number; judged: number; judgeMs: number; failures: number }>();
  let count = 0;
  for (const { mtime, stats } of sessions) {
    if (cutoff !== null && mtime < cutoff) continue;
    if (!isDict(stats) || stats.version !== 1 || !isDict(stats.total)) continue;
    count += 1;
    for (const key of COUNTERS) total[key] += finite(stats.total[key]);
    if (isDict(stats.models)) for (const [name, row] of Object.entries(stats.models)) {
      if (!isDict(row)) continue;
      const entry = models.get(name) ?? { requests: 0, judged: 0, judgeMs: 0, failures: 0 };
      entry.requests += finite(row.requests); entry.judged += finite(row.judged); entry.judgeMs += finite(row.judgeMs); entry.failures += finite(row.failures);
      models.set(name, entry);
    }
  }
  if (!count) return null;
  return { sessions: count, total, models: [...models].map(([model, row]) => ({ model, ...row })).sort((a, b) => b.judged - a.judged).slice(0, 12) };
}

export function createToolJudgeHttp(options: ToolJudgeHttpOptions): ToolJudgeHttp {
  const owns = (_method: string, parts: readonly string[]): boolean => parts.length === 3 && parts[0] === "api" && parts[1] === "tool_judge" && (parts[2] === "settings" || parts[2] === "stats" || parts[2] === "test");
  return {
    routes: TOOL_JUDGE_HTTP_ROUTES,
    owns,
    async dispatch(method, parts, query, data) {
      if (!owns(method, parts)) return null;
      if (!options.enabled("tool_judge")) return [403, { error: "plugin disabled or dependency unavailable: tool_judge", plugin: "tool_judge" }];
      const verb = (method || "").toUpperCase();
      if (parts[2] === "stats") {
        if (verb !== "GET") return [405, { error: "仅支持 GET。" }];
        // Query values arrive as string arrays (`?range=7d` is `["7d"]`).
        const requested: unknown = Array.isArray(query.range) ? query.range[0] : query.range;
        const range = typeof requested === "string" && Object.hasOwn(RANGES, requested) ? requested : "30d";
        const days = RANGES[range] ?? null;
        const now = options.now?.() ?? Date.now() / 1000;
        const cutoff = days === null ? null : now - days * 86_400;
        return [200, { range, stats: aggregateJudgeStats(options.sessions(cutoff), cutoff) }];
      }
      try {
        if (parts[2] === "test") return verb === "POST" ? await testJudge(options) : [405, { error: "仅支持 POST。" }];
        if (verb === "GET") return [200, { settings: publicJudgeSettings(options.stateDir) }];
        if (verb === "POST") return [200, { settings: publicJudgeSettings(options.stateDir, writeJudgeSettings(options.stateDir, data)) }];
      } catch (error) {
        if (error instanceof EndpointSettingsError) return [400, { error: error.message }];
        if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") return [500, { error: "无法读写工具调用判定设置，请检查本地目录权限。" }];
        throw error;
      }
      return [405, { error: "仅支持 GET 和 POST。" }];
    },
  };
}
