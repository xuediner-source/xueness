import { get } from "../../xuenessBridge";

export type UsageToolOutcomeTotals = {
  calls: number; failed: number; avoidable: number;
  toolMs: number; failedToolMs: number; recoveryMs: number;
  protocolRepairs: number; protocolMs: number;
};

export type UsageToolOutcomes = {
  sessions: number;
  total: UsageToolOutcomeTotals;
  groups: { group: string; avoidable: boolean; failed: number; failedToolMs: number; recoveryMs: number }[];
  tools: { name: string; calls: number; failed: number }[];
  codes: { code: string; count: number }[];
  models: (UsageToolOutcomeTotals & { model: string })[];
};

type UsageGaps = {missingInput?: number; missingOutput?: number; missingTotal?: number};
export type UsageModelSummary = UsageGaps & {
  model: string | null;
  protocol: "openai" | "anthropic" | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  requestCount: number;
  unknownRequests: number;
  costs: Record<string, number>;
};

export type UsageDailySummary = UsageGaps & {
  date: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  requestCount: number;
  unknownRequests: number;
  costs: Record<string, number>;
  models: UsageModelSummary[];
};

/** 用量汇总。/api/usage?range=... */
export type UsageSummary = {
  range: string;
  totals: { sessions: number; steps: number; completed: number };
  series: { date: string; sessions: number; steps: number }[];
  updatedAt: string;
  tokens?: UsageGaps & { input: number; output: number; total?: number; reportedRequests: number; unknownRequests: number };
  costs?: Record<string, number>;
  costSource?: string;
  dailyUsage?: UsageDailySummary[];
  models?: UsageModelSummary[];
  tokenActivity?: {
    activeDays: number;
    peakDayTokens: number;
    currentStreakDays: number;
    longestStreakDays: number;
  };
  /** Tool-call outcomes of the sessions active in the range (usage plugin). */
  toolOutcomes?: UsageToolOutcomes;
};

const DEFAULT_USAGE_RANGE = "7d";

/** GET /api/usage?range=7d|30d|all（默认 7d）。 */
export async function getUsage(range: string = DEFAULT_USAGE_RANGE, signal?: AbortSignal): Promise<UsageSummary> {
  return get<UsageSummary>(`/api/usage?range=${encodeURIComponent(range)}`, signal);
}

const numberFormatCache = new Map<string, Intl.NumberFormat>();
const dateFormatCache = new Map<string, Intl.DateTimeFormat>();

function cachedNumberFormat(tag: string, key: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const cacheKey = `${tag}:${key}`;
  let formatter = numberFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(tag || undefined, options);
    numberFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

function cachedDateFormat(tag: string, key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const cacheKey = `${tag}:${key}`;
  let formatter = dateFormatCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(tag, options);
    dateFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

export function usageDayIndex(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const value = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(value) ? Math.floor(value / 86_400_000) : null;
}

export function usageDayKey(index: number): string {
  return new Date(index * 86_400_000).toISOString().slice(0, 10);
}

export function usageLocalTodayKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function formatUsageCompact(value: number, locale: string): string {
  return cachedNumberFormat(locale === "en" ? "en-US" : "zh-CN", "compact", { notation: "compact", maximumFractionDigits: 1 })
    .format(Number.isFinite(value) ? value : 0);
}

export function formatUsageCount(value: number, locale: string): string {
  return cachedNumberFormat(locale === "en" ? "en-US" : "zh-CN", "count", { maximumFractionDigits: 0 })
    .format(Number.isFinite(value) ? value : 0);
}

export function formatUsageDate(date: string, locale: string, options?: Intl.DateTimeFormatOptions): string {
  const index = usageDayIndex(date);
  if (index === null) return date;
  const key = options ? `${options.weekday ?? ""}:${options.year ?? ""}:${options.month ?? ""}:${options.day ?? ""}` : "default";
  return cachedDateFormat(locale === "en" ? "en-US" : "zh-CN", `date:${key}`, { month: "short", day: "numeric", timeZone: "UTC", ...options })
    .format(new Date(index * 86_400_000));
}

export function formatUsageMonth(date: string, locale: string): string {
  const index = usageDayIndex(date);
  if (index === null) return "";
  return cachedDateFormat(locale === "en" ? "en-US" : "zh-CN", "month", { month: "short", timeZone: "UTC" })
    .format(new Date(index * 86_400_000));
}

export function formatUsageCosts(costs: Record<string, number> | undefined): string {
  const formatter = cachedNumberFormat("", "cost", { maximumFractionDigits: 6 });
  return Object.entries(costs ?? {})
    .filter(([, amount]) => Number.isFinite(amount) && amount >= 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amount]) => `${formatter.format(amount)} ${currency}`)
    .join(" · ");
}
