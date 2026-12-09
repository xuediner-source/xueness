/**
 * Start commands for the engines whose command line is well known. Every other engine gets a link
 * to its documentation: no flag here is guessed.
 */
import { basename, dirname, join } from "node:path";
import type { EngineProfile, LaunchHint, ModelProfile, Plan } from "./types.ts";

export type LaunchSource = { kind: "hf"; repo: string } | { kind: "local"; path: string };

const q = (s: string): string => (/[\s"'$`]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
const doc = (e: EngineProfile): LaunchHint => ({ kind: "doc", lines: [], doc: e.sources[0]?.url ?? null });

function llamaKvFlags(kv: string): string[] { return kv === "f16" ? [] : ["-ctk", kv, "-ctv", kv]; }

function llamaServer(e: EngineProfile, p: ModelProfile, plan: Plan, src: LaunchSource, par: number): LaunchHint {
  const model = src.kind === "hf" ? ["-hf", `${src.repo}${p.quant.label ? `:${p.quant.label}` : ""}`] : ["-m", q(p.files[0]?.path ?? src.path)];
  const mm = src.kind === "local" ? p.extras.find((x) => x.kind === "mmproj") : undefined;
  const mmproj = mm ? ["--mmproj", q(join(dirname(src.kind === "local" ? src.path : ""), basename(mm.label)))] : [];
  const pl = plan.placement;
  const gpu = pl.mode === "cpu_only" ? ["-ngl", "0"] : pl.mode === "layer_offload" ? ["-ngl", String(pl.gpuLayers ?? 0)] : ["-ngl", "999"];
  const moe = pl.mode === "expert_offload" ? ["--n-cpu-moe", String(pl.cpuMoeLayers ?? 0)] : [];
  const binary = e.launch === "llamafile" ? "llamafile --server" : "llama-server";
  const line = [binary, ...model, ...mmproj, "-c", String(plan.ctx * par), ...(par > 1 ? ["-np", String(par)] : []), ...gpu, ...moe, ...llamaKvFlags(plan.kvType), "--port", String(e.port ?? 8080)].join(" ");
  return { kind: "command", lines: [line], doc: e.sources[0]?.url ?? null };
}

function ollama(e: EngineProfile, p: ModelProfile, plan: Plan, src: LaunchSource, windows: boolean): LaunchHint {
  if (src.kind !== "hf") return doc(e);
  const env: Array<[string, string]> = [["OLLAMA_CONTEXT_LENGTH", String(plan.ctx)], ["OLLAMA_FLASH_ATTENTION", "1"]];
  if (plan.kvType !== "f16") env.push(["OLLAMA_KV_CACHE_TYPE", plan.kvType]);
  const set = env.map(([k, v]) => (windows ? `$env:${k}="${v}"` : `export ${k}=${v}`));
  return { kind: "env", lines: [...set, "ollama serve", `ollama run hf.co/${src.repo}${p.quant.label ? `:${p.quant.label}` : ""}`], doc: e.sources[0]?.url ?? null };
}

function koboldcpp(e: EngineProfile, p: ModelProfile, plan: Plan, src: LaunchSource): LaunchHint {
  const pl = plan.placement;
  if (pl.mode === "expert_offload") return doc(e);
  const file = p.files[0]?.path ?? "";
  const model = src.kind === "hf" ? `https://huggingface.co/${src.repo}/resolve/main/${file}` : q(file);
  const layers = pl.mode === "cpu_only" ? 0 : pl.mode === "layer_offload" ? pl.gpuLayers ?? 0 : 999;
  return { kind: "command", lines: [`koboldcpp --model ${model} --contextsize ${plan.ctx} --gpulayers ${layers} --port ${e.port ?? 5001}`], doc: e.sources[0]?.url ?? null };
}

function lms(e: EngineProfile, plan: Plan, src: LaunchSource): LaunchHint {
  if (src.kind !== "hf") return doc(e);
  const pl = plan.placement;
  const gpu = pl.mode === "cpu_only" ? "off" : pl.mode === "layer_offload" && pl.totalLayers ? (Math.floor((pl.gpuLayers ?? 0) / pl.totalLayers * 100) / 100).toFixed(2) : "max";
  return { kind: "command", lines: [`lms get https://huggingface.co/${src.repo}`, `lms load ${src.repo} --context-length ${plan.ctx} --gpu ${gpu}`], doc: e.sources[0]?.url ?? null };
}

function serving(e: EngineProfile, plan: Plan, src: LaunchSource): LaunchHint {
  if (src.kind !== "hf") return doc(e);
  const tp = plan.placement.gpus ?? 1, seqs = plan.placement.concurrency ?? 0, frac = e.prealloc?.fraction ?? 0.9;
  if (e.launch === "vllm") {
    return { kind: "command", lines: [["vllm serve", src.repo, "--max-model-len", String(plan.ctx), "--gpu-memory-utilization", String(frac), ...(tp > 1 ? ["--tensor-parallel-size", String(tp)] : []), ...(plan.kvType === "fp8" ? ["--kv-cache-dtype", "fp8"] : []), ...(seqs > 0 ? ["--max-num-seqs", String(Math.min(256, seqs))] : [])].join(" ")], doc: e.sources[0]?.url ?? null };
  }
  if (e.launch === "sglang") {
    return { kind: "command", lines: [["python -m sglang.launch_server --model-path", src.repo, "--context-length", String(plan.ctx), "--mem-fraction-static", String(frac), ...(tp > 1 ? ["--tp", String(tp)] : []), ...(plan.kvType === "fp8" ? ["--kv-cache-dtype", "fp8_e5m2"] : [])].join(" ")], doc: e.sources[0]?.url ?? null };
  }
  if (e.launch === "lmdeploy") {
    const policy = plan.kvType === "int8" ? ["--quant-policy", "8"] : plan.kvType === "int4" ? ["--quant-policy", "4"] : [];
    return { kind: "command", lines: [["lmdeploy serve api_server", src.repo, "--session-len", String(plan.ctx), "--cache-max-entry-count", String(frac), ...(tp > 1 ? ["--tp", String(tp)] : []), ...policy].join(" ")], doc: e.sources[0]?.url ?? null };
  }
  if (e.launch === "tabbyapi") {
    const mode = plan.kvType === "fp16" ? "FP16" : plan.kvType.toUpperCase();
    return { kind: "config", lines: ["# config.yml (TabbyAPI)", "model:", `  model_name: ${src.repo.split("/").pop()}`, `  max_seq_len: ${plan.ctx}`, `  cache_mode: ${mode}`, `  gpu_split_auto: ${tp > 1 ? "true" : "false"}`], doc: e.sources[0]?.url ?? null };
  }
  return doc(e);
}

export function launchHint(e: EngineProfile, p: ModelProfile, plan: Plan | null, src: LaunchSource | null, parallel = 1, windows = false): LaunchHint {
  if (!plan || !src || e.launch === "doc" || !e.launch) return doc(e);
  switch (e.launch) {
    case "llama-server": case "llamafile": return llamaServer(e, p, plan, src, Math.max(1, parallel));
    case "ollama": return ollama(e, p, plan, src, windows);
    case "koboldcpp": return koboldcpp(e, p, plan, src);
    case "lms": return lms(e, plan, src);
    case "mlx_lm": return src.kind === "hf" ? { kind: "command", lines: [`mlx_lm.server --model ${src.repo} --port ${e.port ?? 8080}`], doc: e.sources[0]?.url ?? null } : doc(e);
    default: return serving(e, plan, src);
  }
}
