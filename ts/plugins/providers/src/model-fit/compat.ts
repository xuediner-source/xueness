/**
 * Can an engine read this model on this machine at all? File format, quantisation type, model
 * family, architecture, model kind, operating system, card and driver. Memory comes after, in the
 * solvers. The verdict causes follow Plinth's `plinth-hub/src/compat.rs` (Apache-2.0).
 */
import { archTraits, ggufArchForHf } from "./arch.ts";
import { ENGINES, familyReads } from "./catalog.ts";
import { primaryGpus, sharedGpuPool } from "./hardware.ts";
import type { Cause, EngineProfile, GpuInfo, Hardware, ModelProfile, Note } from "./types.ts";

export type Accel = "gpu" | "unified" | "cpu";

export interface Compat {
  status: "runnable" | "needs_conversion" | "unsupported";
  accel: Accel;
  gpus: GpuInfo[];
  causes: Array<Note & { cause: Cause }>;
  warnings: Note[];
}

/** safetensors quantisations that cannot become a GGUF (llama.cpp's converter reads plain weights). */
const PREQUANTISED = new Set(["gptq", "awq", "bitsandbytes", "hqq", "aqlm", "eetq", "quanto", "marlin", "exl2", "exl3", "gptq_marlin", "awq_marlin"]);
const DTYPES = new Set(["float16", "bfloat16", "float32", "fp16", "bf16", "fp32", "auto"]);

/** Quantisation labels of a profile: the variant label and the tensor types it uses. */
export function quantLabels(p: ModelProfile): string[] {
  const labels = new Set<string>();
  if (p.quant.label) labels.add(p.quant.label.replace(/^UD-/i, "").toUpperCase());
  for (const t of Object.keys(p.quant.tensorTypes)) labels.add(t.toUpperCase());
  return [...labels];
}

/** Engines whose exclusive patterns claim one of the profile's labels. */
export function exclusiveOwners(p: ModelProfile): { owners: string[]; label: string } | null {
  for (const label of quantLabels(p)) {
    const owners = ENGINES.filter((e) => e.exclusiveQuants?.some((re) => new RegExp(re, "i").test(label))).map((e) => e.id);
    if (owners.length) return { owners, label };
  }
  return null;
}

const ccOf = (g: GpuInfo | undefined): number | null => g?.computeCap ? Number.parseFloat(g.computeCap) : null;
const driverMajor = (g: GpuInfo | undefined): number | null => { const m = /^(\d{3,})\./.exec(g?.driver ?? ""); return m ? Number(m[1]) : null; };

function accelFor(engine: EngineProfile, hw: Hardware, out: Compat): void {
  const gpus = primaryGpus(hw);
  const lead = gpus[0];
  const pool = sharedGpuPool(hw);
  const shared = !lead && pool > 0 ? hw.gpus.find((g) => g.integrated) : undefined;
  const target = lead ?? shared;
  if (target) {
    const rows = engine.accelerators.filter((a) => a.vendor === target.vendor && (!a.classes || a.classes.includes(target.klass)));
    const cc = ccOf(target);
    const ok = rows.find((a) => (a.minCc === undefined || cc === null || cc >= a.minCc) && (!a.classes || a.classes.includes(target.klass)));
    if (ok) {
      out.accel = lead ? "gpu" : "unified"; out.gpus = lead ? gpus : [target];
      if (ok.experimental) out.warnings.push({ code: "accel_experimental", params: { gpu: target.name } });
      if (ok.minCc !== undefined && cc === null && target.vendor === "nvidia") out.warnings.push({ code: "cc_unknown", params: { min: ok.minCc } });
      return;
    }
    const why: Note = rows.length && cc !== null ? { code: "cc_too_low", params: { gpu: target.name, cc, min: rows[0]?.minCc ?? 0 } } : { code: "accel_unsupported", params: { gpu: target.name, engine: engine.name } };
    if (engine.accelerators.some((a) => a.vendor === "cpu")) { out.accel = "cpu"; out.gpus = []; out.warnings.push({ ...why, code: `${why.code}_cpu_fallback` }); return; }
    out.causes.push({ ...why, cause: "accelerator" });
    return;
  }
  if (engine.accelerators.some((a) => a.vendor === "cpu")) { out.accel = "cpu"; out.gpus = []; return; }
  out.causes.push({ code: "needs_gpu", params: { engine: engine.name }, cause: "accelerator" });
}

function formatCheck(engine: EngineProfile, p: ModelProfile, hw: Hardware, out: Compat): void {
  const c = p.container;
  if (engine.containers.includes(c)) {
    if (engine.id === "vllm" && c === "gguf") out.warnings.push({ code: "gguf_experimental" });
    if (c === "mlx" && engine.id === "lm_studio" && hw.os !== "macos" && hw.os !== "unknown") out.causes.push({ code: "mlx_needs_mac", cause: "os" });
    return;
  }
  if (engine.convertFrom?.includes(c)) {
    if (c === "safetensors" && engine.containers.includes("gguf")) {
      if (p.quant.method && PREQUANTISED.has(p.quant.method)) { out.causes.push({ code: "prequantised_no_gguf", params: { method: p.quant.method }, cause: "quant_type" }); return; }
      if (!p.arch && !ggufArchForHf(p.hfModelType, [])) { out.causes.push({ code: "no_gguf_arch", params: { type: p.hfModelType ?? "?" }, cause: "architecture" }); return; }
    }
    out.status = "needs_conversion";
    out.warnings.push({ code: "convert_needed", params: { from: c, to: engine.containers[0] ?? "" } });
    return;
  }
  out.causes.push({ code: "format_unsupported", params: { container: c, engine: engine.name }, cause: "format" });
}

function quantCheck(engine: EngineProfile, p: ModelProfile, out: Compat): void {
  if (p.container === "gguf") {
    const owned = exclusiveOwners(p);
    if (owned && !owned.owners.includes(engine.id)) {
      out.causes.push({ code: "quant_needs_engine", params: { quant: owned.label, engines: owned.owners.map((id) => ENGINES.find((e) => e.id === id)?.name ?? id).join(", ") }, cause: "quant_type" });
      return;
    }
    if (!owned && p.unknownTypes.length && engine.containers.includes("gguf")) out.warnings.push({ code: "unknown_quant_types", params: { types: p.unknownTypes.join(", ") } });
    const min = engine.quantMinBuild ?? (engine.wraps ? ENGINES.find((e) => e.id === engine.wraps)?.quantMinBuild : undefined);
    for (const label of quantLabels(p)) if (min?.[label]) out.warnings.push({ code: "quant_min_build", params: { quant: label, build: min[label]! } });
  }
  if (p.container === "safetensors" && engine.containers.includes("safetensors")) {
    const m = p.quant.method;
    if (m && !DTYPES.has(m) && engine.quantMethods && !engine.quantMethods.includes(m)) out.causes.push({ code: "quant_method_unsupported", params: { method: m, engine: engine.name }, cause: "quant_type" });
  }
}

function scopeCheck(engine: EngineProfile, p: ModelProfile, out: Compat): void {
  const lowBitMlx = p.container === "mlx" && (p.quant.bpw ?? 16) <= 2.5;
  if (engine.id === "prism_mlx") { if (!lowBitMlx) out.causes.push({ code: "scope_prism_mlx", cause: "engine_scope" }); return; }
  if (engine.id === "mlx_lm" && lowBitMlx) out.warnings.push({ code: "mlx_low_bit_fork" });
  if (engine.scope === "catalog") { out.warnings.push({ code: "catalog_only", params: { engine: engine.name } }); return; }
  if (engine.scope !== "families" || p.container === "strata" || p.container === "basalt") return;
  if (!familyReads(engine.id, p.arch)) out.causes.push({ code: "family_not_listed", params: { arch: p.arch ?? p.hfModelType ?? "?", engine: engine.name }, cause: "engine_scope" });
}

function platformCheck(engine: EngineProfile, p: ModelProfile, hw: Hardware, out: Compat): void {
  if (hw.os !== "unknown" && !engine.os.includes(hw.os)) {
    if (hw.os === "windows" && engine.os.includes("linux") && hw.gpus.some((g) => g.vendor === "nvidia")) out.warnings.push({ code: "needs_wsl2" });
    else out.causes.push({ code: "os_unsupported", params: { os: hw.os, engine: engine.name }, cause: "os" });
  }
  const lead = out.gpus[0];
  const cc = ccOf(lead), driver = driverMajor(lead);
  if (lead?.vendor === "nvidia" && driver !== null && driver < 580) {
    if (engine.id === "polystrata") out.causes.push({ code: "driver_cuda13", params: { driver }, cause: "driver" });
    if (engine.id === "strata") out.warnings.push({ code: "strata_cuda12_package" });
  }
  if (lead?.vendor === "nvidia" && cc !== null && engine.solver === "preallocated-pool") {
    const m = p.quant.method ?? "";
    if ((m === "fp8" || m === "fbgemm_fp8") && cc < 8) out.causes.push({ code: "fp8_needs_cc", params: { cc }, cause: "accelerator" });
    else if ((m === "fp8" || m === "fbgemm_fp8") && cc < 8.9) out.warnings.push({ code: "fp8_weight_only", params: { cc } });
    if ((m === "nvfp4" || m === "modelopt") && cc < 10) out.causes.push({ code: "fp4_needs_blackwell", params: { cc }, cause: "accelerator" });
    if (m === "mxfp4" && cc < 8) out.causes.push({ code: "mxfp4_needs_cc", params: { cc }, cause: "accelerator" });
    if ((m === "awq" || m === "gptq") && cc < 8) out.warnings.push({ code: "slow_quant_kernels", params: { cc } });
    if (/bfloat16|bf16/i.test(p.dtype ?? "") && !m.startsWith("fp") && cc < 8) out.warnings.push({ code: "bf16_as_fp16", params: { cc } });
  }
}

export function checkCompat(engine: EngineProfile, p: ModelProfile, hw: Hardware): Compat {
  const out: Compat = { status: "runnable", accel: "cpu", gpus: [], causes: [], warnings: [] };
  if (p.kind !== "chat") { out.causes.push({ code: "not_chat_model", params: { kind: p.kind }, cause: "model_kind" }); out.status = "unsupported"; return out; }
  formatCheck(engine, p, hw, out);
  if (!out.causes.length) quantCheck(engine, p, out);
  if (!out.causes.length) scopeCheck(engine, p, out);
  if (!out.causes.length) accelFor(engine, hw, out);
  if (!out.causes.length) platformCheck(engine, p, hw, out);
  if (!out.causes.length && p.container === "gguf" && engine.containers.includes("gguf") && engine.scope === "any" && p.arch && !archTraits(p.arch).known) out.warnings.push({ code: "arch_not_in_pinned", params: { arch: p.arch } });
  if (engine.status === "maintenance") out.warnings.push({ code: "engine_maintenance" });
  if (engine.status === "experimental" || engine.status === "preview") out.warnings.push({ code: "engine_preview" });
  if (out.causes.length) out.status = "unsupported";
  return out;
}
