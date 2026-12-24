import { post } from "../../../xuenessBridge";
import type { FitHardware, FitHardwareChoice, FitLaunch, FitNote, FitPlan, FitRetentionBasis, FitSpeed, FitStatus } from "../modelFit/modelFitApi";

/** providers.local_deploy: shapes of /api/providers/model-fit/{starters,detail,detect,refresh}. */
export type DeployRole = "recommended" | "faster" | "stronger" | "more" | "custom";
export type DeployEngine = { engine: string; name: string; status: FitStatus; endpoint: string | null; modelName: string; launch: FitLaunch | null; warnings: FitNote[] };

export type DeployPick = {
  id: string; role: DeployRole; repo: string; license: string | null; model: string; title: string; variant: string; quant: string;
  downloadBytes: number; params: { total: number | null; active: number | null }; moe: boolean; vision: boolean; status: FitStatus;
  plan: FitPlan;
  /** Weight bytes read per token, and the same with system RAM weighted: relative, not a rate. */
  bytesPerToken: number; cost: number;
  quality: { capability: number; capabilityBasis: "third_party" | "derived" | "interpolated"; retention: number; retentionBasis: FitRetentionBasis; score: number; codingDrop: number | null };
  engines: DeployEngine[]; notes: FitNote[];
};

export type MissedModel = { model: string; title: string; repo: string; needBytes: number; why: "memory" | "slow" };

export type DeployResult = {
  hardware: FitHardware;
  catalog: { generatedAt: string; refreshedAt: string | null; models: number; files: number; llamaCpp: string };
  picks: DeployPick[]; more: DeployPick[]; outOfReach: MissedModel[]; waiting: (MissedModel & { arch: string })[]; notes: FitNote[];
};

export type VariantRow = { variant: string; quant: string; bytes: number; retention: number; retentionBasis: FitRetentionBasis; fits: boolean; speed: FitSpeed | null; ctx: number | null; best: boolean };
export type ContextRow = { ctx: number; fits: boolean; tight: boolean; speed: FitSpeed | null; vramBytes: number; ramBytes: number };
/** `plan` without `pick`: what a file that does not fit would have needed. */
export type DeployDetail = { pick: DeployPick | null; plan: FitPlan | null; variants: VariantRow[]; contexts: ContextRow[]; causes: FitNote[] };

export type DetectedEngine = { engine: string; name: string; port: number; installed: boolean; running: boolean; models: string[] };
export type RefreshSummary = { checked: number; changed: number; removed: string[]; failed: string[]; refreshedAt?: string };

const BASE = "/api/providers/model-fit";

export function loadStarters(hardware: FitHardwareChoice, rescan = false, signal?: AbortSignal): Promise<DeployResult> {
  return post<DeployResult>(`${BASE}/starters`, { hardware, ...(rescan ? { rescan: true } : {}) }, signal);
}

export function loadDetail(ask: { hardware: FitHardwareChoice; repo: string; variant: string; ctx?: number }, signal?: AbortSignal): Promise<DeployDetail> {
  return post<DeployDetail>(`${BASE}/detail`, ask, signal);
}

export async function detectEngines(signal?: AbortSignal): Promise<DetectedEngine[]> {
  return (await post<{ engines: DetectedEngine[] }>(`${BASE}/detect`, {}, signal)).engines ?? [];
}

export function refreshCatalog(useMirror: boolean): Promise<RefreshSummary> {
  return post<RefreshSummary>(`${BASE}/refresh`, { useMirror });
}
