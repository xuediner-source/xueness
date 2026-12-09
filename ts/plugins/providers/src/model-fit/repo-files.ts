/**
 * Sort a repository's file list into what the check reads: GGUF quantisation variants (shards
 * grouped), projectors, safetensors weights, engine-native packs and the config files. Draft heads,
 * importance matrices and adapters are not variants of the model.
 */
import { quantFromName } from "./profile-gguf.ts";
import type { FileRef } from "./types.ts";

export interface GgufVariant { key: string; quant: string; files: FileRef[]; bytes: number }

export interface RepoLayout {
  gguf: GgufVariant[];
  mmproj: FileRef[];
  safetensors: FileRef[];
  packs: Array<{ container: "strata" | "basalt"; files: FileRef[]; bytes: number }>;
  onnx: FileRef[];
  openvino: FileRef[];
  has: Set<string>;
  /** lookup: a model's separate embedding / n-gram table (Qwen4's `ngram/` files), not a variant. */
  skipped: Array<{ path: string; reason: "draft" | "imatrix" | "adapter" | "lookup" }>;
}

const SHARD = /-(\d{5})-of-(\d{5})(\.[a-z]+)$/i;
const DRAFT = /(^|[-_.\/])(mtp|eagle3?|draft|dflash|assistant)([-_.]|$)/i;

export function shardInfo(path: string): { index: number; count: number } | null {
  const m = SHARD.exec(path);
  return m ? { index: Number(m[1]), count: Number(m[2]) } : null;
}

export function layoutOf(files: FileRef[]): RepoLayout {
  const out: RepoLayout = { gguf: [], mmproj: [], safetensors: [], packs: [], onnx: [], openvino: [], has: new Set(), skipped: [] };
  const groups = new Map<string, FileRef[]>();
  const packs = new Map<string, FileRef[]>();
  for (const f of files) {
    const lower = f.path.toLowerCase();
    const base = lower.split("/").pop() ?? lower;
    out.has.add(base);
    if (lower.endsWith(".gguf")) {
      if (base.includes("mmproj")) { out.mmproj.push(f); continue; }
      if (base.includes("imatrix")) { out.skipped.push({ path: f.path, reason: "imatrix" }); continue; }
      if (/(^|[-_.])lora([-_.]|$)/.test(base)) { out.skipped.push({ path: f.path, reason: "adapter" }); continue; }
      if (DRAFT.test(base)) { out.skipped.push({ path: f.path, reason: "draft" }); continue; }
      if (/(^|[-_.\/])ngram([-_.\/]|$)/.test(lower)) { out.skipped.push({ path: f.path, reason: "lookup" }); continue; }
      const key = f.path.replace(SHARD, "$3");
      groups.set(key, [...groups.get(key) ?? [], f]);
    } else if (lower.endsWith(".imatrix") || base === "imatrix.dat") out.skipped.push({ path: f.path, reason: "imatrix" });
    else if (lower.endsWith(".safetensors")) {
      if (base.includes("adapter")) out.skipped.push({ path: f.path, reason: "adapter" });
      else out.safetensors.push(f);
    } else if (lower.endsWith(".strata") || lower.endsWith(".basalt")) {
      const container = lower.endsWith(".strata") ? "strata" : "basalt";
      const key = `${container}:${f.path.replace(SHARD, "$3")}`;
      packs.set(key, [...packs.get(key) ?? [], f]);
    } else if (lower.endsWith(".onnx") || lower.endsWith(".onnx.data") || lower.endsWith(".onnx_data")) out.onnx.push(f);
    else if (/openvino_[a-z_]*model\.(xml|bin)$/.test(base)) out.openvino.push(f);
  }
  // A repository with sharded and consolidated copies of the same weights loads the shards.
  if (out.safetensors.some((f) => SHARD.test(f.path)) && out.safetensors.some((f) => /consolidated/i.test(f.path))) out.safetensors = out.safetensors.filter((f) => !/consolidated/i.test(f.path));
  for (const [key, group] of groups) {
    group.sort((a, b) => a.path.localeCompare(b.path));
    const folder = key.includes("/") ? key.split("/").slice(-2, -1)[0] ?? "" : "";
    const quant = quantFromName(key) ?? quantFromName(folder) ?? "GGUF";
    out.gguf.push({ key, quant, files: group, bytes: group.reduce((a, f) => a + f.bytes, 0) });
  }
  out.gguf.sort((a, b) => a.bytes - b.bytes);
  for (const [key, group] of packs) out.packs.push({ container: key.startsWith("strata:") ? "strata" : "basalt", files: group, bytes: group.reduce((a, f) => a + f.bytes, 0) });
  return out;
}

/**
 * The variant whose header is read in full: the one asked for (path, file name or quant label),
 * else Q4_K_M when there is one, else the middle one by size.
 */
export function referenceVariant(variants: GgufVariant[], preferred?: string | null): GgufVariant | null {
  if (!variants.length) return null;
  const want = preferred?.trim();
  if (want) {
    const base = (want.split("/").pop() ?? want).toLowerCase();
    const hit = variants.find((v) => v.key === want || v.files.some((f) => f.path === want))
      ?? variants.find((v) => v.files.some((f) => (f.path.split("/").pop() ?? "").toLowerCase() === base))
      ?? variants.find((v) => v.quant.toLowerCase() === base.replace(/\.gguf$/, ""));
    if (hit) return hit;
  }
  return variants.find((v) => v.quant.replace(/^UD-/, "") === "Q4_K_M") ?? variants[Math.floor((variants.length - 1) / 2)]!;
}

/** The projector that goes with a model: F16 when offered, else the smallest. */
export function pickMmproj(mmproj: FileRef[]): FileRef | null {
  if (!mmproj.length) return null;
  return mmproj.find((f) => /f16/i.test(f.path) && !/bf16/i.test(f.path)) ?? [...mmproj].sort((a, b) => a.bytes - b.bytes)[0]!;
}
