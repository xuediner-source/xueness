/**
 * One catalog file on one machine (`providers.local_deploy`): the plan with the longest useful
 * context, what a token costs, which engines start it, and the same model at another quantisation
 * or context when the reader changes one.
 */
import { engineById } from "./catalog.ts";
import { evaluateEngine } from "./estimate.ts";
import { activeShare, CONTEXT_LADDER, sum } from "./memory.ts";
import { codingDrop, contextFactor, rankCandidates, type CandidatePlacement, type CapabilityBasis, type QualityEstimate, type RetentionBasis } from "./quality.ts";
import { profileQuality } from "./recommend.ts";
import { profilesOf, type CatalogEntry, type StarterCatalog } from "./starter-catalog.ts";
import type { EngineResult, FitStatus, Hardware, LaunchHint, ModelProfile, Note, Plan, SpeedClass } from "./types.ts";

/** Xueness keeps at least 16K for a local model and saves no window above 256K. */
export const MIN_CONTEXT = 16_384, MAX_CONTEXT = 262_144;
/** Engines that start these files directly, in the order tried; a file only one of them reads falls to that one. */
const RUNNERS = ["llama_cpp", "prism_llama_cpp"];
/** Engines offered beside the pick when they run the same file on this machine without a conversion. */
const ALTERNATIVES = ["llama_cpp", "prism_llama_cpp", "ollama", "lm_studio", "koboldcpp", "jan", "polystrata", "strata"];
const OK = new Set<FitStatus>(["runnable", "runnable_with_offload", "runnable_slow"]);
const SPEEDS: SpeedClass[] = ["fast", "medium", "slow", "very_slow"];
/** ESTIMATE: a byte read from system RAM costs about eight read from video memory. */
const RAM_COST = 8;

export type StarterRole = "recommended" | "faster" | "stronger" | "more" | "custom";

export interface StarterEngine { engine: string; name: string; status: FitStatus; endpoint: string | null; modelName: string; launch: LaunchHint | null; warnings: Note[] }

export interface StarterPick {
  id: string;
  role: StarterRole;
  repo: string;
  license: string | null;
  model: string;
  title: string;
  variant: string;
  quant: string;
  downloadBytes: number;
  params: ModelProfile["params"];
  moe: boolean;
  vision: boolean;
  status: FitStatus;
  plan: Plan;
  /** Weight bytes read per generated token: what the speed classes are made from. */
  bytesPerToken: number;
  /** The same with a byte in system RAM counted eight times: a relative speed for the chart, not a rate. */
  cost: number;
  quality: { capability: number; capabilityBasis: CapabilityBasis; retention: number; retentionBasis: RetentionBasis; score: number; codingDrop: number | null };
  engines: StarterEngine[];
  notes: Note[];
}

export interface Candidate {
  id: string; entry: CatalogEntry; profile: ModelProfile; result: EngineResult; plan: Plan; ctx: number;
  bytesPerToken: number; cost: number;
  quality: QualityEstimate; placement: CandidatePlacement; spillShare: number; verified: boolean; downloadBytes: number;
}
export type Ranked = Candidate & { rankScore: number };

const PLACEMENT: Record<SpeedClass, CandidatePlacement> = { fast: "resident", medium: "hybrid", slow: "offload", very_slow: "drive" };

export const speedAt = (c: Candidate): number => SPEEDS.indexOf(c.plan.speed);
/** Quality with the context discount but without the speed one. */
export const strength = (c: Candidate): number => c.quality.score! * contextFactor(c.ctx);

/** Weight bytes in system RAM that a token reads (the lookup tables are not read in full). */
function ramWeights(p: ModelProfile, plan: Plan): number { return Math.max(0, plan.ram.weights - p.weights.ramOnly); }

function tokenBytes(p: ModelProfile, plan: Plan): { total: number; cost: number } {
  const dense = sum(p.weights.dense) + p.weights.nonLayerGpu, experts = sum(p.weights.experts), share = activeShare(p);
  const total = dense + experts * share;
  const spilled = ramWeights(p, plan), layers = dense + experts;
  const mode = plan.placement.mode;
  // Experts leave the card first, so what sits in RAM is experts; whole layers move with both kinds.
  const ram = mode === "expert_offload" ? Math.min(spilled, experts) * share : layers > 0 ? total * Math.min(1, spilled / layers) : 0;
  return { total, cost: total + ram * (RAM_COST - 1) };
}

/** The plan at the longest context (16K to 256K) that keeps the placement and leaves the usual RAM margin. */
function longestPlan(p: ModelProfile, hw: Hardware, engineId: string, repo: string): EngineResult | null {
  const engine = engineById(engineId);
  if (!engine || (p.ctxTrain ?? MIN_CONTEXT) < MIN_CONTEXT) return null;
  const source = { kind: "hf", repo } as const;
  const at = (ctx: number) => evaluateEngine(engine, p, hw, { ctx }, source);
  const free = evaluateEngine(engine, p, hw, {}, source);
  if (free.status === "unsupported" && free.causes.some((c) => c.cause !== "hardware")) return null;
  let best: EngineResult | null = OK.has(free.status) && free.plan && free.plan.ctx >= MIN_CONTEXT ? free.plan.ctx > MAX_CONTEXT ? at(MAX_CONTEXT) : free : null;
  // The climb stops where the placement would get worse; 16K may still run one step slower.
  if (!best) { const low = at(MIN_CONTEXT); best = OK.has(low.status) && low.plan ? low : null; }
  if (best?.plan?.tight) {
    const calm = CONTEXT_LADDER.filter((c) => c >= MIN_CONTEXT && c < best!.plan!.ctx).sort((a, b) => b - a).map(at).find((r) => OK.has(r.status) && r.plan && !r.plan.tight);
    if (calm) best = calm;
  }
  return best;
}

function candidate(entry: CatalogEntry, profile: ModelProfile, result: EngineResult, quality: QualityEstimate): Candidate {
  const plan = result.plan!, spilled = ramWeights(profile, plan), all = profile.weights.total - profile.weights.ramOnly, t = tokenBytes(profile, plan);
  return {
    id: `${entry.repo}#${profile.label}`, entry, profile, result, plan, ctx: plan.ctx, bytesPerToken: t.total, cost: t.cost,
    quality, placement: PLACEMENT[plan.speed], spillShare: all > 0 ? Math.min(1, spilled / all) : 0, verified: result.verified, downloadBytes: plan.diskBytes,
  };
}

export function candidatesOf(entry: CatalogEntry, hw: Hardware): Candidate[] {
  const out: Candidate[] = [];
  for (const profile of profilesOf(entry)) {
    const quality = profileQuality(profile, { kind: "hf", repo: entry.repo });
    if (quality.score === null) continue;
    for (const id of RUNNERS) {
      const result = longestPlan(profile, hw, id, entry.repo);
      if (result) { out.push(candidate(entry, profile, result, quality)); break; }
    }
  }
  return out;
}

function enginesFor(c: Candidate, hw: Hardware): StarterEngine[] {
  const out: StarterEngine[] = [];
  for (const id of ALTERNATIVES) {
    const engine = engineById(id);
    if (!engine) continue;
    const r = evaluateEngine(engine, c.profile, hw, { ctx: c.plan.ctx }, { kind: "hf", repo: c.entry.repo });
    if (!OK.has(r.status) || !r.plan) continue;
    const tag = c.profile.quant.label ? `${c.entry.repo}:${c.profile.quant.label}` : c.entry.repo;
    out.push({
      engine: id, name: engine.name, status: r.status, endpoint: engine.port ? `http://127.0.0.1:${engine.port}/v1` : null,
      modelName: id === "ollama" ? `hf.co/${tag}` : id === "lm_studio" ? c.entry.repo : tag, launch: r.launch, warnings: r.warnings,
    });
  }
  // The engine the plan was made with leads; the rest keep the list's order.
  return out.sort((a, b) => Number(b.engine === c.result.engine) - Number(a.engine === c.result.engine));
}

function notesFor(c: Candidate, hw: Hardware): Note[] {
  const notes: Note[] = [];   // what an engine warns about is shown with that engine
  if (c.plan.tight) notes.push({ code: "ram_tight" });
  if (hw.kind === "local") {
    const free = hw.disk.freeBytes;
    if (free !== null && free < c.downloadBytes * 1.05) notes.push({ code: "disk_short", params: { need: Math.round(c.downloadBytes), free } });
    const cards = c.plan.vramTotal > 0 ? hw.gpus.filter((g) => !g.integrated && g.freeVramBytes !== null) : [];
    const freeVram = sum(cards.map((g) => g.freeVramBytes ?? 0));
    if (cards.length && freeVram < c.plan.vramTotal) notes.push({ code: "vram_busy", params: { need: Math.round(c.plan.vramTotal), free: freeVram } });
    if (hw.freeRamBytes !== null && hw.freeRamBytes < c.plan.ramTotal) notes.push({ code: "ram_busy", params: { need: Math.round(c.plan.ramTotal), free: hw.freeRamBytes } });
  }
  const mmproj = c.profile.extras.find((x) => x.kind === "mmproj");
  if (mmproj) notes.push({ code: "mmproj_included", params: { bytes: mmproj.weights + mmproj.computeFixed } });
  return notes;
}

export function toPick(c: Candidate, role: StarterRole, hw: Hardware): StarterPick {
  const cap = c.quality.capability!, ret = c.quality.retention;
  return {
    id: c.id, role, repo: c.entry.repo, license: c.entry.license, model: c.quality.model!, title: cap.label, variant: c.profile.label, quant: c.profile.quant.label ?? "GGUF",
    downloadBytes: c.downloadBytes, params: c.profile.params, moe: !!c.profile.experts, vision: c.profile.multimodal, status: c.result.status, plan: c.plan, bytesPerToken: Math.round(c.bytesPerToken), cost: Math.round(c.cost),
    quality: { capability: cap.value, capabilityBasis: cap.basis, retention: ret.value!, retentionBasis: ret.basis, score: c.quality.score!, codingDrop: codingDrop(ret) },
    engines: enginesFor(c, hw), notes: notesFor(c, hw),
  };
}

export interface VariantRow { variant: string; quant: string; bytes: number; retention: number; retentionBasis: RetentionBasis; fits: boolean; speed: SpeedClass | null; ctx: number | null; best: boolean }
export interface ContextRow { ctx: number; fits: boolean; tight: boolean; speed: SpeedClass | null; vramBytes: number; ramBytes: number }
/** `plan` is there without `pick` when the file does not fit: what it would have needed. */
export interface StarterDetail { pick: StarterPick | null; plan: Plan | null; variants: VariantRow[]; contexts: ContextRow[]; causes: Note[] }

/**
 * One model with every file of its repository and every context step, so the reader can trade one for the
 * other. Without `ctx` the file gets its longest useful context. Null when the catalog has no such file.
 */
export function starterDetail(catalog: StarterCatalog, hw: Hardware, ask: { repo: string; variant: string; ctx?: number | null }): StarterDetail | null {
  const entry = catalog.entries.find((e) => e.repo === ask.repo);
  const profiles = entry ? profilesOf(entry) : [];
  const profile = profiles.find((p) => p.label === ask.variant);
  if (!entry || !profile) return null;
  const all = new Map(candidatesOf(entry, hw).map((c) => [c.profile.label, c]));
  const usable = [...all.values()].filter((c) => c.plan.speed !== "very_slow"), calm = usable.filter((c) => !c.plan.tight);
  const best = rankCandidates(calm.length ? calm : usable)[0]?.id;
  const variants = profiles.flatMap((p): VariantRow[] => {
    const q = profileQuality(p, { kind: "hf", repo: entry.repo }), c = all.get(p.label);
    return q.retention.value === null ? [] : [{ variant: p.label, quant: p.quant.label ?? "GGUF", bytes: p.weights.total, retention: q.retention.value, retentionBasis: q.retention.basis, fits: !!c, speed: c?.plan.speed ?? null, ctx: c?.ctx ?? null, best: c !== undefined && c.id === best }];
  });
  const chosen = all.get(profile.label);
  const engine = engineById(chosen?.result.engine ?? RUNNERS[0]!)!;
  const at = (ctx: number) => evaluateEngine(engine, profile, hw, { ctx }, { kind: "hf", repo: entry.repo });
  const steps = CONTEXT_LADDER.filter((c) => c >= MIN_CONTEXT && c <= Math.min(MAX_CONTEXT, profile.ctxTrain ?? MAX_CONTEXT));
  const contexts = steps.map((ctx): ContextRow => { const r = at(ctx), ok = OK.has(r.status); return { ctx, fits: ok, tight: !!r.plan?.tight, speed: ok ? r.plan?.speed ?? null : null, vramBytes: r.plan?.vramTotal ?? 0, ramBytes: r.plan?.ramTotal ?? 0 }; });
  const quality = profileQuality(profile, { kind: "hf", repo: entry.repo });
  const result = ask.ctx ? at(ask.ctx) : chosen?.result ?? at(MIN_CONTEXT);
  const ok = OK.has(result.status) && result.plan && quality.score !== null;
  return { pick: ok ? toPick(candidate(entry, profile, result, quality), "custom", hw) : null, plan: result.plan, variants, contexts, causes: ok ? [] : result.causes };
}
