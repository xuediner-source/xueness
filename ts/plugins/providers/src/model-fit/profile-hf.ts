/**
 * transformers `config.json` (and the MLX / ExLlama / ONNX / OpenVINO repositories that carry one)
 * → ModelProfile. Field names after Plinth's `plinth-hub/src/hfconfig.rs` (Apache-2.0). The weight
 * split comes from the config's parameter shapes scaled to the real file total.
 */
import { archTraits, ggufArchForHf, modelKind } from "./arch.ts";
import type { Container, FileRef, KvLayer, ModelProfile, Note, WeightSplit } from "./types.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

export interface HfConfig {
  architectures: string[]; modelType: string | null; hidden: number | null; layers: number | null; heads: number | null;
  kvHeads: number | null; headDim: number | null; ff: number | null; vocab: number | null; maxPos: number | null;
  slidingWindow: number | null; layerTypes: string[]; nExperts: number | null; expertsPerToken: number | null;
  moeFf: number | null; sharedExperts: number | null; kvLoraRank: number | null; qkRopeDim: number | null;
  quantMethod: string | null; quantBits: number | null; dtype: string | null; tied: boolean | null; multimodal: boolean;
  mlxQuant: { bits: number; groupSize: number } | null;
}

export function parseHfConfig(root: unknown): HfConfig {
  if (!isObj(root)) throw new Error("config.json is not a JSON object");
  const thinker = isObj(root.thinker_config) ? root.thinker_config.text_config : undefined;
  const sub = [root.text_config, root.llm_config, root.language_config, thinker].find(isObj) ?? null;
  const pick = (keys: string[]): unknown => { for (const src of [sub, root]) if (src) for (const k of keys) if (src[k] !== undefined && src[k] !== null) return src[k]; return undefined; };
  const n = (keys: string[]): number | null => { const v = pick(keys); return typeof v === "number" && Number.isFinite(v) ? v : null; };
  const s = (keys: string[]): string | null => { const v = pick(keys); return typeof v === "string" ? v : null; };
  const hidden = n(["hidden_size", "n_embd", "d_model", "dim"]);
  const heads = n(["num_attention_heads", "n_head", "num_heads"]);
  const qc = pick(["quantization_config"]);
  const mlx = isObj(root.quantization) ? root.quantization : null;
  const lt = pick(["layer_types"]);
  return {
    architectures: Array.isArray(root.architectures) ? root.architectures.map(String) : [],
    modelType: typeof root.model_type === "string" ? root.model_type : null,
    hidden, layers: n(["num_hidden_layers", "n_layer", "num_layers", "n_layers"]), heads,
    kvHeads: n(["num_key_value_heads", "n_head_kv", "num_kv_heads", "multi_query_group_num"]),
    headDim: n(["head_dim"]) ?? (hidden && heads ? Math.floor(hidden / heads) : null),
    ff: n(["intermediate_size", "ffn_hidden_size", "n_inner"]), vocab: n(["vocab_size", "padded_vocab_size"]),
    maxPos: n(["max_position_embeddings", "n_positions", "max_sequence_length", "seq_length", "model_max_length"]),
    slidingWindow: n(["sliding_window", "attention_window", "sliding_window_size"]),
    layerTypes: Array.isArray(lt) ? lt.map(String) : [],
    nExperts: n(["num_experts", "n_routed_experts", "num_local_experts", "moe_num_experts"]),
    expertsPerToken: n(["num_experts_per_tok", "num_experts_per_token", "moe_top_k", "top_k_experts"]),
    moeFf: n(["moe_intermediate_size", "expert_intermediate_size"]), sharedExperts: n(["n_shared_experts", "num_shared_experts"]),
    kvLoraRank: n(["kv_lora_rank"]), qkRopeDim: n(["qk_rope_head_dim"]),
    quantMethod: isObj(qc) && typeof qc.quant_method === "string" ? qc.quant_method.toLowerCase() : null,
    quantBits: isObj(qc) ? (typeof qc.bits === "number" ? qc.bits : typeof qc.num_bits === "number" ? qc.num_bits : typeof qc.w_bit === "number" ? qc.w_bit : null) : null,
    dtype: s(["torch_dtype", "dtype"]), tied: typeof pick(["tie_word_embeddings"]) === "boolean" ? pick(["tie_word_embeddings"]) as boolean : null,
    multimodal: ["vision_config", "audio_config", "visual", "vision_tower", "mm_projector_type"].some((k) => root[k] !== undefined),
    mlxQuant: mlx && typeof mlx.bits === "number" ? { bits: mlx.bits, groupSize: typeof mlx.group_size === "number" ? mlx.group_size : 64 } : null,
  };
}

/** Which container a config-carrying repository is. */
export function containerOf(cfg: HfConfig | null, has: Set<string>, tags: string[]): Container {
  if (has.has("genai_config.json")) return "onnx";
  if (has.has("openvino_model.xml") || has.has("openvino_language_model.xml")) return "openvino";
  if (has.has("mlc-chat-config.json")) return "mlc";
  if (cfg?.quantMethod === "exl3") return "exl3";
  if (cfg?.quantMethod === "exl2" || has.has("measurement.json")) return "exl2";
  if (cfg?.mlxQuant || tags.includes("mlx")) return "mlx";
  return "safetensors";
}

const DTYPE_BITS: Record<string, number> = { float32: 32, float16: 16, bfloat16: 16, float8_e4m3fn: 8, fp8: 8 };

/** Parameter split from shapes (attention, gated FFN, experts, embeddings), all numbers in parameters. */
function paramSplit(c: HfConfig, kv: KvLayer[]) {
  const e = c.hidden ?? 0, layers = c.layers ?? 0, heads = c.heads ?? 0, kvh = c.kvHeads ?? heads, hd = c.headDim ?? 0;
  const ff = c.ff ?? 4 * e, nExp = c.nExperts ?? 0, expFf = c.moeFf ?? ff, vocab = c.vocab ?? 0;
  const dense: number[] = [], experts: number[] = [];
  for (let il = 0; il < layers; il += 1) {
    const attn = kv[il]?.elems === 0 ? 4 * e * e : e * heads * hd + 2 * e * kvh * hd + heads * hd * e;
    if (nExp > 1) { dense.push(attn + 3 * e * expFf * (c.sharedExperts ?? 0) + e * nExp); experts.push(nExp * 3 * e * expFf); }
    else { dense.push(attn + 3 * e * ff); experts.push(0); }
  }
  const tied = c.tied ?? false;
  return { embed: vocab * e, output: tied ? 0 : vocab * e, tied, dense, experts };
}

export function profileFromConfig(cfg: HfConfig, container: Container, files: FileRef[], label: string, paramsHint: number | null): ModelProfile {
  const notes: Note[] = [{ code: "shape_from_config" }];
  const match = ggufArchForHf(cfg.modelType, cfg.architectures);
  const arch = match?.arch ?? null;
  const traits = archTraits(arch);
  const layers = cfg.layers ?? 0;
  if (!layers) notes.push({ code: "no_layer_count" });
  const kv: KvLayer[] = [];
  for (let il = 0; il < layers; il += 1) {
    const kind = cfg.layerTypes[il] ?? "full_attention";
    const linear = /linear|mamba|ssm|recurrent|conv/.test(kind) || traits.recurrent;
    const sliding = kind.startsWith("sliding");
    const elems = linear ? 0 : cfg.kvLoraRank ? cfg.kvLoraRank + (cfg.qkRopeDim ?? 0) : (cfg.kvHeads ?? cfg.heads ?? 0) * (cfg.headDim ?? 0) * 2;
    kv.push({ elems, window: sliding ? cfg.slidingWindow : null });
  }
  if (traits.hybrid && !cfg.layerTypes.length) notes.push({ code: "hybrid_kv_unknown", params: { arch: arch ?? cfg.modelType ?? "" } });
  if (cfg.kvLoraRank) notes.push({ code: "mla_latent" });
  const split = paramSplit(cfg, kv);
  const shapeParams = split.embed + split.output + split.dense.reduce((a, b) => a + b, 0) + split.experts.reduce((a, b) => a + b, 0);
  const total = files.reduce((a, f) => a + f.bytes, 0);
  const params = paramsHint && paramsHint > shapeParams * 0.5 && !cfg.quantMethod ? paramsHint : shapeParams || paramsHint || null;
  const bpp = shapeParams > 0 ? total / shapeParams : 0;
  const weights: WeightSplit = {
    total, ramOnly: Math.round(split.embed * bpp), nonLayerGpu: Math.round((split.tied ? split.embed : split.output) * bpp),
    dense: split.dense.map((p) => Math.round(p * bpp)), experts: split.experts.map((p) => Math.round(p * bpp)), basis: "synthetic",
  };
  const expertParams = split.experts.reduce((a, b) => a + b, 0);
  const active = cfg.nExperts && cfg.nExperts > 1 && params ? Math.round(params - expertParams * (1 - (cfg.expertsPerToken ?? 0) / cfg.nExperts)) : params;
  const bits = cfg.mlxQuant?.bits ?? cfg.quantBits ?? (cfg.dtype ? DTYPE_BITS[cfg.dtype.toLowerCase()] ?? null : null);
  const fileBpw = params ? (total * 8) / params : null;
  return {
    container, arch, hfModelType: cfg.modelType, kind: arch ? modelKind(arch) : "chat", label,
    quant: { label: cfg.mlxQuant ? `${cfg.mlxQuant.bits}bit` : cfg.quantMethod ? `${cfg.quantMethod}${cfg.quantBits ? `-${cfg.quantBits}bit` : ""}` : (cfg.dtype ?? null), bpw: fileBpw ?? bits, method: cfg.quantMethod ?? cfg.dtype, tensorTypes: {} },
    params: { total: params, active }, nLayer: layers, nEmbd: cfg.hidden ?? 0, nHead: cfg.heads ?? 0,
    nFf: Math.max(cfg.ff ?? 0, (cfg.moeFf ?? 0) * (cfg.expertsPerToken ?? 0)), nVocab: cfg.vocab, ctxTrain: cfg.maxPos, kv, stateBytes: 0,
    experts: cfg.nExperts && cfg.nExperts > 1 ? { count: cfg.nExperts, used: cfg.expertsPerToken ?? 0, shared: cfg.sharedExperts ?? 0 } : null,
    weights, extras: [], unknownTypes: [], multimodal: cfg.multimodal, dtype: cfg.dtype, files, notes,
  };
}

/** A native engine pack whose structure is not public: only its size is known. */
export function profileFromPack(container: "strata" | "basalt", files: FileRef[], label: string): ModelProfile {
  const total = files.reduce((a, f) => a + f.bytes, 0);
  return {
    container, arch: null, hfModelType: null, kind: "chat", label, quant: { label: container, bpw: null, method: null, tensorTypes: {} },
    params: { total: null, active: null }, nLayer: 0, nEmbd: 0, nHead: 0, nFf: 0, nVocab: null, ctxTrain: null, kv: [], stateBytes: 0, experts: null,
    weights: { total, ramOnly: 0, nonLayerGpu: 0, dense: [], experts: [], basis: "files" }, extras: [], unknownTypes: [], multimodal: false, dtype: null, files,
    notes: [{ code: "pack_structure_unknown", params: { container } }],
  };
}
