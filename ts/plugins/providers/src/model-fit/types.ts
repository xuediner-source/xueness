/**
 * Model fit check (`providers.model_fit`): shared shapes.
 *
 * Every number the check shows carries where it came from. A message is a stable code with
 * parameters; the interface words it in the reader's language.
 */

/** Where a number came from. */
export type Basis = "exact" | "estimate" | "vendor" | "measured" | "unknown";

/** A user-facing statement: stable code plus values for the interface to format. */
export interface Note { code: string; params?: Record<string, string | number> }

export type ModelKind = "chat" | "embedding" | "diffusion" | "audio" | "draft-head" | "other";

/** The container a model's weights come in. */
export type Container = "gguf" | "safetensors" | "mlx" | "exl2" | "exl3" | "onnx" | "openvino" | "mlc" | "strata" | "basalt";

/** One layer's KV cache: K+V elements per token, and the attention window when the layer slides. */
export interface KvLayer { elems: number; window: number | null }

/** How the weight bytes divide between places (llama.cpp's view, which the offload solvers share). */
export interface WeightSplit {
  total: number;
  /** Input embeddings and per-layer embedding tables: llama.cpp keeps them in system RAM. */
  ramOnly: number;
  /** Output head and norms (plus a second embedding copy when the output is tied). */
  nonLayerGpu: number;
  dense: number[];
  experts: number[];
  basis: "all-tensors" | "first-shard-scaled" | "synthetic" | "files";
}

export interface ExtraModel {
  kind: "mmproj" | "draft" | "mtp";
  label: string;
  weights: number;
  kv: KvLayer[];
  computeFixed: number;
}

export interface FileRef { path: string; bytes: number; sha256?: string | null }

export interface ModelProfile {
  container: Container;
  /** llama.cpp architecture name when known (GGUF, or a config.json mapped to one). */
  arch: string | null;
  hfModelType: string | null;
  kind: ModelKind;
  label: string;
  quant: {
    label: string | null;
    /** Bits per weight of the whole file set: file bytes × 8 / parameters. */
    bpw: number | null;
    /** safetensors quantisation method (awq, gptq, fp8, ...) or the dtype for unquantised weights. */
    method: string | null;
    /** ggml tensor type name → bytes. */
    tensorTypes: Record<string, number>;
  };
  params: { total: number | null; active: number | null };
  nLayer: number;
  nEmbd: number;
  nHead: number;
  nFf: number;
  nVocab: number | null;
  ctxTrain: number | null;
  kv: KvLayer[];
  /** Fixed recurrent / linear-attention state bytes (all layers). */
  stateBytes: number;
  experts: { count: number; used: number; shared: number } | null;
  weights: WeightSplit;
  extras: ExtraModel[];
  /** ggml types this table does not know (sized from tensor offsets). */
  unknownTypes: string[];
  multimodal: boolean;
  dtype: string | null;
  files: FileRef[];
  notes: Note[];
}

export type GpuVendor = "nvidia" | "amd" | "intel" | "apple" | "qualcomm" | "other";

export interface GpuInfo {
  vendor: GpuVendor;
  name: string;
  vramBytes: number | null;
  freeVramBytes: number | null;
  driver: string | null;
  /** NVIDIA compute capability such as "8.9". */
  computeCap: string | null;
  /** Card class used by engine gates (blackwell, ada, rdna3, arc-bmg, apple-m, ...). */
  klass: string;
  integrated: boolean;
  source: string;
}

export interface Hardware {
  id: string;
  label: string;
  kind: "local" | "preset" | "manual";
  os: "windows" | "linux" | "macos" | "android" | "unknown";
  arch: "x64" | "arm64" | "other";
  gpus: GpuInfo[];
  ramBytes: number | null;
  freeRamBytes: number | null;
  /** Apple silicon and similar: one pool shared by CPU and GPU. */
  unifiedMemory: boolean;
  /** GPU-usable share of unified memory, when known. */
  gpuPoolBytes: number | null;
  cpu: { name: string | null; cores: number | null; isa: string[]; isaKnown: boolean };
  disk: { freeBytes: number | null; kind: "nvme" | "ssd" | "hdd" | "unknown" };
  npus: { vendor: string; name: string }[];
  basis: Basis;
  notes: Note[];
}

export type Solver = "layer-offload" | "expert-cache-tiered" | "peer-expert" | "cpu-experts" | "preallocated-pool" | "unified-memory" | "npu-compiled" | "cpu-only";

export interface Overhead {
  gpuContextMiB: number;
  hostFixedMiB: number;
  ubatch: number;
  computePerEmbd: number;
  computePerFf: number;
  hostComputePerEmbd: number;
  measured: boolean;
  source: string;
}

/** `checkedAt` is null for facts taken from prior knowledge and not re-read yet. */
export interface EngineSource { url: string; checkedAt: string | null; kind: "official" | "model-card" | "third-party" | "reference" | "knowledge" }

export interface EngineProfile {
  id: string;
  name: string;
  group: "gguf" | "moe-hybrid" | "gpu-serving" | "unified" | "npu" | "cpu";
  status: "stable" | "preview" | "experimental" | "maintenance";
  confidence: "high" | "medium" | "low";
  solver: Solver;
  /** Engine this one is a wrapper of (memory follows the wrapped engine). */
  wraps?: string;
  sources: EngineSource[];
  os: string[];
  accelerators: Array<{ vendor: GpuVendor | "cpu"; minCc?: number; maxCc?: number; classes?: string[]; experimental?: boolean }>;
  containers: Container[];
  /** Containers accepted only after a conversion step. */
  convertFrom?: Container[];
  /** safetensors quantisation methods the engine loads. */
  quantMethods?: string[];
  /** Regular expressions of ggml quant labels only this engine (or its fork family) reads. */
  exclusiveQuants?: string[];
  /** Quant labels that need at least this build (warning: the installed build is not known). */
  quantMinBuild?: Record<string, string>;
  scope: "any" | "families" | "catalog";
  kvTypes: Array<{ id: string; bytes: number; needs?: string }>;
  defaultKv: string;
  overhead: Overhead;
  prealloc?: { mode: "pool_fraction" | "free_fraction" | "exact"; fraction: number; activationTokens: number; graphMiB: number };
  tiered?: { ramReserveGiB: number; minVramGiB: number; comfortableVramGiB: number; gpuKvMaxCtx: number };
  maxGpus?: number;
  port?: number;
  launch?: string;
  notes?: Array<{ zh: string; en: string }>;
}

/** `not_estimated`: the engine reads the files but their structure is unknown, so memory is not estimated. */
export type FitStatus = "runnable" | "runnable_with_offload" | "runnable_slow" | "needs_conversion" | "not_estimated" | "unsupported";
export type Cause = "format" | "quant_type" | "engine_version" | "architecture" | "model_kind" | "accelerator" | "driver" | "os" | "engine_scope" | "files" | "hardware" | "estimate_unavailable";

export interface Parts { weights: number; kv: number; compute: number; fixed: number }

export type PlacementMode = "full_gpu" | "expert_offload" | "layer_offload" | "cpu_only" | "expert_cache" | "peer_expert" | "prealloc" | "unified" | "npu" | "ssd_paging";

export interface Placement {
  mode: PlacementMode;
  gpuLayers?: number;
  cpuMoeLayers?: number;
  totalLayers?: number;
  cachedExperts?: number;
  totalExperts?: number;
  peerExperts?: number;
  concurrency?: number;
  gpus?: number;
}

export type SpeedClass = "fast" | "medium" | "slow" | "very_slow";

export interface Plan {
  ctx: number;
  kvType: string;
  placement: Placement;
  vram: Parts;
  ram: Parts;
  vramTotal: number;
  ramTotal: number;
  diskBytes: number;
  usableVram: number;
  usableRam: number;
  fits: boolean;
  tight: boolean;
  speed: SpeedClass;
  basis: { weights: Basis; kv: Basis; overhead: Basis };
  notes: Note[];
}

export interface EngineResult {
  engine: string;
  status: FitStatus;
  causes: Array<Note & { cause: Cause }>;
  warnings: Note[];
  plan: Plan | null;
  /** Longest context that keeps the plan's placement class (null when nothing fits). */
  maxCtx: number | null;
  verified: boolean;
  launch: LaunchHint | null;
}

export interface LaunchHint { kind: "command" | "env" | "config" | "doc"; lines: string[]; doc: string | null }

export type Goal = "quality" | "speed" | "long_context" | "serving";

export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;
