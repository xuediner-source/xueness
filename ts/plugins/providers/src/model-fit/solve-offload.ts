/**
 * llama.cpp-style placement (layer offload, expert offload, CPU only) and the unified-memory pool.
 * The plan ladder and the context climb follow Plinth's `Estimator::plans_at` / `recommend`
 * (plinth-hub/src/estimate.rs, Apache-2.0): full GPU → experts of the first m layers in RAM
 * (`--n-cpu-moe m`) → the last g layers on the GPU (`-ngl g`) → CPU only; the context then climbs
 * the ladder up to the trained length while the placement does not get worse.
 */
import { sharedGpuPool, usableRam, usableVram } from "./hardware.ts";
import { activeShare, computeBytes, emptyParts, extrasCost, floorContext, hostComputeBytes, kvBytes, ladderDown, layerKv, modelKv, sum, sumParts } from "./memory.ts";
import { GIB, MIB, type Basis, type EngineProfile, type GpuInfo, type Hardware, type ModelProfile, type Note, type Parts, type Placement, type Plan, type SpeedClass } from "./types.ts";

export interface SolveOptions { ctx: number | null; kvType: string; parallel: number; flash: boolean }

export interface SolveInput { p: ModelProfile; hw: Hardware; engine: EngineProfile; gpus: GpuInfo[]; opts: SolveOptions }

export function kvElemBytes(engine: EngineProfile, kvType: string): number {
  return (engine.kvTypes.find((k) => k.id === kvType) ?? engine.kvTypes.find((k) => k.id === engine.defaultKv) ?? engine.kvTypes[0])?.bytes ?? 2;
}

export function weightBasis(p: ModelProfile): Basis { return p.weights.basis === "all-tensors" ? "exact" : "estimate"; }

function ramFits(hw: Hardware, ram: number): { ok: boolean; tight: boolean; notes: Note[] } {
  if (!hw.ramBytes) return { ok: true, tight: false, notes: [{ code: "ram_unknown" }] };
  if (ram <= usableRam(hw)) return { ok: true, tight: false, notes: [] };
  const tight = ram <= hw.ramBytes * 0.95;
  return { ok: tight, tight, notes: tight ? [{ code: "ram_tight" }] : [] };
}

export function speedFromRamBytes(perToken: number, allGpu: boolean): SpeedClass {
  if (allGpu) return "fast";
  if (perToken < 1.5 * GIB) return "medium";
  if (perToken < 8 * GIB) return "slow";
  return "very_slow";
}

export function makePlan(args: { ctx: number; kvType: string; placement: Placement; vram: Parts; ram: Parts; diskBytes: number; usableVram: number; usableRam: number; vramOk: boolean; hw: Hardware; speed: SpeedClass; p: ModelProfile; engine: EngineProfile; notes?: Note[] }): Plan {
  const ramTotal = sumParts(args.ram), vramTotal = sumParts(args.vram);
  const r = ramFits(args.hw, ramTotal);
  return {
    ctx: args.ctx, kvType: args.kvType, placement: args.placement, vram: args.vram, ram: args.ram, vramTotal, ramTotal, diskBytes: args.diskBytes,
    usableVram: args.usableVram, usableRam: args.hw.ramBytes ? usableRam(args.hw) : 0, fits: args.vramOk && r.ok, tight: r.tight, speed: args.speed,
    basis: { weights: weightBasis(args.p), kv: "estimate", overhead: "estimate" },
    notes: [...r.notes, ...(args.notes ?? []), { code: args.engine.overhead.measured ? "overhead_calibrated" : "overhead_default" }],
  };
}

class LayerOffload {
  readonly n: number; readonly b: number; readonly uv: number; readonly nGpu: number; readonly s: SolveInput;
  constructor(s: SolveInput) {
    this.s = s;
    this.n = s.p.nLayer; this.b = kvElemBytes(s.engine, s.opts.kvType);
    this.uv = sum(s.gpus.map(usableVram)); this.nGpu = s.gpus.length;
  }
  costs(ctx: number, gpuLayer: (il: number) => boolean, expertsOnGpu: (il: number) => boolean, anyGpu: boolean): { vram: Parts; ram: Parts; ramRead: number } {
    const { p, engine } = this.s, o = engine.overhead, w = p.weights, kctx = ctx * this.s.opts.parallel;
    const vram = emptyParts(), ram = { ...emptyParts(), weights: w.ramOnly };
    const statePer = this.n ? p.stateBytes / this.n : 0, share = activeShare(p);
    let ramRead = 0;
    for (let il = 0; il < this.n; il += 1) {
      const kv = (p.kv[il] ? layerKv(p.kv[il]!, kctx, this.b, o.ubatch) : 0) + statePer, d = w.dense[il] ?? 0, e = w.experts[il] ?? 0;
      if (gpuLayer(il)) { vram.weights += d; vram.kv += kv; if (expertsOnGpu(il)) vram.weights += e; else { ram.weights += e; ramRead += e * share; } }
      else { ram.weights += d + e; ram.kv += kv; ramRead += d + e * share; }
    }
    const x = extrasCost(p, kctx, this.b, o.ubatch);
    if (anyGpu) {
      vram.weights += w.nonLayerGpu + x.weights; vram.kv += x.kv; vram.compute = computeBytes(p, o, kctx, this.s.opts.flash) + x.compute;
      vram.fixed = o.gpuContextMiB * MIB * this.nGpu; ram.compute = hostComputeBytes(p, o, kctx);
    } else { ram.weights += w.nonLayerGpu + x.weights; ram.kv += x.kv; ram.compute = computeBytes(p, o, kctx, this.s.opts.flash) + x.compute; ramRead += w.nonLayerGpu; }
    ram.fixed = o.hostFixedMiB * MIB;
    return { vram, ram, ramRead };
  }
  plan(ctx: number, placement: Placement, c: { vram: Parts; ram: Parts; ramRead: number }): Plan {
    const allGpu = placement.mode === "full_gpu";
    return makePlan({ ctx, kvType: this.s.opts.kvType, placement, vram: c.vram, ram: c.ram, diskBytes: this.s.p.weights.total + sum(this.s.p.extras.filter((x) => x.kind === "mmproj").map((x) => x.weights)),
      usableVram: this.uv, usableRam: 0, vramOk: sumParts(c.vram) <= this.uv, hw: this.s.hw, speed: placement.mode === "cpu_only" ? speedFromRamBytes(c.ramRead, false) : speedFromRamBytes(c.ramRead, allGpu), p: this.s.p, engine: this.s.engine });
  }
  plansAt(ctx: number): Plan[] {
    const n = this.n, out: Plan[] = [];
    if (this.uv > 0 && n > 0) {
      out.push(this.plan(ctx, { mode: "full_gpu", gpus: this.nGpu, totalLayers: n }, this.costs(ctx, () => true, () => true, true)));
      // GPU memory falls as m grows and rises with g, so both counts are found by bisection.
      if (this.s.p.experts && sum(this.s.p.weights.experts) > 0) {
        const cost = (m: number) => this.costs(ctx, () => true, (il) => il >= m, true);
        const m = bisect(1, n, (k) => sumParts(cost(k).vram) <= this.uv, "first");
        if (m !== null) out.push(this.plan(ctx, { mode: "expert_offload", cpuMoeLayers: m, totalLayers: n, gpus: this.nGpu }, cost(m)));
      }
      const cost = (g: number) => this.costs(ctx, (il) => il >= n - g, () => true, true);
      const g = bisect(1, n - 1, (k) => sumParts(cost(k).vram) <= this.uv, "last");
      if (g !== null) out.push(this.plan(ctx, { mode: "layer_offload", gpuLayers: g, totalLayers: n, gpus: this.nGpu }, cost(g)));
    }
    out.push(this.plan(ctx, { mode: "cpu_only", totalLayers: n }, this.costs(ctx, () => false, () => false, false)));
    return out;
  }
  bestAt(ctx: number): Plan { const plans = this.plansAt(ctx); return plans.find((x) => x.fits) ?? plans[plans.length - 1]!; }
}

/** First (or last) k in [lo, hi] where a monotone predicate holds; null when it never does. */
export function bisect(lo: number, hi: number, ok: (k: number) => boolean, want: "first" | "last"): number | null {
  if (hi < lo) return null;
  let found: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ok(mid)) { found = mid; if (want === "first") hi = mid - 1; else lo = mid + 1; }
    else if (want === "first") lo = mid + 1; else hi = mid - 1;
  }
  return found;
}

function sameClass(base: Placement, next: Placement): boolean {
  if (base.mode !== next.mode) return false;
  if (base.mode === "layer_offload") return (next.gpuLayers ?? 0) + Math.max(1, Math.floor((base.gpuLayers ?? 0) / 10)) >= (base.gpuLayers ?? 0);
  if (base.mode === "expert_offload") return (next.cpuMoeLayers ?? 0) <= (base.cpuMoeLayers ?? 0) + Math.max(1, Math.floor((base.totalLayers ?? 0) / 10));
  return true;
}

/** Best plan: at the requested context, or Plinth's climb from a basic context. Returns the longest same-class context too. */
export function solveLayerOffload(s: SolveInput): { plan: Plan; maxCtx: number | null } {
  const e = new LayerOffload(s);
  const floor = floorContext(s.p);
  let base = e.bestAt(floor);
  if (!base.fits && floor > 2048) { const b2 = e.bestAt(2048); if (b2.fits) base = b2; }
  let longest = base.fits ? base : null;
  if (base.fits) for (const c of ladderDown(s.p, base.ctx)) { const x = e.bestAt(c); if (x.fits && sameClass(base.placement, x.placement)) { longest = x; break; } }
  if (s.opts.ctx) return { plan: e.bestAt(s.opts.ctx), maxCtx: longest?.ctx ?? null };
  return { plan: longest ?? base, maxCtx: longest?.ctx ?? null };
}

/** KTransformers-style: attention, shared weights and KV on the GPU, every routed expert in RAM. */
export function solveCpuExperts(s: SolveInput): { plan: Plan; maxCtx: number | null } {
  const e = new LayerOffload(s);
  const at = (ctx: number) => e.plan(ctx, { mode: "expert_offload", cpuMoeLayers: e.n, totalLayers: e.n, gpus: e.nGpu }, e.costs(ctx, () => true, () => false, true));
  const target = s.opts.ctx ?? ladderDown(s.p).find((c) => at(c).fits) ?? floorContext(s.p);
  const longest = ladderDown(s.p).find((c) => at(c).fits) ?? null;
  return { plan: at(target), maxCtx: longest };
}

/** CPU only (bitnet.cpp and friends, or any engine on a machine without a usable card). */
export function solveCpuOnly(s: SolveInput): { plan: Plan; maxCtx: number | null } {
  const e = new LayerOffload({ ...s, gpus: [] });
  const at = (ctx: number) => e.plan(ctx, { mode: "cpu_only", totalLayers: e.n }, e.costs(ctx, () => false, () => false, false));
  const longest = ladderDown(s.p).find((c) => at(c).fits) ?? null;
  return { plan: at(s.opts.ctx ?? longest ?? floorContext(s.p)), maxCtx: longest };
}

/** One pool for CPU and GPU (Apple silicon, integrated GPUs, Snapdragon): everything must fit the GPU share. */
export function solveUnified(s: SolveInput): { plan: Plan; maxCtx: number | null } {
  const { p, hw, engine } = s, o = engine.overhead, b = kvElemBytes(engine, s.opts.kvType);
  const pool = sharedGpuPool(hw) || (hw.ramBytes ? hw.ramBytes / 2 : 0);
  const cap = hw.ramBytes ? Math.min(pool, usableRam(hw)) : pool;
  const at = (ctx: number): Plan => {
    const kctx = ctx * s.opts.parallel, x = extrasCost(p, kctx, b, o.ubatch);
    const vram: Parts = { weights: p.weights.total + x.weights, kv: modelKv(p, kctx, b, o.ubatch) + x.kv, compute: computeBytes(p, o, kctx, s.opts.flash) + x.compute, fixed: o.gpuContextMiB * MIB };
    const inPool = sumParts(vram) <= cap;
    const active = (sum(p.weights.dense) + sum(p.weights.experts) * activeShare(p) + p.weights.nonLayerGpu);
    const plan = makePlan({ ctx, kvType: s.opts.kvType, placement: { mode: "unified" }, vram, ram: { ...emptyParts(), fixed: o.hostFixedMiB * MIB }, diskBytes: p.weights.total, usableVram: cap, usableRam: 0, vramOk: inPool, hw, speed: active < 4 * GIB ? "fast" : active < 16 * GIB ? "medium" : "slow", p, engine });
    if (!inPool && hw.ramBytes && sumParts(vram) <= usableRam(hw)) return { ...plan, fits: true, speed: "very_slow", placement: { mode: "ssd_paging" }, notes: [...plan.notes, { code: hw.unifiedMemory ? "raise_wired_limit" : "shared_memory_limit" }] };
    return plan;
  };
  const longest = ladderDown(p).find((c) => { const x = at(c); return x.fits && x.placement.mode === "unified"; }) ?? null;
  return { plan: at(s.opts.ctx ?? longest ?? floorContext(p)), maxCtx: longest };
}

export const kvAt = (p: ModelProfile, ctx: number, b: number, ub: number): number => kvBytes(p.kv, ctx, b, ub);
