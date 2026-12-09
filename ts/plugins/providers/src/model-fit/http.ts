/**
 * HTTP surface of the model fit check (`providers.model_fit`), under the providers family:
 *   GET  /api/providers/model-fit            this machine (probed), presets, engine catalog
 *   POST /api/providers/model-fit/evaluate   read a model without downloading it and judge it
 * A Hugging Face token in a request is used for that request only and sent to huggingface.co only.
 */
import { isDict } from "@xueness/contracts";
import { CATALOG_CHECKED_AT, ENGINES } from "./catalog.ts";
import { manualHardware, presetHardware, presetList, type ManualTarget } from "./hardware.ts";
import { probeLocalHardware } from "./hardware-probe.ts";
import { DEFAULT_ENDPOINTS, HubError, MIRROR_ENDPOINT, validRepoId, type HubOptions } from "./hf-client.ts";
import { inspectHub, inspectLocal, type Inspection } from "./inspect.ts";
import type { LaunchSource } from "./launch-hints.ts";
import { evaluateModel } from "./recommend.ts";
import type { Goal, Hardware } from "./types.ts";

type Reply = [number, unknown];

export const MODEL_FIT_ROUTES = ["GET /api/providers/model-fit", "POST /api/providers/model-fit/evaluate"];

export function ownsModelFitRoute(method: string, parts: readonly string[]): boolean {
  return parts[0] === "api" && parts[1] === "providers" && parts[2] === "model-fit"
    && (parts.length === 3 && method === "GET" || parts.length === 4 && method === "POST" && parts[3] === "evaluate");
}

export interface ModelFitOptions {
  stateDir: string;
  fetchImpl?: typeof fetch;
  probe?: () => Promise<Hardware>;
  /** Seconds a probe result is reused. */
  probeTtl?: number;
}

const GOALS = new Set<Goal>(["quality", "speed", "long_context", "serving"]);
const VENDORS = new Set(["nvidia", "amd", "intel", "apple", "qualcomm", "none"]);
const OSES = new Set(["windows", "linux", "macos", "android", "unknown"]);
const num = (v: unknown, lo: number, hi: number): number | null => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

function engineCatalog() {
  return ENGINES.map((e) => ({ id: e.id, name: e.name, group: e.group, status: e.status, confidence: e.confidence, solver: e.solver, os: e.os, containers: e.containers, sources: e.sources, notes: e.notes ?? [], measured: e.overhead.measured, overheadSource: e.overhead.source }));
}

export function createModelFitApi(options: ModelFitOptions) {
  let probed: { at: number; hw: Hardware } | null = null;
  const probe = options.probe ?? (() => probeLocalHardware({ diskPath: options.stateDir }));
  const local = async (refresh: boolean): Promise<Hardware> => {
    if (!refresh && probed && Date.now() - probed.at < (options.probeTtl ?? 60) * 1000) return probed.hw;
    probed = { at: Date.now(), hw: await probe() };
    return probed.hw;
  };

  const hardwareFrom = async (raw: unknown): Promise<Hardware | string> => {
    if (!isDict(raw) || raw.kind === "local") return local(false);
    if (raw.kind === "preset") {
      const hw = typeof raw.id === "string" ? presetHardware(raw.id, num(raw.ramGiB, 1, 4096)) : null;
      return hw ?? "unknown hardware preset";
    }
    if (raw.kind === "manual") {
      const vram = Array.isArray(raw.vramGiB) ? raw.vramGiB.map((v) => num(v, 0, 4096)) : [];
      const ram = num(raw.ramGiB, 1, 4096);
      if (vram.some((v) => v === null) || vram.length > 16 || ram === null) return "manual hardware needs vramGiB (0–4096 each, at most 16) and ramGiB";
      if (typeof raw.vendor !== "string" || !VENDORS.has(raw.vendor)) return "manual hardware needs a known vendor";
      const m: ManualTarget = { vramGiB: vram as number[], ramGiB: ram, vendor: raw.vendor as ManualTarget["vendor"], unified: raw.unified === true };
      if (typeof raw.computeCap === "string" && /^\d{1,2}\.\d$/.test(raw.computeCap)) m.computeCap = raw.computeCap;
      if (typeof raw.os === "string" && OSES.has(raw.os)) m.os = raw.os as Hardware["os"];
      if (typeof raw.klass === "string" && /^[a-z0-9-]{1,32}$/.test(raw.klass)) m.klass = raw.klass;
      return manualHardware(m);
    }
    return "hardware.kind must be local, preset or manual";
  };

  const inspect = async (raw: unknown, data: Record<string, unknown>): Promise<[Inspection, LaunchSource] | string> => {
    if (!isDict(raw)) return "source is required";
    if (raw.kind === "local") {
      if (typeof raw.path !== "string" || !raw.path) return "source.path is required";
      return [await inspectLocal(raw.path), { kind: "local", path: raw.path }];
    }
    if (raw.kind !== "hf" || typeof raw.repo !== "string" || !validRepoId(raw.repo)) return "source.repo must be a Hugging Face repository id (owner/name)";
    const revision = typeof raw.revision === "string" && /^[\w.\-/]{1,96}$/.test(raw.revision) ? raw.revision : null;
    const file = typeof raw.file === "string" && raw.file.length <= 512 ? raw.file : null;
    const hub: HubOptions = { endpoints: data.useMirror === true ? [...DEFAULT_ENDPOINTS, MIRROR_ENDPOINT] : [...DEFAULT_ENDPOINTS], token: typeof data.token === "string" && /^hf_[A-Za-z0-9]{20,}$/.test(data.token) ? data.token : null, fetchImpl: options.fetchImpl };
    const inspection = await inspectHub({ repo: raw.repo, revision, file }, hub, options.stateDir);
    return [inspection, { kind: "hf", repo: raw.repo }];
  };

  const evaluate = async (data: unknown): Promise<Reply> => {
    if (!isDict(data)) return [400, { error: "expected an object" }];
    const hw = await hardwareFrom(data.hardware);
    if (typeof hw === "string") return [400, { error: hw }];
    let got: [Inspection, LaunchSource] | string;
    try { got = await inspect(data.source, data); }
    catch (error) {
      if (error instanceof HubError) return [error.code === "not_found" ? 404 : error.code === "gated" || error.code === "unauthorized" ? 403 : 502, { error: error.message, code: error.code }];
      return [400, { error: (error as Error).message }];
    }
    if (typeof got === "string") return [400, { error: got }];
    const [inspection, source] = got;
    const goal = typeof data.goal === "string" && GOALS.has(data.goal as Goal) ? data.goal as Goal : "quality";
    const engines = Array.isArray(data.engines) ? data.engines.filter((e): e is string => typeof e === "string").slice(0, 64) : null;
    const ctx = num(data.ctx, 512, 16 * 1024 * 1024);
    const { results, recommendation } = evaluateModel(inspection.profiles, hw, { goal, engines, ctx, parallel: num(data.parallel, 1, 256) ?? 1, kvType: typeof data.kvType === "string" ? data.kvType : null }, source);
    return [200, { inspection, hardware: hw, results, recommendation }];
  };

  return {
    routes: MODEL_FIT_ROUTES,
    owns: ownsModelFitRoute,
    async dispatch(method: string, parts: readonly string[], query: Record<string, unknown>, data: unknown): Promise<Reply | null> {
      if (!ownsModelFitRoute(method, parts)) return null;
      if (method === "GET") {
        const refresh = Array.isArray(query.refresh) ? query.refresh[0] === "1" : query.refresh === "1";
        return [200, { hardware: await local(refresh), presets: presetList(), engines: engineCatalog(), checkedAt: CATALOG_CHECKED_AT }];
      }
      return evaluate(data);
    },
  };
}
