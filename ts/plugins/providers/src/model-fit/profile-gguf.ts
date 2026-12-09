/**
 * GGUF header(s) → ModelProfile. The shape and weight split follow Plinth's `ModelShape::from_gguf`
 * and `WeightProfile::from_tensors` (plinth-hub/src/estimate.rs, Apache-2.0).
 */
import { archTraits, modelKind, NATIVE_LOW_BIT, SWA_PATTERNS } from "./arch.ts";
import { fileTypeName, ggmlTypeName, GgufMeta, type GgufHeader } from "./gguf.ts";
import { MIB, type ExtraModel, type FileRef, type KvLayer, type ModelProfile, type Note, type WeightSplit } from "./types.ts";

export interface GgufInput {
  /** Headers of the shards that were read, first shard first. */
  headers: GgufHeader[];
  /** Every weight file of this variant (all shards), with sizes. */
  files: FileRef[];
  /** Projector files that belong with the model. */
  mmproj?: FileRef[];
  label: string;
  quantLabel?: string | null;
}

/** A quantisation label from a file name: `Qwen3-8B-UD-Q4_K_XL-00001-of-00002.gguf` → `UD-Q4_K_XL`. */
export function quantFromName(name: string): string | null {
  const base = name.split("/").pop() ?? name;
  const m = /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[0-9A-Z]+)*|IQ\d_[A-Z]+(?:_[A-Z]+)?|P?T?Q\d_\d|PQ\d_\d|BF16|F16|F32|MXFP4(?:_MOE)?|NVFP4|I2_S|TL[12]))(?=[-_.]|$)/i.exec(base.replace(/-\d{5}-of-\d{5}/, ""));
  return m?.[1]?.toUpperCase() ?? null;
}

export function shapeFromGguf(meta: GgufMeta, notes: Note[]): Omit<ModelProfile, "container" | "label" | "quant" | "params" | "weights" | "extras" | "unknownTypes" | "files" | "notes" | "multimodal" | "dtype" | "hfModelType"> & { nLayerFile: number } {
  const arch = meta.arch;
  const traits = archTraits(arch);
  const nLayerFile = meta.archNum("block_count") ?? 0;
  if (!nLayerFile) notes.push({ code: "no_layer_count" });
  const nRun = Math.max(1, nLayerFile - (meta.archNum("nextn_predict_layers") ?? 0));
  const nEmbd = meta.archNum("embedding_length") ?? 0;
  const nHeadMax = meta.archNum("attention.head_count") ?? 0;
  const heads = meta.archPerLayer("attention.head_count", nLayerFile);
  const kvHeads = meta.archPerLayer("attention.head_count_kv", nLayerFile) ?? heads ?? new Array(nLayerFile).fill(nHeadMax);
  const keyLen = meta.archNum("attention.key_length") ?? (nHeadMax > 0 ? Math.floor(nEmbd / nHeadMax) : 0);
  const valLen = meta.archNum("attention.value_length") ?? keyLen;
  const hasKv: boolean[] = new Array(nLayerFile).fill(true);
  const interval = meta.archNum("full_attention_interval");
  if (interval && interval > 1) hasKv.forEach((_, il) => { hasKv[il] = (il + 1) % interval === 0; });
  if (traits.recurrent) { hasKv.fill(false); notes.push({ code: "recurrent_no_kv", params: { arch: arch ?? "" } }); }
  else if (traits.hybrid && !(interval && interval > 1) && !kvHeads.some((k) => k === 0)) notes.push({ code: "hybrid_kv_unknown", params: { arch: arch ?? "" } });
  const shared = meta.archNum("attention.shared_kv_layers") ?? 0;
  for (let i = 0; i < shared && i < nLayerFile; i += 1) hasKv[nLayerFile - 1 - i] = false;
  const kvLora = meta.archNum("attention.kv_lora_rank") || null;
  const ropeDim = meta.archNum("rope.dimension_count") ?? 0;
  if (kvLora) notes.push({ code: "mla_latent" });
  const window = meta.archNum("attention.sliding_window") || null;
  const swa: boolean[] = new Array(nLayerFile).fill(false);
  if (window) {
    const pattern = meta.archKey("attention.sliding_window_pattern");
    const p = typeof pattern === "number" ? pattern : (arch ? SWA_PATTERNS[arch] : undefined);
    if (pattern && typeof pattern === "object" && pattern.values && pattern.len >= nLayerFile) pattern.values.forEach((v, il) => { if (il < nLayerFile) swa[il] = v === true || v === 1; });
    else if (p && p > 0) swa.forEach((_, il) => { swa[il] = il % p < p - 1; });
    else notes.push({ code: "swa_no_pattern", params: { window } });
  }
  const indexer = meta.archNum("attention.indexer.key_length") ?? 0;
  const kv: KvLayer[] = [];
  for (let il = 0; il < nRun && il < nLayerFile; il += 1) {
    const elems = !hasKv[il] ? 0 : kvLora ? kvLora + ropeDim + 2 * indexer : (kvHeads[il] ?? 0) * (keyLen + valLen) + 2 * indexer;
    kv.push({ elems, window: swa[il] ? window : null });
  }
  const nRec = kv.filter((l, il) => !hasKv[il] || (!kvLora && kvHeads[il] === 0)).length;
  let stateBytes = 0;
  if (nRec > 0 && (traits.recurrent || traits.hybrid)) {
    const dState = meta.archNum("ssm.state_size") ?? 0, dInner = meta.archNum("ssm.inner_size") ?? 0;
    const dConv = meta.archNum("ssm.conv_kernel") ?? 0, groups = meta.archNum("ssm.group_count") ?? 1;
    if (dState > 0 && dInner > 0) stateBytes = nRec * (dState * dInner + Math.max(0, dConv - 1) * (dInner + 2 * groups * dState)) * 4;
    else if (traits.recurrent) notes.push({ code: "no_state_sizes" });
  }
  const nExpert = meta.archNum("expert_count") ?? 0;
  const ff = meta.archNum("feed_forward_length") ?? 0;
  const nFf = nExpert > 1 ? Math.max(ff, (meta.archNum("expert_feed_forward_length") ?? ff) * (meta.archNum("expert_used_count") ?? 0)) : ff;
  return {
    arch, kind: modelKind(arch), nLayer: kv.length, nLayerFile, nEmbd, nHead: nHeadMax, nFf,
    nVocab: meta.archNum("vocab_size") ?? meta.arrayLen("tokenizer.ggml.tokens"), ctxTrain: meta.archNum("context_length"), kv, stateBytes,
    experts: nExpert > 1 ? { count: nExpert, used: meta.archNum("expert_used_count") ?? 0, shared: meta.archNum("expert_shared_count") ?? 0 } : null,
  };
}

/** Weight split from tensor tables; layers of shards that were not read take the mean and scale to the file total. */
export function weightsFromTensors(headers: GgufHeader[], nRun: number, totalFileBytes: number, complete: boolean): { split: WeightSplit; mtpBytes: number; types: Record<string, number>; elements: number; expertElements: number; lookupElements: number } {
  const dense = new Array(nRun).fill(0), experts = new Array(nRun).fill(0), seen = new Array(nRun).fill(false);
  let ramOnly = 0, nonLayer = 0, tokenEmbd = 0, hasOutput = false, mtpBytes = 0, elements = 0, expertElements = 0, lookupElements = 0;
  const types: Record<string, number> = {};
  for (const t of headers.flatMap((h) => h.tensors)) {
    const typeName = ggmlTypeName(t.type);
    types[typeName] = (types[typeName] ?? 0) + t.bytes;
    elements += t.elements;
    const blk = /^blk\.(\d+)\./.exec(t.name);
    if (blk) {
      const i = Number(blk[1]);
      const isExpert = t.name.includes("_exps") || t.name.includes("_chexps");
      if (isExpert) expertElements += t.elements;
      if (i < nRun) { seen[i] = true; if (isExpert) experts[i] += t.bytes; else dense[i] += t.bytes; }
      else mtpBytes += t.bytes;
    } else if (t.name === "token_embd.weight") { tokenEmbd += t.bytes; ramOnly += t.bytes; lookupElements += t.elements; }
    else if (t.name.includes("per_layer_token_embd") || t.name.includes("tok_embd")) { ramOnly += t.bytes; lookupElements += t.elements; }
    else { if (t.name === "output.weight") hasOutput = true; nonLayer += t.bytes; }
  }
  if (!hasOutput) nonLayer += tokenEmbd;
  const nSeen = seen.filter(Boolean).length;
  if (nSeen > 0 && nSeen < nRun) {
    const md = dense.reduce((a, b) => a + b, 0) / nSeen, me = experts.reduce((a, b) => a + b, 0) / nSeen;
    for (let i = 0; i < nRun; i += 1) if (!seen[i]) { dense[i] = md; experts[i] = me; }
  }
  if (!complete) {
    const fixed = ramOnly + (hasOutput ? nonLayer : nonLayer - tokenEmbd);
    const layers = dense.reduce((a, b) => a + b, 0) + experts.reduce((a, b) => a + b, 0);
    const target = Math.max(0, totalFileBytes - fixed - mtpBytes);
    if (layers > 0 && target > layers * 1.01) { const f = target / layers; for (let i = 0; i < nRun; i += 1) { dense[i] *= f; experts[i] *= f; } }
  }
  const split: WeightSplit = { total: totalFileBytes, ramOnly, nonLayerGpu: nonLayer, dense: dense.map(Math.round), experts: experts.map(Math.round), basis: complete ? "all-tensors" : "first-shard-scaled" };
  return { split, mtpBytes, types, elements, expertElements, lookupElements };
}

/**
 * The same structure at another total size (another quantisation of the same model). Lookup tables
 * (token and per-layer embeddings) keep their size: quantisers leave them alone or nearly so, and on
 * models with a large per-layer table (Qwen4, Gemma 3n) scaling it would misplace gigabytes.
 */
export function scaleSplit(split: WeightSplit, total: number): WeightSplit {
  if (!split.total) return { ...split, total };
  const fixed = split.ramOnly < total && split.ramOnly < split.total ? split.ramOnly : 0;
  const f = (total - fixed) / (split.total - fixed), s = (v: number) => Math.round(v * f);
  return { total, ramOnly: fixed || s(split.ramOnly), nonLayerGpu: s(split.nonLayerGpu), dense: split.dense.map(s), experts: split.experts.map(s), basis: split.basis === "all-tensors" ? "first-shard-scaled" : split.basis };
}

/** Bits per weight of the model body: lookup tables (embeddings) are left out, as quantisers report it. */
export function bodyBpw(totalBytes: number, lookupBytes: number, params: number | null, lookupElements: number): number | null {
  if (!params) return null;
  const body = params - lookupElements, bytes = totalBytes - lookupBytes;
  return body > 0 && bytes > 0 ? (bytes * 8) / body : (totalBytes * 8) / params;
}

export function mmprojExtra(file: FileRef): ExtraModel {
  return { kind: "mmproj", label: file.path.split("/").pop() ?? file.path, weights: file.bytes, kv: [], computeFixed: Math.min(512 * MIB, Math.max(128 * MIB, Math.floor(file.bytes / 4))) };
}

export function profileFromGguf(input: GgufInput): ModelProfile {
  const first = input.headers[0];
  if (!first) throw new Error("no GGUF header");
  const meta = new GgufMeta(first);
  const notes: Note[] = [];
  const shape = shapeFromGguf(meta, notes);
  const totalFileBytes = input.files.reduce((a, f) => a + f.bytes, 0);
  const shardCount = meta.num("split.count") ?? 1;
  const complete = input.headers.length >= Math.max(1, shardCount) && input.headers.every((h) => !h.partial);
  if (!complete) notes.push({ code: "shards_scaled", params: { read: input.headers.length, total: shardCount } });
  const w = weightsFromTensors(input.headers, shape.nLayer, totalFileBytes, complete);
  const scale = complete || !w.elements ? 1 : totalFileBytes / Math.max(1, Object.values(w.types).reduce((a, b) => a + b, 0));
  const paramsTotal = w.elements ? Math.round(w.elements * scale) : null;
  const expertParams = w.expertElements * scale;
  const active = shape.experts && paramsTotal ? Math.round(paramsTotal - expertParams * (1 - shape.experts.used / shape.experts.count)) : paramsTotal;
  const extras: ExtraModel[] = (input.mmproj ?? []).map(mmprojExtra);
  const nMtp = meta.archNum("nextn_predict_layers") ?? 0;
  if (nMtp > 0 && w.mtpBytes > 0) {
    const proto = shape.kv.find((l) => l.elems > 0 && l.window === null) ?? shape.kv.find((l) => l.elems > 0);
    extras.push({ kind: "mtp", label: "MTP", weights: w.mtpBytes, kv: proto ? new Array(nMtp).fill({ elems: proto.elems, window: null }) : [], computeFixed: 0 });
  }
  const ftype = meta.num("general.file_type");
  const label = input.quantLabel ?? quantFromName(input.files[0]?.path ?? "") ?? (ftype !== null ? fileTypeName(ftype) : null);
  const unknownTypes = Object.keys(w.types).filter((n) => /^type\d+$/.test(n));
  return {
    container: "gguf", arch: shape.arch, hfModelType: null, kind: shape.kind, label: input.label,
    quant: { label, bpw: bodyBpw(totalFileBytes, w.split.ramOnly, paramsTotal, w.lookupElements), method: null, tensorTypes: w.types },
    params: { total: paramsTotal, active },
    nLayer: shape.nLayer, nEmbd: shape.nEmbd, nHead: shape.nHead, nFf: shape.nFf, nVocab: shape.nVocab, ctxTrain: shape.ctxTrain,
    kv: shape.kv, stateBytes: shape.stateBytes, experts: shape.experts, weights: w.split, extras, unknownTypes,
    multimodal: extras.some((x) => x.kind === "mmproj"), dtype: null, files: input.files, notes,
  };
}

/** True when the file uses a native low-bit format (no post-quantisation penalty applies). */
export function nativeLowBit(profile: ModelProfile): boolean {
  if (profile.arch === "bitnet") return true;
  if (profile.quant.label && NATIVE_LOW_BIT.test(profile.quant.label.replace(/^UD-/, ""))) return true;
  const big = Object.entries(profile.quant.tensorTypes).sort((a, b) => b[1] - a[1])[0]?.[0];
  return !!big && NATIVE_LOW_BIT.test(big);
}
