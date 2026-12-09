/**
 * Rank (variant, engine) pairs for a goal and answer "which quantisation": the top picks, the best
 * result per variant, and engines that give the same plan as a pick (wrappers of one runtime).
 */
import { engineById } from "./catalog.ts";
import { evaluateAll, type EstimateOptions } from "./estimate.ts";
import type { LaunchSource } from "./launch-hints.ts";
import { nativeLowBit } from "./profile-gguf.ts";
import { codingDrop, estimateQuality, type CapabilityBasis, type QualityEstimate, type RetentionBasis } from "./quality.ts";
import type { EngineResult, Goal, Hardware, ModelProfile, SpeedClass } from "./types.ts";

/** The quality behind a pick: base-model capability × the share this file keeps (see quality.ts). */
export interface PickQuality {
  model: string | null; label: string | null;
  capability: number | null; capabilityBasis: CapabilityBasis | null;
  retention: number | null; retentionBasis: RetentionBasis;
  score: number | null; codingDrop: number | null;
}
export interface Pick { variant: string; engine: string; score: number; alsoWith: string[]; reasons: string[]; quality: PickQuality }
export interface VariantSummary { variant: string; bpw: number | null; bytes: number; best: { engine: string; status: EngineResult["status"]; speed: SpeedClass | null } | null; runnableEngines: number; retention: number | null; retentionBasis: RetentionBasis }
export interface Recommendation { goal: Goal; top: Pick[]; variants: VariantSummary[]; suggestedVariant: string | null }
export interface VariantResults { variant: string; results: EngineResult[] }

const SPEED_RANK: Record<SpeedClass, number> = { fast: 0, medium: 1, slow: 2, very_slow: 3 };
const RANKED = new Set(["runnable", "runnable_with_offload", "runnable_slow", "needs_conversion"]);

/** Text the quality table matches against: repository or path, variant label and file names. */
function qualityText(p: ModelProfile, source: LaunchSource | null): string {
  return [source ? (source.kind === "hf" ? source.repo : source.path) : "", p.label, ...p.files.map((f) => f.path)].join(" ");
}

export function profileQuality(p: ModelProfile, source: LaunchSource | null = null): QualityEstimate {
  return estimateQuality({ text: qualityText(p, source), bpw: p.quant.bpw, paramsTotal: p.params.total, moe: !!p.experts, nativeLowBit: nativeLowBit(p) });
}

/** Quality lost to quantisation, in speed-class units: 3 % of the full-precision average is one unit. */
export function qualityLoss(q: QualityEstimate): number {
  if (q.retention.value === null) return 0.5;
  return Math.min(4, Math.round(((1 - q.retention.value) / 0.03) * 100) / 100);
}

function pickQuality(q: QualityEstimate): PickQuality {
  return {
    model: q.model, label: q.capability?.label ?? null, capability: q.capability?.value ?? null, capabilityBasis: q.capability?.basis ?? null,
    retention: q.retention.value, retentionBasis: q.retention.basis, score: q.score, codingDrop: codingDrop(q.retention),
  };
}

function score(goal: Goal, q: QualityEstimate, r: EngineResult, reasons: string[]): number {
  const plan = r.plan!, e = engineById(r.engine)!;
  const speed = SPEED_RANK[plan.speed], quality = qualityLoss(q);
  if (q.retention.basis === "measured") reasons.push("quality_measured");
  let s = goal === "quality" ? 2 * quality + speed : goal === "speed" ? quality + 2 * speed : quality + speed;
  if (goal === "long_context") s -= 0.5 * Math.log2(Math.max(1, (r.maxCtx ?? plan.ctx) / 4096));
  if (goal === "serving") s += plan.placement.mode === "prealloc" ? -Math.log2(Math.max(1, plan.placement.concurrency ?? 1)) * 0.5 : 1.5;
  if (r.status === "needs_conversion") { s += 1; reasons.push("needs_conversion"); }
  if (e.status === "preview" || e.status === "experimental") { s += 0.5; reasons.push("engine_preview"); }
  s += e.confidence === "low" ? 0.5 : e.confidence === "medium" ? 0.2 : 0;
  if (r.verified) { s -= 0.5; reasons.push("verified"); }
  if (plan.tight) { s += 0.5; reasons.push("ram_tight"); }
  if (r.warnings.some((w) => w.code.endsWith("_cpu_fallback") || w.code === "accel_experimental")) s += 0.5;
  return Math.round(s * 100) / 100;
}

/** Engines that run the same runtime give the same plan; the pick names them instead of repeating it. */
const runtimeOf = (id: string): string => engineById(id)?.wraps ?? id;

export function recommend(goal: Goal, profiles: ModelProfile[], all: VariantResults[], source: LaunchSource | null = null): Recommendation {
  const byKey = new Map(profiles.map((p) => [p.label, p]));
  const qualities = new Map(profiles.map((p) => [p.label, profileQuality(p, source)]));
  const scored: Pick[] = [];
  for (const { variant, results } of all) {
    const q = qualities.get(variant);
    if (!q) continue;
    for (const r of results) {
      if (!RANKED.has(r.status) || !r.plan || engineById(r.engine)?.status === "maintenance") continue;
      const reasons: string[] = [];
      scored.push({ variant, engine: r.engine, score: score(goal, q, r, reasons), alsoWith: [], reasons, quality: pickQuality(q) });
    }
  }
  scored.sort((a, b) => a.score - b.score || (byKey.get(b.variant)?.quant.bpw ?? 0) - (byKey.get(a.variant)?.quant.bpw ?? 0));
  const top: Pick[] = [];
  for (const s of scored) {
    const same = top.find((t) => t.variant === s.variant && runtimeOf(t.engine) === runtimeOf(s.engine) && t.score === s.score);
    if (same) { same.alsoWith.push(s.engine); continue; }
    if (top.length < 3 && !top.some((t) => runtimeOf(t.engine) === runtimeOf(s.engine))) top.push(s);
  }
  for (const t of top) for (const s of scored) if (s.variant === t.variant && s.engine !== t.engine && runtimeOf(s.engine) === runtimeOf(t.engine) && !t.alsoWith.includes(s.engine)) t.alsoWith.push(s.engine);
  const variants: VariantSummary[] = all.map(({ variant, results }) => {
    const p = byKey.get(variant);
    const ok = results.filter((r) => RANKED.has(r.status) && r.plan);
    const best = scored.find((s) => s.variant === variant);
    const r = best ? results.find((x) => x.engine === best.engine) ?? null : null;
    const q = qualities.get(variant);
    return { variant, bpw: p?.quant.bpw ?? null, bytes: p?.weights.total ?? 0, best: r ? { engine: r.engine, status: r.status, speed: r.plan?.speed ?? null } : null, runnableEngines: ok.length, retention: q?.retention.value ?? null, retentionBasis: q?.retention.basis ?? "unknown" };
  });
  return { goal, top, variants, suggestedVariant: top[0]?.variant ?? null };
}

export interface EvaluateModelOptions extends EstimateOptions { goal?: Goal; engines?: string[] | null }

export function evaluateModel(profiles: ModelProfile[], hw: Hardware, o: EvaluateModelOptions, source: LaunchSource | null): { results: VariantResults[]; recommendation: Recommendation } {
  const results = profiles.map((p) => ({ variant: p.label, results: evaluateAll(p, hw, o, o.engines ?? null, source) }));
  return { results, recommendation: recommend(o.goal ?? "quality", profiles, results, source) };
}
