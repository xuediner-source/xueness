/**
 * Read a model without downloading it: a Hugging Face repository (metadata, GGUF headers,
 * config.json) or a local GGUF file (its header only). Results are cached by commit.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { HubClient, readGgufPrefix, type HubOptions, type RepoInfo } from "./hf-client.ts";
import type { GgufHeader } from "./gguf.ts";
import { profileFromGguf, scaleSplit } from "./profile-gguf.ts";
import { containerOf, parseHfConfig, profileFromConfig, profileFromPack } from "./profile-hf.ts";
import { layoutOf, pickMmproj, referenceVariant, shardInfo, type GgufVariant } from "./repo-files.ts";
import type { FileRef, ModelProfile, Note } from "./types.ts";

/** 4: bits per weight leave lookup tables out; variants keep the reference's lookup tables. */
export const INSPECTION_SCHEMA = 4;
const MAX_SHARD_TABLES = 64;

export interface Inspection {
  schema: number;
  source: { kind: "hf"; repo: string; revision: string | null; endpoint: string } | { kind: "local"; path: string };
  gated: boolean;
  /** One profile per runnable variant, the reference (read in full) first. */
  profiles: ModelProfile[];
  referenceKey: string | null;
  derivatives: string[];
  skipped: Array<{ path: string; reason: string }>;
  bytesRead: number;
  requests: number;
  /** True when the profiles came from the per-commit cache (only the repository info was fetched). */
  cached?: boolean;
  notes: Note[];
}

export interface InspectRequest { repo: string; revision?: string | null; file?: string | null }

function cachePath(stateDir: string, key: string): string {
  return join(stateDir, "model-fit-cache", `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
}

function readCache(stateDir: string | null, key: string): Inspection | null {
  if (!stateDir) return null;
  try { const v = JSON.parse(readFileSync(cachePath(stateDir, key), "utf8")) as Inspection; return v.schema === INSPECTION_SCHEMA ? v : null; } catch { return null; }
}

function writeCache(stateDir: string | null, key: string, value: Inspection): void {
  if (!stateDir) return;
  try { const path = cachePath(stateDir, key); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value)); } catch { /* the cache is an optimisation */ }
}

/** Other variants of the same model reuse the reference's structure at their own size. */
export function scaledVariant(reference: ModelProfile, v: GgufVariant): ModelProfile {
  // The body's parameter count from the reference's own body bpw; lookup tables keep their size (scaleSplit).
  const lookup = reference.weights.ramOnly, refBody = reference.weights.total - lookup;
  const bodyParams = reference.quant.bpw && refBody > 0 ? (refBody * 8) / reference.quant.bpw : null;
  const bpw = bodyParams && v.bytes > lookup ? ((v.bytes - lookup) * 8) / bodyParams
    : reference.params.total ? (v.bytes * 8) / reference.params.total : null;
  return {
    ...reference, label: v.key, files: v.files,
    quant: { label: v.quant, bpw, method: null, tensorTypes: {} },
    weights: scaleSplit(reference.weights, v.bytes),
    extras: reference.extras.map((x) => x.kind === "mtp" && reference.weights.total ? { ...x, weights: Math.round(x.weights * v.bytes / reference.weights.total) } : x),
    unknownTypes: [], notes: [...reference.notes, { code: "variant_scaled", params: { from: reference.quant.label ?? "" } }],
  };
}

export function siblingsToFiles(info: RepoInfo): FileRef[] {
  return info.siblings.map((s) => ({ path: s.rfilename, bytes: s.lfs?.size ?? s.size ?? 0, sha256: s.lfs?.sha256 ?? null }));
}

export async function inspectHub(request: InspectRequest, hub: HubOptions, stateDir: string | null): Promise<Inspection> {
  const client = new HubClient(hub);
  const info = await client.repoInfo(request.repo, request.revision);
  const revision = info.sha ?? request.revision ?? "main";
  const key = `hf:${request.repo}@${revision}#${request.file ?? ""}`;
  const cached = info.sha ? readCache(stateDir, key) : null;
  if (cached) return { ...cached, bytesRead: client.used, requests: client.requests, cached: true };
  const files = siblingsToFiles(info);
  const layout = layoutOf(files);
  const notes: Note[] = [];
  const profiles: ModelProfile[] = [];
  let referenceKey: string | null = null;
  const ref = referenceVariant(layout.gguf, request.file);
  if (ref) {
    referenceKey = ref.key;
    const shards = ref.files.slice(0, MAX_SHARD_TABLES);
    const headers: GgufHeader[] = [];
    for (const [i, f] of shards.entries()) {
      headers.push(await client.ggufHeader(info.id, revision, f.path, f.bytes || null, "full", i === 0 ? 1024 * 1024 : 64 * 1024));
    }
    const mmproj = pickMmproj(layout.mmproj);
    const reference = profileFromGguf({ headers, files: ref.files, mmproj: mmproj ? [mmproj] : [], label: ref.key, quantLabel: ref.quant });
    profiles.push(reference);
    for (const v of layout.gguf) if (v !== ref) profiles.push(scaledVariant(reference, v));
  }
  for (const pack of layout.packs) profiles.push(profileFromPack(pack.container, pack.files, pack.files[0]?.path ?? pack.container));
  let derivatives: string[] = [];
  const hasConfig = layout.has.has("config.json");
  if (!ref && hasConfig && (layout.safetensors.length || layout.onnx.length || layout.openvino.length)) {
    const cfgPath = files.find((f) => f.path === "config.json")?.path ?? "config.json";
    const cfg = parseHfConfig(JSON.parse(await client.text(info.id, revision, cfgPath)));
    const container = containerOf(cfg, layout.has, info.tags);
    const weights = container === "onnx" ? layout.onnx : container === "openvino" ? layout.openvino : layout.safetensors;
    profiles.push(profileFromConfig(cfg, container, weights, info.id, info.safetensors?.total ?? null));
    if (container === "safetensors") derivatives = await client.ggufDerivatives(info.id);
  }
  if (!profiles.length) notes.push({ code: "no_weights_found" });
  const result: Inspection = {
    schema: INSPECTION_SCHEMA, source: { kind: "hf", repo: info.id, revision: info.sha, endpoint: info.endpoint },
    gated: info.gated !== false, profiles, referenceKey, derivatives, skipped: layout.skipped, bytesRead: client.used, requests: client.requests, notes,
  };
  if (info.sha) writeCache(stateDir, key, result);
  return result;
}

async function localHeader(path: string, size: number): Promise<GgufHeader> {
  const handle = await open(path, "r");
  try {
    return await readGgufPrefix(async (start, end) => {
      const buf = Buffer.alloc(Math.max(0, Math.min(end, size) - start));
      const { bytesRead } = await handle.read(buf, 0, buf.length, start);
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    }, size, "full", 4 * 1024 * 1024, 256 * 1024 * 1024);
  } finally { await handle.close(); }
}

/** A GGUF file already on this machine: its header, its sibling shards and a projector next to it. */
export async function inspectLocal(path: string): Promise<Inspection> {
  if (!/\.gguf$/i.test(path) || !existsSync(path) || !statSync(path).isFile()) throw new Error("expected an existing .gguf file");
  const dir = dirname(path);
  const shard = shardInfo(path);
  const names = readdirSync(dir);
  const shardPaths = shard
    ? names.filter((n) => shardInfo(n)?.count === shard.count && n.replace(/-\d{5}-of-\d{5}/, "") === basename(path).replace(/-\d{5}-of-\d{5}/, "")).sort().map((n) => join(dir, n))
    : [path];
  const files: FileRef[] = shardPaths.map((p) => ({ path: p, bytes: statSync(p).size }));
  const headers: GgufHeader[] = [];
  for (const f of files.slice(0, MAX_SHARD_TABLES)) headers.push(await localHeader(f.path, f.bytes));
  const mm = names.filter((n) => /mmproj.*\.gguf$/i.test(n)).map((n) => ({ path: join(dir, n), bytes: statSync(join(dir, n)).size }));
  const proj = pickMmproj(mm);
  const profile = profileFromGguf({ headers, files, mmproj: proj ? [proj] : [], label: basename(path) });
  const bytesRead = 0;
  return { schema: INSPECTION_SCHEMA, source: { kind: "local", path }, gated: false, profiles: [profile], referenceKey: basename(path), derivatives: [], skipped: [], bytesRead, requests: 0, notes: [] };
}
