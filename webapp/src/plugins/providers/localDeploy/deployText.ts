import { getLocale, t, tf } from "../../../i18n";
import type { FitHardware, FitPlacement } from "../modelFit/modelFitApi";
import { fitBytes, fitTokens, SPEED_LABEL } from "../modelFit/modelFitText";
export { listText } from "../modelFit/modelFitText";
import type { DeployPick, DeployRole } from "./localDeployApi";

export const ROLE: Record<DeployRole, { mark: string; label: string; hint: string }> = {
  recommended: { mark: "α", label: "推荐", hint: "速度够用、质量最好的一个" },
  faster: { mark: "β", label: "更快", hint: "少读一半以上，或者整个放进显卡" },
  stronger: { mark: "γ", label: "更强", hint: "回答更好，但要等得久一些" },
  more: { mark: "·", label: "也能跑", hint: "" },
  custom: { mark: "ψ", label: "自选", hint: "" },
};

/** Where the model sits, as one plain sentence. */
export function placementSentence(p: Pick<DeployPick, "plan" | "moe">, unified: boolean): string {
  const at: FitPlacement = p.plan.placement;
  switch (at.mode) {
    case "full_gpu": return t("整个模型都在显卡里");
    case "unified": return t("整个模型都在统一内存的显卡部分");
    case "expert_offload": return t("常用部分在显卡，专家放在内存里按需读取");
    case "layer_offload": return tf("{0}/{1} 层在显卡，其余在内存", [at.gpuLayers ?? 0, at.totalLayers ?? 0]);
    case "cpu_only": return t("全部在内存里，由处理器计算");
    case "ssd_paging": return unified ? t("超出显卡能用的统一内存，会很慢") : t("要从硬盘换页，会非常慢");
    default: return "";
  }
}

export function clauses(items: readonly (string | null)[]): string { return items.filter(Boolean).join(getLocale() === "en" ? "; " : "，"); }

export function speedText(p: Pick<DeployPick, "plan">): string { const s = t(SPEED_LABEL[p.plan.speed]); return getLocale() === "en" ? s.toLowerCase() : s; }

export function paramsText(n: number | null): string {
  if (!n) return "—";
  return n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${(n / 1e6).toFixed(0)}M`;
}

/** The computer in one line: its card(s), video memory and RAM. */
export function hardwareLine(hw: FitHardware): string {
  const cards = hw.gpus.filter((g) => !g.integrated);
  const memory = hw.ramBytes ? tf(hw.unifiedMemory ? "统一内存 {0}" : "内存 {0}", [fitBytes(hw.ramBytes)]) : null;
  if (cards.length) return [cards.map((g) => `${g.name}${g.vramBytes ? ` ${fitBytes(g.vramBytes)}` : ""}`).join(" + "), memory].filter(Boolean).join(" · ");
  return [hw.gpus[0]?.name ?? t("没有独立显卡"), memory].filter(Boolean).join(" · ");
}

/** What the plan may fill: usable video memory (or the GPU part of unified memory) and usable RAM. */
export function capacityOf(p: Pick<DeployPick, "plan">, hw: FitHardware): { vram: number; ram: number } {
  return hw.unifiedMemory && p.plan.placement.mode !== "cpu_only" ? { vram: p.plan.usableVram, ram: 0 } : { vram: p.plan.usableVram, ram: p.plan.usableRam };
}

export function pickSummary(p: DeployPick): string {
  return [p.quant, speedText(p), tf("上下文 {0}", [fitTokens(p.plan.ctx)]), tf("下载 {0}", [fitBytes(p.downloadBytes)])].join(" · ");
}

export const CAPABILITY_BASIS: Record<DeployPick["quality"]["capabilityBasis"], string> = {
  third_party: "第三方榜单", derived: "按共有跑分换算", interpolated: "按 AA Progress Index 换算",
};

export interface InstallHint { command: string | null; url: string }
/** How to get an engine. Commands are the ones the projects document; the rest is a download page. */
export function installHint(engine: string, os: string, doc: string | null): InstallHint | null {
  switch (engine) {
    case "llama_cpp": return { command: os === "windows" ? "winget install llama.cpp" : "brew install llama.cpp", url: "https://github.com/ggml-org/llama.cpp/releases" };
    case "ollama": return { command: null, url: "https://ollama.com/download" };
    case "lm_studio": return { command: null, url: "https://lmstudio.ai/download" };
    default: return doc ? { command: null, url: doc } : null;
  }
}

/** Output limit for a saved profile: an eighth of the window, 2K to 8K (thinking models need more than the 1K default). */
export function outputTokens(ctx: number): number { return Math.min(8192, Math.max(2048, Math.floor(ctx / 8))); }

/** The served model that is this file: the exact name, else one that names the repository or the file. */
export function matchServed(models: readonly string[], pick: Pick<DeployPick, "repo" | "quant" | "variant">, modelName: string): string | null {
  if (!models.length) return null;
  const low = (s: string) => s.toLowerCase();
  const name = low(pick.repo.split("/").pop() ?? "").replace(/-gguf$/u, ""), file = low(pick.variant.split("/").pop() ?? "");
  return models.find((m) => low(m) === low(modelName)) ?? models.find((m) => low(m).includes(name) && low(m).includes(low(pick.quant)))
    ?? models.find((m) => low(m).endsWith(file)) ?? models.find((m) => low(m).includes(name)) ?? (models.length === 1 ? models[0]! : null);
}

const LAST_KEY = "xueness.local-deploy.last";
export type LastScan = { at: string; hardware: string; title: string | null; detail: string | null };

/** What the start page shows about the last scan of this computer (kept in this browser only). */
export function readLastScan(): LastScan | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? "null") as LastScan | null;
    return v && typeof v.hardware === "string" && typeof v.at === "string" ? v : null;
  } catch { return null; }
}
export function writeLastScan(v: LastScan): void { try { window.localStorage.setItem(LAST_KEY, JSON.stringify(v)); } catch { /* private window */ } }
