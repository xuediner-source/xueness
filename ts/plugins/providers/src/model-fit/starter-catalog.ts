/**
 * Catalog snapshot behind the starter picks (`providers.local_deploy`): for each repository the shape
 * and weight split of one file read from its header, plus the list of quantisations with their sizes.
 * Plans for any machine are computed from it without a network request. After Plinth's
 * `plinth-hub/src/catalog.rs` (Apache-2.0); the data is read by Xueness (`scripts/build-model-fit-catalog.ts`).
 */
import shipped from "./data/starter-catalog.json" with { type: "json" };
import { HubClient, type HubOptions, type RepoInfo } from "./hf-client.ts";
import { scaledVariant, siblingsToFiles, type Inspection } from "./inspect.ts";
import { layoutOf, shardInfo, type GgufVariant } from "./repo-files.ts";
import type { ExtraModel, KvLayer, ModelProfile, Note } from "./types.ts";

export const STARTER_CATALOG_SCHEMA = 1;

/** Run-length encoded per-layer values. */
type Runs = Array<[value: number, count: number]>;
type KvRuns = Array<[elems: number, window: number | null, count: number]>;

export interface CatalogVariant { key: string; quant: string; bytes: number; parts: number; path: string; sha256?: string }

export interface CatalogEntry {
  repo: string;
  revision: string | null;
  arch: string | null;
  /** As the repository states it (its own name when it has one), for the reader to check. */
  license: string | null;
  shape: { nLayer: number; nEmbd: number; nHead: number; nFf: number; nVocab: number | null; ctxTrain: number | null; kv: KvRuns; stateBytes: number; experts: ModelProfile["experts"] };
  params: ModelProfile["params"];
  /** The file whose header was read; the other variants are its structure at their own size. */
  reference: { label: string; quant: string | null; bpw: number | null; total: number; ramOnly: number; nonLayerGpu: number; dense: Runs; experts: Runs };
  extras: Array<Omit<ExtraModel, "kv"> & { kv: KvRuns }>;
  notes: Note[];
  variants: CatalogVariant[];
}

export interface StarterCatalog {
  schema: number;
  /** Day the headers and file lists were read. */
  generatedAt: string;
  /** Set when the user re-read the file lists (UTC, ISO 8601). */
  refreshedAt?: string;
  entries: CatalogEntry[];
}

export const SHIPPED_CATALOG = shipped as unknown as StarterCatalog;

function runs(values: readonly number[]): Runs {
  const out: Runs = [];
  for (const v of values) { const last = out[out.length - 1]; if (last && last[0] === v) last[1] += 1; else out.push([v, 1]); }
  return out;
}
const unruns = (r: Runs): number[] => r.flatMap(([v, n]) => new Array<number>(n).fill(v));

function kvRuns(layers: readonly KvLayer[]): KvRuns {
  const out: KvRuns = [];
  for (const l of layers) { const last = out[out.length - 1]; if (last && last[0] === l.elems && last[1] === l.window) last[2] += 1; else out.push([l.elems, l.window, 1]); }
  return out;
}
const unKvRuns = (r: KvRuns): KvLayer[] => r.flatMap(([elems, window, n]) => Array.from({ length: n }, () => ({ elems, window })));

/** Formats made for one card generation: fine when asked for by name, not something to recommend to everyone. */
const CARD_BOUND = /^NVFP4$/;

/** Quantisations worth offering: complete, for any card, 1.5 to 8.7 bits per weight (no full-precision copies, no stubs). */
export function offeredVariants(variants: readonly GgufVariant[], params: number | null): CatalogVariant[] {
  return variants.filter((v) => {
    const shard = shardInfo(v.files[0]?.path ?? "");
    if (shard && shard.count !== v.files.length || CARD_BOUND.test(v.quant)) return false;
    const bpw = params ? (v.bytes * 8) / params : null;
    return bpw === null || bpw >= 1.5 && bpw <= 8.7;
  }).map((v) => {
    const first = v.files[0]!;
    return { key: v.key, quant: v.quant, bytes: v.bytes, parts: v.files.length, path: first.path, ...(v.files.length === 1 && first.sha256 ? { sha256: first.sha256 } : {}) };
  });
}

/** The licence a repository's card states: its own name when the card says "other". */
export function licenseOf(info: Pick<RepoInfo, "cardData" | "tags">): string | null {
  const text = (v: unknown): string | null => typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null;
  const plain = text(info.cardData?.license) ?? text(info.tags.find((t) => t.startsWith("license:"))?.slice(8));
  return (plain === null || plain === "other" ? text(info.cardData?.license_name) : null) ?? plain;
}

/** A repository read in full → its catalog entry; null when it has no usable GGUF chat model. */
export function entryFromInspection(i: Inspection, license: string | null = null): CatalogEntry | null {
  const p = i.profiles[0];
  if (i.source.kind !== "hf" || !p || p.container !== "gguf" || p.kind !== "chat" || p.nLayer <= 0 || !p.weights.total) return null;
  const files = i.profiles.filter((x) => x.container === "gguf").map((x): GgufVariant => ({ key: x.label, quant: x.quant.label ?? "GGUF", files: x.files, bytes: x.files.reduce((a, f) => a + f.bytes, 0) }));
  return {
    repo: i.source.repo, revision: i.source.revision, arch: p.arch, license,
    shape: { nLayer: p.nLayer, nEmbd: p.nEmbd, nHead: p.nHead, nFf: p.nFf, nVocab: p.nVocab, ctxTrain: p.ctxTrain, kv: kvRuns(p.kv), stateBytes: p.stateBytes, experts: p.experts },
    params: p.params,
    reference: { label: p.label, quant: p.quant.label, bpw: p.quant.bpw, total: p.weights.total, ramOnly: p.weights.ramOnly, nonLayerGpu: p.weights.nonLayerGpu, dense: runs(p.weights.dense), experts: runs(p.weights.experts) },
    extras: p.extras.map((x) => ({ ...x, kv: kvRuns(x.kv) })),
    notes: p.notes, variants: offeredVariants(files, p.params.total).sort((a, b) => a.bytes - b.bytes),
  };
}

/** An entry's variants as profiles the solvers take. */
export function profilesOf(e: CatalogEntry): ModelProfile[] {
  const r = e.reference, s = e.shape;
  const reference: ModelProfile = {
    container: "gguf", arch: e.arch, hfModelType: null, kind: "chat", label: r.label,
    quant: { label: r.quant, bpw: r.bpw, method: null, tensorTypes: {} }, params: e.params,
    nLayer: s.nLayer, nEmbd: s.nEmbd, nHead: s.nHead, nFf: s.nFf, nVocab: s.nVocab, ctxTrain: s.ctxTrain, kv: unKvRuns(s.kv), stateBytes: s.stateBytes, experts: s.experts,
    weights: { total: r.total, ramOnly: r.ramOnly, nonLayerGpu: r.nonLayerGpu, dense: unruns(r.dense), experts: unruns(r.experts), basis: "all-tensors" },
    extras: e.extras.map((x) => ({ ...x, kv: unKvRuns(x.kv) })), unknownTypes: [], multimodal: e.extras.some((x) => x.kind === "mmproj"), dtype: null, files: [], notes: e.notes,
  };
  return e.variants.map((v) => {
    const files = [{ path: v.path, bytes: v.bytes, sha256: v.sha256 ?? null }];
    if (v.key === r.label && v.bytes === r.total) return { ...reference, files };
    return scaledVariant(reference, { key: v.key, quant: v.quant, files, bytes: v.bytes });
  });
}

export interface RefreshResult { catalog: StarterCatalog; checked: number; changed: number; removed: string[]; failed: string[] }

/**
 * Read the file lists again (one request per repository, no headers): sizes follow the current files,
 * repositories that are gone are dropped, and one that does not answer keeps what the snapshot has.
 */
export async function refreshCatalog(base: StarterCatalog, hub: HubOptions, now = new Date()): Promise<RefreshResult> {
  const client = new HubClient({ timeoutMs: 20_000, ...hub, budgetBytes: hub.budgetBytes ?? 32 * 1024 * 1024 });
  const out: Array<CatalogEntry | null> = new Array(base.entries.length).fill(null);
  const removed: string[] = [], failed: string[] = [];
  let changed = 0, next = 0;
  const worker = async (): Promise<void> => {
    while (next < base.entries.length) {
      const i = next++, e = base.entries[i]!;
      try {
        const info = await client.repoInfo(e.repo);
        const variants = offeredVariants(layoutOf(siblingsToFiles(info)).gguf, e.params.total);
        if (!variants.length) { removed.push(e.repo); continue; }
        if (info.sha !== e.revision) changed += 1;
        out[i] = { ...e, revision: info.sha, license: licenseOf(info), variants };
      } catch (error) {
        if ((error as { code?: string }).code === "not_found") { removed.push(e.repo); continue; }
        failed.push(e.repo);
        out[i] = e;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (failed.length === base.entries.length) throw new Error("no endpoint answered");
  return { catalog: { ...base, refreshedAt: now.toISOString(), entries: out.filter((e): e is CatalogEntry => !!e) }, checked: base.entries.length - failed.length, changed, removed, failed };
}
