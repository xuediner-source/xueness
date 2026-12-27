/**
 * Official optional plugin packages. External manifests cannot add code here: a package is trusted only when this
 * build pins it (`optional-packages.json`) or when the signed marketplace index (`optional-index.ts`) lists it.
 *
 * Installed packages live in `<state>/optional-plugins/<id>/<sha256>/`; `<id>/active.json` names the one in use.
 * The installed package keeps working across application updates as long as some trusted entry still names it, and
 * the newest trusted package this host can run is what the marketplace offers as an update.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import pins from "./optional-packages.json" with { type: "json" };
import { HOST_VERSION } from "./host-version.ts";
import { compareVersions, parseOptionalIndex, type OptionalIndex } from "./optional-index.ts";

export type OptionalFile = { path: string; bytes: number; sha256: string; executable: boolean };
/** `minHost`: the oldest host version the package runs on (index entries; a build's own pins always fit it). */
export type OptionalArtifact = { id: string; packageId: string; version: string; sha256: string; bytes: number; url: string; files: OptionalFile[]; minHost?: string };
export const OPTIONAL_IDS = ["model_monitor", "tavern", "magpie", "colab", "comfyui", "geodesic", "ensemble"] as const;
export type OptionalId = typeof OPTIONAL_IDS[number];
const registry = pins as Record<string, OptionalArtifact>;
const requireModule = createRequire(import.meta.url);
const checked = new Map<string, { stamp: string; digest: string }>();
export const artifactHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const isOptionalId = (id: string): id is OptionalId => OPTIONAL_IDS.includes(id as OptionalId);
/** A plugin that ships a native program is pinned once per platform, as `<id>@<platform>-<arch>`. */
export const optionalPlatform = (): string => `${process.platform}-${process.arch}`;
/** This build's own pin for this platform; null when the plugin has no package for it. */
export const optionalArtifact = (id: string): OptionalArtifact | null =>
  isOptionalId(id) ? registry[`${id}@${optionalPlatform()}`] ?? registry[id] ?? null : null;
const platformArtifacts = (): OptionalArtifact[] => OPTIONAL_IDS.map(optionalArtifact).filter((row): row is OptionalArtifact => row !== null);
/** This build's pin by package id: whether a package id is an official plugin at all. */
export const optionalArtifactByPackage = (id: string): OptionalArtifact | null => platformArtifacts().find(row => row.packageId === id) ?? null;

/** Every ancestor under this private root must be a real directory, never a redirect. */
export function optionalPath(root: string, relative: string): string {
  const base = resolve(root), target = resolve(base, relative);
  if (target !== base && !target.startsWith(base + sep)) throw new Error("optional artifact path escaped its root");
  for (let path = target; ; path = dirname(path)) {
    try { if (lstatSync(path).isSymbolicLink()) throw new Error("optional artifact path is a link"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (path === base) return target;
  }
}
const pluginsRoot = (stateDir: string): string => { optionalPath(stateDir, "optional-plugins"); return join(resolve(stateDir), "optional-plugins"); };

export function optionalRoot(stateDir: string, artifact: OptionalArtifact): string {
  return optionalPath(pluginsRoot(stateDir), `${artifact.id}/${artifact.sha256}`);
}

// -- the signed index this state directory last accepted ----------------------------------------------------
const indexes = new Map<string, { stamp: string; index: OptionalIndex | null }>();
const indexFile = (stateDir: string): string => optionalPath(pluginsRoot(stateDir), "index.json");

/** The verified index stored in this state directory, or null. Re-verified whenever the file changes. */
export function readOptionalIndex(stateDir: string): OptionalIndex | null {
  try {
    const path = indexFile(stateDir), stat = lstatSync(path);
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`, cached = indexes.get(path);
    if (cached?.stamp === stamp) return cached.index;
    const index = stat.isFile() ? parseOptionalIndex(readFileSync(path, "utf8"), OPTIONAL_IDS) : null;
    indexes.set(path, { stamp, index });
    return index;
  } catch { return null; }
}

/** Keep a newly fetched index when it verifies and is not older than the one already kept. */
export function storeOptionalIndex(stateDir: string, text: string): "stored" | "unchanged" | "stale" | "invalid" {
  const index = parseOptionalIndex(text, OPTIONAL_IDS);
  if (!index) return "invalid";
  const current = readOptionalIndex(stateDir);
  if (current && index.sequence < current.sequence) return "stale";
  if (current && index.sequence === current.sequence) return "unchanged";
  const path = indexFile(stateDir), temp = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(temp, text, { mode: 0o600 }); renameSync(temp, path);
  return "stored";
}

/** Every package this host trusts for a plugin on this platform: its own pin, then the index's entries. */
function trustedArtifacts(stateDir: string, id: string): OptionalArtifact[] {
  const own = optionalArtifact(id);
  const out: OptionalArtifact[] = own ? [own] : [];
  for (const entry of readOptionalIndex(stateDir)?.artifacts ?? []) {
    if (entry.id !== id || (entry.key !== id && entry.key !== `${id}@${optionalPlatform()}`) || out.some(row => row.sha256 === entry.sha256)) continue;
    const { key: _key, ...artifact } = entry;
    out.push(artifact);
  }
  return out;
}

/** The newest trusted package of a plugin that this host can run (what the marketplace offers). */
export function optionalLatest(stateDir: string, id: string): OptionalArtifact | null {
  return trustedArtifacts(stateDir, id).filter(row => !row.minHost || compareVersions(row.minHost, HOST_VERSION) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}
export const optionalLatestByPackage = (stateDir: string, packageId: string): OptionalArtifact | null =>
  OPTIONAL_IDS.map(id => optionalLatest(stateDir, id)).find(row => row?.packageId === packageId) ?? null;

// -- installed packages --------------------------------------------------------------------------------------
function verifiedFile(root: string, file: OptionalFile, read = false): Buffer {
  const path = optionalPath(root, file.path), stat = lstatSync(path);
  if (!stat.isFile() || stat.size !== file.bytes) throw new Error("optional artifact file missing or damaged");
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`, previous = checked.get(path);
  if (!read && previous?.stamp === stamp && previous.digest === file.sha256) return Buffer.alloc(0);
  const bytes = readFileSync(path);
  const digest = previous?.stamp === stamp ? previous.digest : artifactHash(bytes);
  if (digest !== file.sha256) throw new Error("optional artifact checksum mismatch");
  checked.set(path, { stamp, digest }); return bytes;
}

/** Whether this exact package is fully present: its receipt and every pinned byte. */
export function optionalPayloadValid(stateDir: string, artifact: OptionalArtifact): boolean {
  try {
    const root = optionalRoot(stateDir, artifact), receipt = optionalPath(root, ".installed.json");
    if (lstatSync(receipt).size > 1024) return false;
    const value = JSON.parse(readFileSync(receipt, "utf8"));
    if (value.id !== artifact.id || value.sha256 !== artifact.sha256 || value.version !== artifact.version) return false;
    for (const file of artifact.files) verifiedFile(root, file);
    return true;
  } catch { return false; }
}

function activeSha(stateDir: string, id: string): string | null {
  try {
    const path = optionalPath(pluginsRoot(stateDir), `${id}/active.json`);
    if (lstatSync(path).size > 1024) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    return typeof value.sha256 === "string" ? value.sha256 : null;
  } catch { return null; }
}

/** Mark an installed package as the one in use (after it was stored and verified). */
export function activateOptional(stateDir: string, artifact: OptionalArtifact): void {
  const path = optionalPath(pluginsRoot(stateDir), `${artifact.id}/active.json`), temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ sha256: artifact.sha256, version: artifact.version }), { mode: 0o600 }); renameSync(temp, path);
}

/**
 * The installed package of a plugin: the active one when it is trusted and intact, else (an install made before
 * `active.json`, or an interrupted update) the newest intact trusted package on disk; null when none is.
 */
export function optionalInstalledArtifact(stateDir: string, id: string): OptionalArtifact | null {
  if (!isOptionalId(id)) return null;
  try { if (!existsSync(optionalPath(pluginsRoot(stateDir), id))) return null; } catch { return null; }
  const trusted = trustedArtifacts(stateDir, id), active = activeSha(stateDir, id);
  const ordered = [...trusted.filter(row => row.sha256 === active), ...trusted.filter(row => row.sha256 !== active).sort((a, b) => compareVersions(b.version, a.version))];
  return ordered.find(row => optionalPayloadValid(stateDir, row)) ?? null;
}

/** A marker from an older release is insufficient: the entire trusted payload must exist. */
export function optionalInstalled(stateDir: string, id: string): boolean {
  return optionalInstalledArtifact(stateDir, id) !== null;
}

/** This is the only executable loader. Both the entry and all bytes are trusted and checked. */
export function loadOptionalModule(stateDir: string, id: string): unknown {
  const artifact = optionalInstalledArtifact(stateDir, id);
  if (!artifact) throw new Error(`Download ${id} from the extension marketplace first`);
  // The payload resolves @xueness/* through this link; repair it if the core moved since the install.
  try { linkCoreDependencies(pluginsRoot(stateDir)); } catch { /* the import below reports what is missing */ }
  return requireModule(join(optionalRoot(stateDir, artifact), "backend/src/index.ts"));
}

/** Fixed frontend file names share the core React runtime through relative ESM imports. */
export function optionalAsset(stateDir: string, name: string, allowed?: (id: OptionalId) => boolean): Buffer | null {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) return null;
  for (const id of OPTIONAL_IDS) {
    if (allowed && !allowed(id)) continue;
    const artifact = optionalInstalledArtifact(stateDir, id), file = artifact?.files.find(item => item.path === `frontend/${name}`);
    if (artifact && file) return verifiedFile(optionalRoot(stateDir, artifact), file, true);
  }
  return null;
}

/** Link destination is computed from the signed-in host's own core dependency tree. */
export function coreNodeModules(): string {
  for (let path = import.meta.dirname; ; path = dirname(path)) {
    if (existsSync(join(path, "node_modules/@xueness/contracts/package.json"))) return realpathSync.native(join(path, "node_modules"));
    if (dirname(path) === path) throw new Error("core dependency directory missing");
  }
}

/**
 * `optional-plugins/node_modules` links installed plugins to this host's core
 * dependencies. A link left by a moved, upgraded or other checkout (or one whose
 * target is gone) is replaced; anything that is not a link is refused.
 */
export function linkCoreDependencies(parent: string): void {
  const link = join(parent, "node_modules"), core = coreNodeModules();
  let isLink: boolean | null = null;
  try { isLink = lstatSync(link).isSymbolicLink(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (isLink === false) throw new Error("optional dependency link is invalid");
  if (isLink) {
    let target: string | null = null;
    try { target = realpathSync.native(link); } catch { /* dangling */ }
    if (target === core) return;
    unlinkSync(link);
  }
  symlinkSync(core, link, process.platform === "win32" ? "junction" : "dir");
}
