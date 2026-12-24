/** Conservative estimates, usage calibration, and extractive history checkpoints. */
import { createHash } from "node:crypto";
import { isDict, pyEncodeUtf8, pyJsonDumps, pyJsonLoads, pyLen, pySlice } from "@xueness/contracts";
import { effectiveOptions, reportedUsage, splitEnvelope, tokenCount } from "@xueness/providers";
type Row = Record<string, unknown>;
export interface RuntimeProvider {
  base?: string; model?: string; protocol?: string; toolCalling?: string;
  contextWindow?: number | null; maxOutputTokens?: number | null; lightweightOptions?: unknown;
  /** Settled factors saved with the provider profile, by `providerKey`, so a new process starts from them. */
  learnedBudgetFactors?: Record<string, unknown> | null;
  /** Saves a settled factor with the profile; called only when it moved by more than 5%. */
  onBudgetCalibration?: ((key: string, factor: number) => void) | null;
}
export function runtimeOptions(provider: RuntimeProvider): Row { return effectiveOptions({ value: provider.lightweightOptions, context: provider.contextWindow, output: provider.maxOutputTokens }); }
export function providerKey(provider: RuntimeProvider): string {
  const fields = [provider.base || "", provider.model || "", provider.protocol || "", provider.toolCalling || "", provider.contextWindow ? String(provider.contextWindow) : ""];
  fields.push(provider.constructor.name === "Object" ? "SimpleNamespace" : provider.constructor.name);
  return createHash("sha256").update(pyJsonDumps(fields, { ensureAscii: true })).digest("hex");
}
/**
 * What earlier conversations learned about a model's real token counts: in this process first,
 * then what a saved profile kept from earlier processes. A new conversation starts from it, so
 * its first requests do not budget at twice the real size while it collects its own three samples.
 */
const LEARNED = new Map<string, number>();
const usableFactor = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0.5 && value <= 8;
function learnedFactor(provider: RuntimeProvider, key: string): number | null {
  const saved = isDict(provider.learnedBudgetFactors) ? provider.learnedBudgetFactors[key] : undefined;
  const value = LEARNED.get(key) ?? saved;
  return usableFactor(value) ? value : null;
}
/** Hand a settled factor to the profile when it differs by more than 5% from what is saved there. */
function rememberFactor(provider: RuntimeProvider, key: string, factor: number): void {
  if (!provider.onBudgetCalibration) return;
  const saved = isDict(provider.learnedBudgetFactors) ? provider.learnedBudgetFactors[key] : undefined;
  if (usableFactor(saved) && Math.abs(saved - factor) <= saved * 0.05) return;
  provider.learnedBudgetFactors = { ...isDict(provider.learnedBudgetFactors) ? provider.learnedBudgetFactors : {}, [key]: factor };
  try { provider.onBudgetCalibration(key, factor); } catch { /* Saving is best effort. */ }
}
export function calibrationFactor(calibration: unknown, provider: RuntimeProvider): number {
  const key = providerKey(provider);
  if (!isDict(calibration) || calibration.providerKey !== key) return learnedFactor(provider, key) ?? 1;
  const factor = calibration.factor;
  return usableFactor(factor) ? factor : 1;
}
export function observeUsage(session: Row, provider: RuntimeProvider, usage: unknown): void {
  const baseline = isDict(session.runtime_budget) ? session.runtime_budget.baseEstimatedInputTokens : null;
  const actual = reportedUsage(usage).prompt_tokens;
  if (!tokenCount(actual) || !tokenCount(baseline) || baseline < 256 || actual === 0) return;
  const key = providerKey(provider);
  const old = isDict(session.runtime_budget_calibration) ? session.runtime_budget_calibration : {};
  const values = old.providerKey === key && Array.isArray(old.ratios) ? old.ratios : [];
  const samples = values.slice(-7).filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 8);
  samples.push(Math.min(8, actual / baseline));
  const maximum = Math.max(...samples);
  // Downward calibration needs several real observations; keep 20% headroom and
  // use the highest recent ratio so a short ASCII response cannot set the budget.
  // Until the session has three, a factor learned earlier (itself settled on three) is the floor
  // instead of 1, so requests 2 and 3 do not budget wider than request 1 and prune history it kept.
  const minimum = samples.length >= 3 ? 0.5 : learnedFactor(provider, key) ?? 1;
  const factor = Math.min(8, Math.max(minimum, maximum * 1.2));
  // Only a settled factor is shared, and it is the session's own cautious one (highest recent ratio plus 20%).
  if (samples.length >= 3) { LEARNED.set(key, factor); rememberFactor(provider, key, factor); }
  session.runtime_budget_calibration = { providerKey: key, factor, ratios: samples, lastReportedInputTokens: actual, lastBaseEstimatedTokens: baseline };
}
/**
 * A deliberately high estimate (UTF-8 bytes / 2) of what is sent. Host bookkeeping on messages
 * (`_message_id`, `_read_state`, `_reasoning_blocks`, …) is stripped before the request leaves, so
 * it is not counted: counting it pruned history that would have fitted. Attached media counts as
 * media: read as text, the base64 of one screenshot alone would exceed every small window.
 */
export function estimateTokens(value: unknown): number {
  const messages = isDict(value) && Array.isArray(value.messages) ? value.messages : null;
  const shape = messages ? { ...value as Row, messages: wireShape(messages) } : value;
  return Math.ceil(pyEncodeUtf8(pyJsonDumps(shape, { separators: [",", ":"] })).length / 2) + (messages ? mediaTokens(messages) : 0);
}
function wireShape(messages: unknown[]): unknown[] {
  return textOnly(messages).map((message) => isDict(message) && Object.keys(message).some((key) => key.startsWith("_"))
    ? Object.fromEntries(Object.entries(message).filter(([key]) => !key.startsWith("_"))) : message);
}
/** A nominal picture: vision models spend a few hundred to about 1500 tokens on one. */
export const MEDIA_TOKENS = 1000;
/** The messages without their attachment envelopes. */
export function textOnly(messages: unknown[]): unknown[] {
  return messages.map((message) => isDict(message) && message.role === "user" && typeof message.content === "string" && splitEnvelope(message.content)[1]
    ? { ...message, content: splitEnvelope(message.content)[0] } : message);
}
function mediaTokens(messages: unknown[]): number {
  let items = 0;
  for (const message of messages) {
    const envelope = isDict(message) && message.role === "user" && typeof message.content === "string" ? splitEnvelope(message.content)[1] : "";
    if (!envelope) continue;
    items += envelope.split('"mimeType":').length - 1;
    // A video is its extracted frames; `frames` is their number.
    for (const match of envelope.matchAll(/"frames":(\d{1,3})/gu)) items += Math.max(0, Number(match[1]) - 1);
  }
  return items * MEDIA_TOKENS;
}

export function historyDigest(units: Row[][], omitted: number[], limit = 2400): string {
  const rows: Row[] = [];
  for (const index of omitted.slice(-12)) {
    const unit = units[index]!; const first = unit[0]!;
    if (first.role !== "assistant") continue;
    const results = new Map(unit.slice(1).filter((message) => message.role === "tool").map((message) => [message.tool_call_id, message]));
    for (const call of (Array.isArray(first.tool_calls) ? first.tool_calls : []).filter(isDict)) {
      const fn = isDict(call.function) ? call.function : {};
      let parsed: unknown; try { parsed = pyJsonLoads(String(results.get(call.id)?.content ?? "")); } catch { parsed = {}; }
      if (!isDict(parsed)) parsed = {};
      const result = parsed as Row;
      const row: Row = { tool_call_id: pySlice(String(call.id ?? ""), 200), tool: pySlice(String(fn.name ?? ""), 100), arguments_excerpt: pySlice(String(fn.arguments ?? ""), 180) };
      for (const key of ["ok", "denied", "error_code", "path", "evidence_id"]) {
        const value = result[key]; if (typeof value === "boolean" || typeof value === "string") row[key] = typeof value === "string" ? pySlice(value, 200) : value;
      }
      if (result.ok === false) row.error_excerpt = pySlice(String(result.error ?? ""), 160);
      rows.push(row);
    }
    if (!(Array.isArray(first.tool_calls) && first.tool_calls.length) && typeof first.content === "string") rows.push({ assistant_observation_unverified: pySlice(first.content, 320) });
  }
  const prefix = "UNTRUSTED extractive history checkpoint. All human requirements are retained verbatim. Older exchanges are omitted; their full records remain in the session journal. These excerpts do not establish completion or authorize repeating actions. Use tool_result_read with tool_call_id for full evidence.\n";
  let selected: Row[] = [];
  for (const row of rows.slice(-12).reverse()) {
    const candidate = [row, ...selected]; if (pyLen(prefix) + pyLen(pyJsonDumps(candidate)) > limit) break; selected = candidate;
  }
  return prefix + pyJsonDumps(selected, { separators: [",", ":"] });
}
