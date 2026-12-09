/**
 * Placement rules of the engines that do not offload layer by layer:
 * S2 expert cache (Strata, PolyStrata), S3 peer-expert card (Basalt), S5 preallocated pool
 * (vLLM and the other serving engines), and a coarse NPU / system-memory estimate.
 */
import { usableRam, usableVram } from "./hardware.ts";
import { activationBytes, activeShare, computeBytes, emptyParts, extrasCost, floorContext, hostComputeBytes, ladderDown, modelKv, sum, sumParts } from "./memory.ts";
import { kvElemBytes, makePlan, speedFromRamBytes, type SolveInput } from "./solve-offload.ts";
import { GIB, MIB, type Note, type Parts, type Plan, type SpeedClass } from "./types.ts";

export interface Solved { plan: Plan; maxCtx: number | null }

const SPEED_ORDER: SpeedClass[] = ["fast", "medium", "slow", "very_slow"];
const slower = (a: SpeedClass, b: SpeedClass): SpeedClass => SPEED_ORDER[Math.max(SPEED_ORDER.indexOf(a), SPEED_ORDER.indexOf(b))]!;

/** Routed experts as a count and a size each (all expert layers alike). */
function expertGrid(s: SolveInput): { total: number; per: number; bytes: number } {
  const layers = s.p.weights.experts.filter((b) => b > 0).length, bytes = sum(s.p.weights.experts);
  const total = layers * (s.p.experts?.count ?? 0);
  return { total, per: total > 0 ? bytes / total : 0, bytes };
}

function climb(s: SolveInput, at: (ctx: number) => Plan, same: (base: Plan, x: Plan) => boolean): Solved {
  const base = at(floorContext(s.p));
  let longest: Plan | null = base.fits ? base : null;
  if (base.fits) for (const c of ladderDown(s.p, base.ctx)) { const x = at(c); if (x.fits && same(base, x)) { longest = x; break; } }
  return { plan: s.opts.ctx ? at(s.opts.ctx) : longest ?? base, maxCtx: longest?.ctx ?? null };
}

/** S2: dense part, KV (up to the engine's GPU-KV limit) and a hot-expert cache on one card; all experts in RAM. */
export function solveTiered(s: SolveInput): Solved {
  const { p, hw, engine } = s, o = engine.overhead, t = engine.tiered!, b = kvElemBytes(engine, s.opts.kvType);
  const gpu = s.gpus[0]!, uv = usableVram(gpu), grid = expertGrid(s);
  const at = (ctx: number): Plan => {
    const kctx = ctx * s.opts.parallel, x = extrasCost(p, kctx, b, o.ubatch), kvAll = modelKv(p, kctx, b, o.ubatch) + x.kv;
    const kvOnGpu = ctx <= t.gpuKvMaxCtx;
    const vram: Parts = { weights: sum(p.weights.dense) + p.weights.nonLayerGpu + x.weights, kv: kvOnGpu ? kvAll : 0, compute: computeBytes(p, o, kctx, true) + x.compute, fixed: o.gpuContextMiB * MIB };
    const cached = grid.per > 0 ? Math.max(0, Math.min(grid.total, Math.floor((uv - sumParts(vram)) / grid.per))) : 0;
    vram.weights += cached * grid.per;
    const ram: Parts = { weights: p.weights.ramOnly + grid.bytes, kv: kvOnGpu ? 0 : kvAll, compute: hostComputeBytes(p, o, kctx), fixed: o.hostFixedMiB * MIB };
    const ssd = !!hw.ramBytes && sumParts(ram) + t.ramReserveGiB * GIB > hw.ramBytes;
    const miss = grid.total ? 1 - cached / grid.total : 0;
    let speed = speedFromRamBytes(grid.bytes * activeShare(p) * miss, miss === 0);
    if (uv < t.comfortableVramGiB * GIB) speed = slower(speed, "slow");
    if (ssd) speed = "very_slow";
    const notes = [...(kvOnGpu ? [] : [{ code: "kv_in_ram", params: { limit: t.gpuKvMaxCtx } }]), ...(ssd ? [{ code: "ssd_mapping" }] : [])];
    if (ssd && hw.disk.kind === "hdd") notes.push({ code: "ssd_mapping_hdd" });
    if (engine.id === "polystrata" && hw.ramBytes && sumParts(ram) + 11.5e9 > hw.ramBytes) notes.push({ code: "polystrata_tables" });
    const plan = makePlan({ ctx, kvType: s.opts.kvType, placement: { mode: "expert_cache", cachedExperts: cached, totalExperts: grid.total, gpus: 1 }, vram, ram, diskBytes: p.weights.total, usableVram: uv, usableRam: 0, vramOk: sumParts(vram) <= uv && uv >= t.minVramGiB * GIB, hw, speed, p, engine, notes });
    return { ...plan, fits: plan.fits || (ssd && sumParts(vram) <= uv && uv >= t.minVramGiB * GIB), usableRam: hw.ramBytes ? Math.max(0, hw.ramBytes - t.ramReserveGiB * GIB) : 0 };
  };
  const solved = climb(s, at, (base, x) => x.speed === base.speed && (x.placement.cachedExperts ?? 0) >= 0.9 * (base.placement.cachedExperts ?? 0));
  if (uv < t.minVramGiB * GIB) solved.plan.notes.push({ code: "vram_below_engine_min", params: { min: t.minVramGiB } });
  return solved;
}

/** S3: first card as in S2, a second card filled with experts, the rest in RAM. */
export function solvePeer(s: SolveInput): Solved {
  const { p, hw, engine } = s, o = engine.overhead, b = kvElemBytes(engine, s.opts.kvType);
  const cards = s.gpus.slice(0, engine.maxGpus ?? 2), grid = expertGrid(s);
  const main = usableVram(cards[0]!), peer = cards[1] ? Math.max(0, usableVram(cards[1]) - o.gpuContextMiB * MIB) : 0;
  const at = (ctx: number): Plan => {
    const kctx = ctx * s.opts.parallel, x = extrasCost(p, kctx, b, o.ubatch);
    // Main card: dense part, KV, compute, its context, then cached experts. Peer card: its context, then experts.
    const vram: Parts = { weights: sum(p.weights.dense) + p.weights.nonLayerGpu + x.weights, kv: modelKv(p, kctx, b, o.ubatch) + x.kv, compute: computeBytes(p, o, kctx, true) + x.compute, fixed: o.gpuContextMiB * MIB };
    const mainBase = sumParts(vram);
    const cached = grid.per > 0 ? Math.max(0, Math.min(grid.total, Math.floor((main - mainBase) / grid.per))) : 0;
    const peers = grid.per > 0 ? Math.max(0, Math.min(grid.total - cached, Math.floor(peer / grid.per))) : 0;
    vram.weights += (cached + peers) * grid.per;
    vram.fixed += o.gpuContextMiB * MIB * (cards.length - 1);
    const rest = Math.max(0, grid.bytes - (cached + peers) * grid.per);
    const ram: Parts = { weights: p.weights.ramOnly + rest, kv: 0, compute: hostComputeBytes(p, o, kctx), fixed: o.hostFixedMiB * MIB };
    const onGpu = cached + peers >= grid.total;
    return makePlan({ ctx, kvType: s.opts.kvType, placement: { mode: "peer_expert", cachedExperts: cached, peerExperts: peers, totalExperts: grid.total, gpus: cards.length }, vram, ram, diskBytes: p.weights.total, usableVram: main + peer, usableRam: 0, vramOk: mainBase <= main, hw, speed: speedFromRamBytes(rest * activeShare(p), onGpu), p, engine });
  };
  const solved = climb(s, at, (base, x) => x.speed === base.speed);
  if (s.gpus.length > (engine.maxGpus ?? 2)) solved.plan.notes.push({ code: "gpus_ignored", params: { max: engine.maxGpus ?? 2 } });
  return solved;
}

const POW2 = [1, 2, 4, 8];

/** S5: the engine reserves a pool at start; the KV cache gets what weights and activations leave. */
export function solvePrealloc(s: SolveInput): Solved {
  const { p, hw, engine } = s, o = engine.overhead, b = kvElemBytes(engine, s.opts.kvType);
  const pre = engine.prealloc ?? { mode: "exact" as const, fraction: 1, activationTokens: o.ubatch, graphMiB: 0 };
  const perTok = (ctx: number) => (modelKv(p, ctx, b, o.ubatch) - p.stateBytes) / Math.max(1, ctx);
  const weights = p.weights.total + p.extras.filter((x) => x.kind !== "mtp").reduce((a, x) => a + x.weights, 0);
  const sizes = s.gpus.map((g) => g.vramBytes ?? 0);
  const tps = pre.mode === "exact" ? [s.gpus.length] : POW2.filter((n) => n <= s.gpus.length && (p.nHead ? p.nHead % n === 0 : n === 1));
  const budget = (tp: number) => {
    const total = sum(sizes.slice(0, tp)), act = activationBytes(p, o, pre.activationTokens) + pre.graphMiB * MIB * tp, ctxMem = o.gpuContextMiB * MIB * tp;
    if (pre.mode === "pool_fraction") { const pool = pre.fraction * total; return { pool, kv: pool - weights - act - ctxMem, act, ctxMem }; }
    if (pre.mode === "free_fraction") { const free = total - weights - act - ctxMem; return { pool: weights + act + ctxMem + Math.max(0, free) * pre.fraction, kv: Math.max(0, free) * pre.fraction, act, ctxMem }; }
    const usable = sum(s.gpus.slice(0, tp).map(usableVram)); return { pool: usable, kv: usable - weights - act - ctxMem, act, ctxMem };
  };
  const at = (ctx: number, tp: number): Plan => {
    const bud = budget(tp), need = modelKv(p, ctx, b, o.ubatch) + extrasCost(p, ctx, b, o.ubatch).kv;
    const seqs = need > 0 ? Math.floor(bud.kv / need) : 0;
    const vram: Parts = { weights, kv: pre.mode === "exact" ? need * s.opts.parallel : Math.max(0, bud.kv), compute: bud.act, fixed: bud.ctxMem };
    const notes: Note[] = [{ code: "prealloc_pool", params: { mode: pre.mode, fraction: pre.fraction } }];
    const free = sum(s.gpus.slice(0, tp).map((g) => g.freeVramBytes ?? g.vramBytes ?? 0));
    if (pre.mode === "pool_fraction" && free && bud.pool > free) notes.push({ code: "pool_over_free", params: { pool: Math.round(bud.pool), free } });
    return makePlan({ ctx, kvType: s.opts.kvType, placement: { mode: "prealloc", concurrency: Math.max(0, seqs), gpus: tp }, vram, ram: { ...emptyParts(), fixed: o.hostFixedMiB * MIB }, diskBytes: p.weights.total, usableVram: pre.mode === "exact" ? bud.pool : sum(sizes.slice(0, tp)), usableRam: 0, vramOk: seqs >= s.opts.parallel, hw, speed: "fast", p, engine, notes });
  };
  const tp = tps.find((n) => at(floorContext(p), n).fits) ?? tps[tps.length - 1] ?? 1;
  const longest = ladderDown(p).find((c) => at(c, tp).fits) ?? null;
  const plan = at(s.opts.ctx ?? longest ?? floorContext(p), tp);
  if (s.gpus.length > 1 && !tps.includes(s.gpus.length)) plan.notes.push({ code: "tp_not_divisible", params: { heads: p.nHead, gpus: s.gpus.length } });
  if (pre.mode !== "exact" && perTok(4096) > 0) plan.notes.push({ code: "kv_per_token", params: { bytes: Math.round(perTok(4096)) } });
  if (!plan.fits && engine.id === "transformers" && hw.ramBytes && weights + o.hostFixedMiB * MIB <= usableRam(hw)) {
    return { plan: { ...plan, fits: true, speed: "very_slow", placement: { mode: "layer_offload", gpus: tp }, notes: [...plan.notes, { code: "device_map_spill" }] }, maxCtx: longest };
  }
  return { plan, maxCtx: longest };
}

/** NPU and CPU runtimes: the model sits in system RAM. A coarse estimate; NPU compile limits are not modelled. */
export function solveSystemMemory(s: SolveInput): Solved {
  const { p, hw, engine } = s, o = engine.overhead, b = kvElemBytes(engine, s.opts.kvType);
  const at = (ctx: number): Plan => {
    const kctx = ctx * s.opts.parallel, x = extrasCost(p, kctx, b, o.ubatch);
    const ram: Parts = { weights: p.weights.total + x.weights, kv: modelKv(p, kctx, b, o.ubatch) + x.kv, compute: activationBytes(p, o, o.ubatch) + x.compute, fixed: o.hostFixedMiB * MIB };
    const active = sum(p.weights.dense) + sum(p.weights.experts) * activeShare(p) + p.weights.nonLayerGpu;
    return makePlan({ ctx, kvType: s.opts.kvType, placement: { mode: hw.npus.length ? "npu" : "cpu_only" }, vram: emptyParts(), ram, diskBytes: p.weights.total, usableVram: 0, usableRam: 0, vramOk: true, hw, speed: speedFromRamBytes(active, false), p, engine, notes: [{ code: "npu_estimate_coarse" }] });
  };
  return climb(s, at, () => true);
}
