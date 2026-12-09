/**
 * Memory terms shared by the solvers: KV cache per layer, the compute buffer and the context ladder.
 * Formulas after Plinth's `plinth-hub/src/estimate.rs` (Apache-2.0); the llama.cpp coefficients are
 * its measured ones (see the overhead table's `source`).
 */
import { LOGITS_IN_COMPUTE } from "./arch.ts";
import { MIB, type ExtraModel, type KvLayer, type ModelProfile, type Overhead, type Parts } from "./types.ts";

export const CONTEXT_LADDER = [2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];

export const sumParts = (p: Parts): number => p.weights + p.kv + p.compute + p.fixed;
export const emptyParts = (): Parts => ({ weights: 0, kv: 0, compute: 0, fixed: 0 });
export const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** KV bytes of one layer at `ctx` tokens: a sliding-window layer keeps at most `window + ubatch` tokens. */
export function layerKv(layer: KvLayer, ctx: number, bytesPerElem: number, ubatch: number): number {
  if (!layer.elems) return 0;
  const tokens = layer.window ? Math.min(ctx, layer.window + ubatch) : ctx;
  return layer.elems * tokens * bytesPerElem;
}

export function kvBytes(layers: readonly KvLayer[], ctx: number, bytesPerElem: number, ubatch: number): number {
  let total = 0;
  for (const l of layers) total += layerKv(l, ctx, bytesPerElem, ubatch);
  return total;
}

/** KV plus fixed recurrent state of the whole model. */
export function modelKv(p: ModelProfile, ctx: number, bytesPerElem: number, ubatch: number): number {
  return kvBytes(p.kv, ctx, bytesPerElem, ubatch) + p.stateBytes;
}

/** GPU compute buffer of one micro-batch: `ub·(e·n_embd + f·n_ff)` + f16 mask `ub·ctx·2` (+ score matrices without flash attention). */
export function computeBytes(p: ModelProfile, o: Overhead, ctx: number, flash: boolean, ubatch = o.ubatch): number {
  const ub = Math.max(1, ubatch), nEmbd = Math.max(256, p.nEmbd), nFf = p.nFf > 0 ? p.nFf : 3 * nEmbd;
  let b = ub * (o.computePerEmbd * nEmbd + o.computePerFf * nFf);
  if (p.arch && LOGITS_IN_COMPUTE.has(p.arch)) b += ub * (p.nVocab ?? 150_000) * 4;
  b += ub * ctx * 2;
  if (!flash) b += Math.max(8, p.nHead) * ctx * ub * 4;
  return b;
}

/** Pinned host twin of the compute buffer, present when a GPU is used. */
export function hostComputeBytes(p: ModelProfile, o: Overhead, ctx: number, ubatch = o.ubatch): number {
  return ubatch * (o.hostComputePerEmbd * Math.max(256, p.nEmbd) + ctx * 2);
}

/** Activation peak of a serving engine's profile batch (attention without a materialised mask). */
export function activationBytes(p: ModelProfile, o: Overhead, tokens: number): number {
  const nEmbd = Math.max(256, p.nEmbd), nFf = p.nFf > 0 ? p.nFf : 3 * nEmbd;
  return tokens * (o.computePerEmbd * nEmbd + o.computePerFf * nFf);
}

export interface ExtraCost { weights: number; kv: number; compute: number }

export function extraCost(x: ExtraModel, ctx: number, bytesPerElem: number, ubatch: number): ExtraCost {
  return { weights: x.weights, kv: kvBytes(x.kv, ctx, bytesPerElem, ubatch), compute: x.computeFixed };
}

export function extrasCost(p: ModelProfile, ctx: number, bytesPerElem: number, ubatch: number): ExtraCost {
  const out = { weights: 0, kv: 0, compute: 0 };
  for (const x of p.extras) { const c = extraCost(x, ctx, bytesPerElem, ubatch); out.weights += c.weights; out.kv += c.kv; out.compute += c.compute; }
  return out;
}

/** Bytes read per generated token from each place: dense weights fully, routed experts by `used / count`. */
export function activeShare(p: ModelProfile): number {
  return p.experts && p.experts.count > 0 ? Math.min(1, p.experts.used / p.experts.count) : 1;
}

/** Ladder rungs to try, longest first, never past the trained length (32K when unknown). */
export function ladderDown(p: ModelProfile, above = 0, ceiling?: number | null): number[] {
  const cap = ceiling ?? p.ctxTrain ?? 32768;
  const rungs = CONTEXT_LADDER.filter((c) => c <= cap && c > above);
  if (cap > above && !rungs.includes(cap) && cap < CONTEXT_LADDER[CONTEXT_LADDER.length - 1]! && cap > 2048) rungs.push(cap);
  return rungs.sort((a, b) => b - a);
}

/** The basic context a plan is first sized at. */
export function floorContext(p: ModelProfile): number {
  return Math.max(2048, Math.min(p.ctxTrain ?? 4096, 4096));
}

export const mib = (n: number): number => n * MIB;
