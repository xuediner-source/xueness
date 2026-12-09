/**
 * Strata's own placement rule for its Qwen4-35B-A3B packs (`.strata` Compact / Balanced / Ultra plus a
 * PLE n-gram table), mirrored from strata_control/qwen4_fit.py (Niko1221/Strata, MIT) for a discrete
 * NVIDIA card. The `.strata` files are not GGUF, so the header-based solvers cannot read them; these
 * are the vendor's figures (its comments mark most of them ESTIMATE), not Xueness measurements.
 */
import { GIB } from "./types.ts";

export const STRATA_QWEN4_SOURCE = {
  title: "Strata qwen4_fit.py (Qwen4-35B-A3B build rule)",
  url: "https://github.com/Niko1221/Strata/blob/main/terminal/strata_control/qwen4_fit.py",
  checkedAt: "2026-12-09",
};

export type StrataQwen4Build = "Compact" | "Balanced" | "Ultra";
export type StrataKv = "fp16" | "int8" | "k8v4" | "q4_0";
export type StrataMode = "resident" | "hybrid" | "drive";

export const STRATA_QWEN4 = {
  builds: { Compact: 11_489_329_152, Balanced: 22_636_199_936, Ultra: 28_078_309_376 } as Record<StrataQwen4Build, number>,
  ple: { Q4: 11_520_226_288, Q8: 21_760_423_792 },
  mtpBytes: 375_226_368,
  visionBytes: 893_190_144,
  kvBytesPerToken: { fp16: 20_480, int8: 10_560, k8v4: 8_160, q4_0: 5_760 } as Record<StrataKv, number>,
  indexerBytesPerToken: 1_280,
  gdnStateBytes: 30 * 32 * 128 * 128 * 4,
  workGiB: 1.5,
  osReserveGiB: 6,
  engineRamReserveGiB: 10,
  pleQ8ExtraGiB: 4,
  /** Contexts the released `.strata` engines take (1M needs a newer engine). */
  contexts: [8192, 32768, 65536, 131072, 262144, 524288],
  defaultContext: 131072,
  /** Linux engine packages: CUDA 13 needs driver 580+; Turing (sm_75) and newer run it. */
  minDriverCuda13: 580,
  minComputeCap: 7.5,
} as const;

export interface StrataQwen4Plan {
  build: StrataQwen4Build;
  ctx: number;
  kv: StrataKv;
  ple: "Q4" | "Q8";
  mode: StrataMode;
  /** Video memory to keep the whole build on the card (GiB). */
  vramNeedGiB: number;
  /** What spills from the card to pinned RAM (GiB). */
  spillGiB: number;
  /** RAM the run wants: the PLE table when held in RAM, the spill and the system (GiB). */
  ramNeedGiB: number;
  downloadBytes: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function strataKvGiB(ctx: number, kv: StrataKv = "fp16"): number {
  const s = STRATA_QWEN4;
  return (ctx * (s.kvBytesPerToken[kv] + s.indexerBytesPerToken) + s.gdnStateBytes) / GIB;
}

export function strataVramNeedGiB(build: StrataQwen4Build, ctx: number, kv: StrataKv = "fp16", mtp = true): number {
  const s = STRATA_QWEN4;
  return (s.builds[build] + (mtp ? s.mtpBytes : 0)) / GIB + strataKvGiB(ctx, kv) + s.workGiB;
}

/**
 * Where the build lives on a card of `vramGiB` with `ramGiB` of RAM (qwen4_fit.mode_of, cuda branch):
 * the PLE table is read from the drive and the experts that do not fit the card are pinned in RAM.
 */
export function strataQwen4Plan(build: StrataQwen4Build, vramGiB: number, ramGiB: number, ctx: number = STRATA_QWEN4.defaultContext, kv: StrataKv = "fp16", mtp = true): StrataQwen4Plan {
  const s = STRATA_QWEN4;
  const need = strataVramNeedGiB(build, ctx, kv, mtp), spill = Math.max(0, need - vramGiB);
  const mode: StrataMode = spill <= 0 ? "resident" : ramGiB - s.engineRamReserveGiB >= spill ? "hybrid" : "drive";
  const pleQ8 = ramGiB >= s.ple.Q8 / GIB + spill + s.osReserveGiB + s.pleQ8ExtraGiB;
  const ple = pleQ8 && mode !== "drive" ? "Q8" : "Q4";
  return {
    build, ctx, kv, ple, mode, vramNeedGiB: r2(need), spillGiB: r2(spill),
    ramNeedGiB: r2(s.ple[ple] / GIB + spill + s.osReserveGiB),
    downloadBytes: s.builds[build] + s.ple[ple] + s.mtpBytes + s.visionBytes,
  };
}

/** The longest context of STRATA_QWEN4.contexts that keeps `build` in `mode` or better. */
export function strataLongestContext(build: StrataQwen4Build, vramGiB: number, ramGiB: number, keep: StrataMode, kv: StrataKv = "fp16"): number | null {
  const rank: Record<StrataMode, number> = { resident: 0, hybrid: 1, drive: 2 };
  let best: number | null = null;
  for (const ctx of STRATA_QWEN4.contexts) if (rank[strataQwen4Plan(build, vramGiB, ramGiB, ctx, kv).mode] <= rank[keep]) best = ctx;
  return best;
}
