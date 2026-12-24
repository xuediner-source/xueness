import { get, post } from "../../../xuenessBridge";

/** providers.model_fit: shapes returned by /api/providers/model-fit (see the backend's model-fit/types.ts). */
export type FitNote = { code: string; params?: Record<string, string | number> };
export type FitParts = { weights: number; kv: number; compute: number; fixed: number };
export type FitSpeed = "fast" | "medium" | "slow" | "very_slow";
export type FitStatus = "runnable" | "runnable_with_offload" | "runnable_slow" | "needs_conversion" | "not_estimated" | "unsupported";

export type FitGpu = {
  vendor: string; name: string; vramBytes: number | null; freeVramBytes: number | null;
  driver: string | null; computeCap: string | null; klass: string; integrated: boolean; source: string;
};

export type FitHardware = {
  id: string; label: string; kind: "local" | "preset" | "manual"; os: string; arch: string;
  gpus: FitGpu[]; ramBytes: number | null; freeRamBytes: number | null; unifiedMemory: boolean; gpuPoolBytes: number | null;
  cpu: { name: string | null; cores: number | null; isa: string[]; isaKnown: boolean };
  disk: { freeBytes: number | null; kind: string }; npus: { vendor: string; name: string }[];
  basis: string; notes: FitNote[];
};

export type FitPlacement = {
  mode: string; gpuLayers?: number; cpuMoeLayers?: number; totalLayers?: number;
  cachedExperts?: number; totalExperts?: number; peerExperts?: number; concurrency?: number; gpus?: number;
};

export type FitPlan = {
  ctx: number; kvType: string; placement: FitPlacement; vram: FitParts; ram: FitParts;
  vramTotal: number; ramTotal: number; diskBytes: number; usableVram: number; usableRam: number;
  fits: boolean; tight: boolean; speed: FitSpeed;
  basis: { weights: string; kv: string; overhead: string }; notes: FitNote[];
};

export type FitLaunch = { kind: "command" | "env" | "config" | "doc"; lines: string[]; doc: string | null };

export type FitEngineResult = {
  engine: string; status: FitStatus; causes: (FitNote & { cause: string })[]; warnings: FitNote[];
  plan: FitPlan | null; maxCtx: number | null; verified: boolean; launch: FitLaunch | null;
};

export type FitProfile = {
  container: string; arch: string | null; hfModelType: string | null; kind: string; label: string;
  quant: { label: string | null; bpw: number | null; method: string | null };
  params: { total: number | null; active: number | null };
  nLayer: number; ctxTrain: number | null; experts: { count: number; used: number; shared: number } | null;
  weights: { total: number; basis: string }; multimodal: boolean; notes: FitNote[];
};

export type FitInspection = {
  source: { kind: "hf"; repo: string; revision: string | null; endpoint: string } | { kind: "local"; path: string };
  gated: boolean; profiles: FitProfile[]; referenceKey: string | null; derivatives: string[]; cached?: boolean;
  bytesRead: number; requests: number; notes: FitNote[];
};

export type FitRetentionBasis = "measured" | "vendor_estimate" | "estimate" | "unknown";
/** capability (third-party scale, or bridged from model cards) × the share this quantisation keeps. */
export type FitPickQuality = {
  model: string | null; label: string | null;
  capability: number | null; capabilityBasis: "third_party" | "derived" | "interpolated" | null;
  retention: number | null; retentionBasis: FitRetentionBasis;
  score: number | null; codingDrop: number | null;
};
export type FitPick = { variant: string; engine: string; score: number; alsoWith: string[]; reasons: string[]; quality?: FitPickQuality };
export type FitVariantSummary = { variant: string; bpw: number | null; bytes: number; best: { engine: string; status: FitStatus; speed: FitSpeed | null } | null; runnableEngines: number; retention?: number | null; retentionBasis?: FitRetentionBasis };
export type FitGoal = "quality" | "speed" | "long_context" | "serving";

export type FitEvaluation = {
  inspection: FitInspection;
  hardware: FitHardware;
  results: { variant: string; results: FitEngineResult[] }[];
  recommendation: { goal: FitGoal; top: FitPick[]; variants: FitVariantSummary[]; suggestedVariant: string | null };
};

export type FitEngineInfo = {
  id: string; name: string; group: string; status: string; confidence: "high" | "medium" | "low"; solver: string;
  os: string[]; containers: string[]; sources: { url: string; checkedAt: string | null; kind: string }[];
  notes: { zh: string; en: string }[]; measured: boolean; overheadSource: string;
};

export type FitContext = {
  hardware: FitHardware;
  presets: { id: string; label: string; labelEn: string; group: string; note: string | null; noteEn: string | null }[];
  engines: FitEngineInfo[];
  checkedAt: string;
};

export type FitHardwareChoice =
  | { kind: "local" }
  | { kind: "preset"; id: string; ramGiB?: number }
  | { kind: "manual"; vendor: string; vramGiB: number[]; ramGiB: number; computeCap?: string; os?: string; unified?: boolean };

export type FitRequest = {
  source: { kind: "hf"; repo: string; file?: string } | { kind: "local"; path: string };
  hardware: FitHardwareChoice;
  goal: FitGoal;
  ctx?: number;
  parallel?: number;
  useMirror?: boolean;
  /** Used for this request only, sent to huggingface.co only, never stored. */
  token?: string;
};

/** GET /api/providers/model-fit: this machine (probed, cached briefly), presets and the engine catalog. */
export function loadModelFitContext(refresh = false, signal?: AbortSignal): Promise<FitContext> {
  return get<FitContext>(`/api/providers/model-fit${refresh ? "?refresh=1" : ""}`, signal);
}

/** POST /api/providers/model-fit/evaluate: read headers only, then judge every engine. */
export function evaluateModelFit(body: FitRequest): Promise<FitEvaluation> {
  return post<FitEvaluation>("/api/providers/model-fit/evaluate", body);
}
