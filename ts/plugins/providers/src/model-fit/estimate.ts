/**
 * One engine × one model variant × one machine → verdict, causes, plan and launch hint.
 */
import { ENGINES, isVerified } from "./catalog.ts";
import { checkCompat, type Compat } from "./compat.ts";
import { launchHint, type LaunchSource } from "./launch-hints.ts";
import { solveCpuExperts, solveCpuOnly, solveLayerOffload, solveUnified, type SolveInput, type SolveOptions } from "./solve-offload.ts";
import { solvePeer, solvePrealloc, solveSystemMemory, solveTiered, type Solved } from "./solve-special.ts";
import type { EngineProfile, EngineResult, FitStatus, Hardware, ModelProfile, Plan } from "./types.ts";

export interface EstimateOptions {
  ctx?: number | null;
  parallel?: number;
  kvType?: string | null;
  flash?: boolean;
}

function solve(engine: EngineProfile, c: Compat, s: SolveInput): Solved {
  if (c.accel === "unified" && engine.solver !== "npu-compiled" && engine.solver !== "cpu-only") return solveUnified(s);
  if (c.accel === "cpu") return engine.solver === "npu-compiled" ? solveSystemMemory(s) : solveCpuOnly(s);
  switch (engine.solver) {
    case "layer-offload": return solveLayerOffload(s);
    case "expert-cache-tiered": return solveTiered(s);
    case "peer-expert": return solvePeer(s);
    case "cpu-experts": return solveCpuExperts(s);
    case "preallocated-pool": case "unified-memory": return solvePrealloc(s);
    case "npu-compiled": return solveSystemMemory(s);
    case "cpu-only": return solveCpuOnly(s);
  }
}

function statusOf(engine: EngineProfile, c: Compat, plan: Plan): FitStatus {
  if (c.status === "needs_conversion") return "needs_conversion";
  const mode = plan.placement.mode;
  if (plan.speed === "very_slow" || mode === "ssd_paging") return "runnable_slow";
  if (mode === "cpu_only" && engine.solver !== "cpu-only") return "runnable_slow";
  if (mode === "layer_offload" || mode === "expert_offload") return "runnable_with_offload";
  if ((mode === "expert_cache" && (plan.placement.cachedExperts ?? 0) < (plan.placement.totalExperts ?? 0))
    || (mode === "peer_expert" && (plan.placement.cachedExperts ?? 0) + (plan.placement.peerExperts ?? 0) < (plan.placement.totalExperts ?? 0))) return "runnable_with_offload";
  return "runnable";
}

export function evaluateEngine(engine: EngineProfile, p: ModelProfile, hw: Hardware, o: EstimateOptions = {}, source: LaunchSource | null = null): EngineResult {
  const c = checkCompat(engine, p, hw);
  const base = { engine: engine.id, causes: c.causes, warnings: c.warnings, verified: isVerified(engine.id, p.files.map((f) => f.sha256)) };
  if (c.status === "unsupported") return { ...base, status: "unsupported", plan: null, maxCtx: null, launch: null };
  if (p.nLayer <= 0) return { ...base, status: "not_estimated", plan: null, maxCtx: null, launch: launchHint(engine, p, null, source) };
  const kvType = o.kvType && engine.kvTypes.some((k) => k.id === o.kvType) ? o.kvType : engine.defaultKv;
  const opts: SolveOptions = { ctx: o.ctx ?? null, kvType, parallel: Math.max(1, o.parallel ?? 1), flash: o.flash ?? true };
  const { plan, maxCtx } = solve(engine, c, { p, hw, engine, gpus: c.gpus, opts });
  if (c.status === "needs_conversion") plan.notes.push({ code: "estimated_from_source" });
  const mmproj = p.extras.find((x) => x.kind === "mmproj");
  if (mmproj) plan.notes.push({ code: "mmproj_included", params: { bytes: mmproj.weights + mmproj.computeFixed } });
  if (!plan.fits) {
    const vramShort = plan.usableVram > 0 && plan.vramTotal > plan.usableVram;
    return { ...base, status: "unsupported", causes: [...c.causes, { code: vramShort ? "vram_short" : "ram_short", params: vramShort ? { need: Math.round(plan.vramTotal), have: Math.round(plan.usableVram) } : { need: Math.round(plan.ramTotal), have: Math.round(plan.usableRam) }, cause: "hardware" }], plan, maxCtx, launch: null };
  }
  return { ...base, status: statusOf(engine, c, plan), plan, maxCtx, launch: launchHint(engine, p, plan, source, opts.parallel, hw.os === "windows") };
}

export function evaluateAll(p: ModelProfile, hw: Hardware, o: EstimateOptions = {}, engines: string[] | null = null, source: LaunchSource | null = null): EngineResult[] {
  return ENGINES.filter((e) => !engines?.length || engines.includes(e.id)).map((e) => evaluateEngine(e, p, hw, o, source));
}
