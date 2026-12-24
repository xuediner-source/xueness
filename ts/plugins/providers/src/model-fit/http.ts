/**
 * HTTP surface of the model fit check and local deployment (`providers.model_fit`,
 * `providers.local_deploy`), under the providers family:
 *   GET  /api/providers/model-fit            this machine (probed), presets, engine catalog
 *   POST /api/providers/model-fit/evaluate   read a model without downloading it and judge it
 *   POST /api/providers/model-fit/starters   what this machine should run, from the catalog (no network)
 *   POST /api/providers/model-fit/detail     one catalog file at another quantisation or context (no network)
 *   POST /api/providers/model-fit/detect     engines installed or answering on this machine
 *   POST /api/providers/model-fit/refresh    read the catalog's file lists again from Hugging Face
 * A Hugging Face token in a request is used for that request only and sent to huggingface.co only.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDict } from "@xueness/contracts";
import { CATALOG_CHECKED_AT, ENGINES } from "./catalog.ts";
import { detectEngines, type DetectOptions } from "./engine-detect.ts";
import { manualHardware, presetHardware, presetList, type ManualTarget } from "./hardware.ts";
import { probeLocalHardware } from "./hardware-probe.ts";
import { DEFAULT_ENDPOINTS, HubError, MIRROR_ENDPOINT, validRepoId, type HubOptions } from "./hf-client.ts";
import { inspectHub, inspectLocal, type Inspection } from "./inspect.ts";
import type { LaunchSource } from "./launch-hints.ts";
import { evaluateModel } from "./recommend.ts";
import { refreshCatalog, SHIPPED_CATALOG, STARTER_CATALOG_SCHEMA, type StarterCatalog } from "./starter-catalog.ts";
import { MAX_CONTEXT, MIN_CONTEXT, starterDetail } from "./starter-plan.ts";
import { starters } from "./starters.ts";
import type { Goal, Hardware } from "./types.ts";

type Reply = [number, unknown];

const ACTIONS = ["evaluate", "starters", "detail", "detect", "refresh"];
export const MODEL_FIT_ROUTES = ["GET /api/providers/model-fit", ...ACTIONS.map((a) => `POST /api/providers/model-fit/${a}`)];

export function ownsModelFitRoute(method: string, parts: readonly string[]): boolean {
  return parts[0] === "api" && parts[1] === "providers" && parts[2] === "model-fit"
    && (parts.length === 3 && method === "GET" || parts.length === 4 && method === "POST" && ACTIONS.includes(parts[3]!));
}

export interface ModelFitOptions {
  stateDir: string;
  fetchImpl?: typeof fetch;
  probe?: () => Promise<Hardware>;
  /** Seconds a probe result is reused. */
  probeTtl?: number;
  /** Tests replace the file and port checks. */
  detect?: DetectOptions;
}

const GOALS = new Set<Goal>(["quality", "speed", "long_context", "serving"]);
const VENDORS = new Set(["nvidia", "amd", "intel", "apple", "qualcomm", "none"]);
const OSES = new Set(["windows", "linux", "macos", "android", "unknown"]);
const num = (v: unknown, lo: number, hi: number): number | null => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

/** The catalog in use: the user's re-read file lists while they are of the snapshot this build ships, else the snapshot. */
export function loadCatalog(path: string): StarterCatalog {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")) as StarterCatalog;
    if (saved.schema === STARTER_CATALOG_SCHEMA && saved.generatedAt === SHIPPED_CATALOG.generatedAt && Array.isArray(saved.entries) && saved.entries.length) return saved;
  } catch { /* none saved */ }
  return SHIPPED_CATALOG;
}

function hubError(error: unknown): Reply {
  if (error instanceof HubError) return [error.code === "not_found" ? 404 : error.code === "gated" || error.code === "unauthorized" ? 403 : 502, { error: error.message, code: error.code }];
  return [400, { error: (error as Error).message }];
}

function engineCatalog() {
  return ENGINES.map((e) => ({ id: e.id, name: e.name, group: e.group, status: e.status, confidence: e.confidence, solver: e.solver, os: e.os, containers: e.containers, sources: e.sources, notes: e.notes ?? [], measured: e.overhead.measured, overheadSource: e.overhead.source }));
}

export function createModelFitApi(options: ModelFitOptions) {
  let probed: { at: number; hw: Hardware } | null = null;
  let probing: Promise<Hardware> | null = null;
  const catalogPath = join(options.stateDir, "model-fit-cache", "starter-catalog.json");
  let catalog: StarterCatalog | null = null;
  let refreshing: Promise<Reply> | null = null;
  const current = (): StarterCatalog => (catalog ??= loadCatalog(catalogPath));
  const probe = options.probe ?? (() => probeLocalHardware({ diskPath: options.stateDir }));
  const local = async (refresh: boolean): Promise<Hardware> => {
    if (!refresh && probed && Date.now() - probed.at < (options.probeTtl ?? 60) * 1000) return probed.hw;
    // Requests that arrive while the probe runs share it: it starts processes and can take seconds.
    const hw = await (probing ??= probe().finally(() => { probing = null; }));
    probed = { at: Date.now(), hw };
    return hw;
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
    catch (error) { return hubError(error); }
    if (typeof got === "string") return [400, { error: got }];
    const [inspection, source] = got;
    const goal = typeof data.goal === "string" && GOALS.has(data.goal as Goal) ? data.goal as Goal : "quality";
    const engines = Array.isArray(data.engines) ? data.engines.filter((e): e is string => typeof e === "string").slice(0, 64) : null;
    const ctx = num(data.ctx, 512, 16 * 1024 * 1024);
    const { results, recommendation } = evaluateModel(inspection.profiles, hw, { goal, engines, ctx, parallel: num(data.parallel, 1, 256) ?? 1, kvType: typeof data.kvType === "string" ? data.kvType : null }, source);
    return [200, { inspection, hardware: hw, results, recommendation }];
  };

  const recommendStarters = async (data: unknown): Promise<Reply> => {
    if (!isDict(data)) return [400, { error: "expected an object" }];
    const hw = isDict(data.hardware) && data.hardware.kind !== "local" ? await hardwareFrom(data.hardware) : await local(data.rescan === true);
    return typeof hw === "string" ? [400, { error: hw }] : [200, starters(current(), hw)];
  };

  const detail = async (data: unknown): Promise<Reply> => {
    if (!isDict(data)) return [400, { error: "expected an object" }];
    if (typeof data.repo !== "string" || typeof data.variant !== "string") return [400, { error: "repo and variant are required" }];
    const ctx = data.ctx === undefined || data.ctx === null ? null : num(data.ctx, MIN_CONTEXT, MAX_CONTEXT);
    if (ctx === null && data.ctx !== undefined && data.ctx !== null) return [400, { error: `ctx must be between ${MIN_CONTEXT} and ${MAX_CONTEXT}` }];
    const hw = await hardwareFrom(data.hardware);
    if (typeof hw === "string") return [400, { error: hw }];
    const got = starterDetail(current(), hw, { repo: data.repo, variant: data.variant, ctx });
    return got ? [200, got] : [404, { error: "the catalog has no such file" }];
  };

  /** One refresh at a time; a second request waits for the first one's answer. */
  const refresh = (data: unknown): Promise<Reply> => refreshing ??= (async (): Promise<Reply> => {
    try {
      const endpoints = isDict(data) && data.useMirror === true ? [...DEFAULT_ENDPOINTS, MIRROR_ENDPOINT] : [...DEFAULT_ENDPOINTS];
      const { catalog: next, ...summary } = await refreshCatalog(current(), { endpoints, fetchImpl: options.fetchImpl });
      catalog = next;
      try {
        mkdirSync(dirname(catalogPath), { recursive: true });
        writeFileSync(`${catalogPath}.tmp`, JSON.stringify(next));
        renameSync(`${catalogPath}.tmp`, catalogPath);
      } catch { /* kept in memory for this run */ }
      return [200, { ...summary, refreshedAt: next.refreshedAt }];
    } catch (error) { return error instanceof HubError ? hubError(error) : [502, { error: (error as Error).message, code: "network" }]; }
  })().finally(() => { refreshing = null; });

  return {
    routes: MODEL_FIT_ROUTES,
    owns: ownsModelFitRoute,
    async dispatch(method: string, parts: readonly string[], query: Record<string, unknown>, data: unknown): Promise<Reply | null> {
      if (!ownsModelFitRoute(method, parts)) return null;
      if (method === "GET") {
        const refresh = Array.isArray(query.refresh) ? query.refresh[0] === "1" : query.refresh === "1";
        return [200, { hardware: await local(refresh), presets: presetList(), engines: engineCatalog(), checkedAt: CATALOG_CHECKED_AT }];
      }
      switch (parts[3]) {
        case "starters": return recommendStarters(data);
        case "detail": return detail(data);
        case "detect": return [200, { engines: await detectEngines(options.detect) }];
        case "refresh": return refresh(data);
        default: return evaluate(data);
      }
    },
  };
}
