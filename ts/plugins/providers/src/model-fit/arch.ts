/**
 * Architecture facts: which `general.architecture` values the pinned llama.cpp loads, which model
 * kind each is, and how a Hugging Face `model_type` maps onto one. Lists after Plinth's
 * `plinth-hub/src/compat.rs` and `estimate.rs` (Apache-2.0); the architecture table is generated
 * data (see `data/llama-archs.json`).
 */
import archTable from "./data/llama-archs.json" with { type: "json" };
import type { ModelKind } from "./types.ts";

export const LLAMA_CPP_TAG: string = archTable.llama_cpp_tag;
const ARCHS = new Set<string>(archTable.archs);
const RECURRENT = new Set<string>(archTable.traits.recurrent);
const HYBRID = new Set<string>(archTable.traits.hybrid);
const DIFFUSION = new Set<string>(archTable.traits.diffusion);

const EMBEDDING = new Set(["bert", "modern-bert", "nomic-bert", "nomic-bert-moe", "neo-bert", "jina-bert-v2", "jina-bert-v3", "eurobert", "gemma-embedding", "gemma-embedding2", "llama-embed", "t5encoder"]);
const AUDIO = new Set(["wavtokenizer-dec", "qwen3tts", "pockettts", "moshi", "zonos3", "kokoro", "tiny-voca"]);
const DRAFT = new Set(["eagle3", "dflash", "gemma4-assistant"]);
const OTHER = new Set(["t5", "clip", "(unknown)"]);

/** Layers that attend to a sliding window when the header has no pattern key: layer `il` slides when `il % p < p - 1`. */
export const SWA_PATTERNS: Record<string, number> = { gemma2: 2, gemma3: 6, cohere2: 4, "gpt-oss": 2, gemma3n: 5 };

/** Architectures whose llama.cpp compute buffer also holds f32 logits of the micro-batch. */
export const LOGITS_IN_COMPUTE = new Set(["qwen4exp"]);

export interface ArchTraits { known: boolean; recurrent: boolean; hybrid: boolean; diffusion: boolean }

export function archTraits(arch: string | null): ArchTraits {
  const a = arch ?? "";
  return { known: ARCHS.has(a) && a !== "(unknown)", recurrent: RECURRENT.has(a), hybrid: HYBRID.has(a), diffusion: DIFFUSION.has(a) };
}

export function modelKind(arch: string | null): ModelKind {
  const a = arch ?? "";
  if (DIFFUSION.has(a)) return "diffusion";
  if (EMBEDDING.has(a)) return "embedding";
  if (AUDIO.has(a)) return "audio";
  if (DRAFT.has(a)) return "draft-head";
  if (OTHER.has(a)) return "other";
  return "chat";
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const NORMALISED = new Map([...ARCHS].map((a) => [norm(a), a]));
const ALIASES: Record<string, string> = {
  mistral: "llama", mixtral: "llama", deepseekv2: "deepseek2", deepseekv3: "deepseek2", cohere: "command-r",
  gemma3text: "gemma3", llama4text: "llama4", qwen2moe: "qwen2moe", gptneox: "gptneox", phimoe: "phimoe", qwen4moe: "qwen4exp",
};

/** The GGUF architecture a transformers config would convert to, or null when the pinned llama.cpp has none. */
export function ggufArchForHf(modelType: string | null, architectures: readonly string[]): { arch: string; exact: boolean } | null {
  const candidates = [modelType, ...architectures.map((a) => a.split("For")[0] ?? a)].filter((x): x is string => !!x).map(norm);
  for (const c of candidates) { const real = NORMALISED.get(c); if (real) return { arch: real, exact: true }; }
  for (const c of candidates) { const to = ALIASES[c]; if (to && ARCHS.has(to)) return { arch: to, exact: false }; }
  return null;
}

/** Native low-bit formats (ternary / 1-bit trained models): no post-quantisation quality penalty applies. */
export const NATIVE_LOW_BIT = /^(TQ1_0|TQ2_0|PTQ1_0|PQ2_0|I2_S|TL1|TL2)$/i;
