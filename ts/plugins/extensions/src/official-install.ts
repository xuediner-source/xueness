/**
 * Official executable artifacts: trusted only when this build pins them or the signed marketplace index lists them
 * (kernel `optional-packages.ts`), independently of market data. The index is fetched from the official repository
 * when the marketplace is listed (at most every 30 minutes unless asked), and kept only when it verifies.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  activateOptional, artifactHash, linkCoreDependencies, MAX_INDEX_BYTES, OFFICIAL_PACKAGE_ORIGIN, OPTIONAL_INDEX_URL, optionalArtifactByPackage,
  optionalLatestByPackage, optionalPath, optionalPayloadValid, optionalRoot, storeOptionalIndex, type OptionalArtifact,
} from "@xueness/kernel";
import { protectPrivateDirectory, protectPrivateFile, writeAll } from "@xueness/sessions";

export type ArtifactDownload = (artifact: OptionalArtifact) => Promise<Buffer>;
export type IndexDownload = () => Promise<string>;

/** The official plugin repository. Packages are fetched from here only, and only when the user installs one. */
export const OFFICIAL_ARTIFACT_ORIGIN = OFFICIAL_PACKAGE_ORIGIN;
/** Packages that carry a native program (magpie, about 55 MB compressed) stay under GitHub's 100 MB file limit. */
const MAX_DOWNLOAD_BYTES = 96 * 1024 * 1024;
/** The decompressed JSON holds base64 file contents: a 105 MB program is about 140 MB here. */
const MAX_PAYLOAD_BYTES = 192 * 1024 * 1024;
const INDEX_REFRESH_MS = 30 * 60 * 1000;

async function boundedDownload(url: string, limit: number, timeoutMs: number): Promise<Buffer> {
  if (!url.startsWith("https://raw.githubusercontent.com/xuediner-source/xueness-marketplace/main/")) throw new Error("untrusted artifact origin");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/octet-stream" } });
  if (!response.ok || !response.body) throw new Error(`GitHub download failed (${response.status})`);
  const chunks: Uint8Array[] = []; let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error("download exceeds the size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

export async function downloadArtifact(artifact: OptionalArtifact): Promise<Buffer> {
  if (!artifact.url.startsWith(OFFICIAL_ARTIFACT_ORIGIN)) throw new Error("untrusted artifact origin");
  return boundedDownload(artifact.url, MAX_DOWNLOAD_BYTES, 600_000);
}

export const downloadIndex: IndexDownload = async () => (await boundedDownload(OPTIONAL_INDEX_URL, MAX_INDEX_BYTES, 20_000)).toString("utf8");

const refreshed = new Map<string, { at: number; pending: Promise<string> | null }>();
/**
 * Fetch the signed index and keep it when it verifies and is not older than the kept one. Throttled per state
 * directory unless `force`; a failure (offline, GitHub down) leaves the kept index as it was.
 */
export async function refreshOfficialIndex(stateDir: string, options: { force?: boolean; download?: IndexDownload; now?: number } = {}): Promise<string> {
  const key = resolve(stateDir), now = options.now ?? Date.now(), last = refreshed.get(key);
  if (last?.pending) return last.pending;
  if (last && !options.force && now - last.at < INDEX_REFRESH_MS) return "skipped";
  const pending = (options.download ?? downloadIndex)().then(text => storeOptionalIndex(stateDir, text), () => "unreachable")
    .finally(() => refreshed.set(key, { at: now, pending: null }));
  refreshed.set(key, { at: now, pending });
  return pending;
}

function privateDirectory(root: string, relative: string): string {
  const path = optionalPath(root, relative); mkdirSync(path, { recursive: true, mode: 0o700 }); protectPrivateDirectory(path); return path;
}

function privateFile(path: string, bytes: Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try { protectPrivateFile(fd); writeAll(fd, bytes); } finally { closeSync(fd); }
}

/** Checks every byte before publishing the directory. Nothing is evaluated here. */
export function storeOfficialArtifact(stateDir: string, artifact: OptionalArtifact, compressed: Buffer): void {
  // `sha256` and `bytes` pin the decompressed payload; the output bound keeps a hostile stream from expanding unchecked.
  const plain = gunzipSync(compressed, { maxOutputLength: Math.min(MAX_PAYLOAD_BYTES, artifact.bytes + 1) });
  if (plain.length !== artifact.bytes || artifactHash(plain) !== artifact.sha256) throw new Error("official artifact checksum mismatch");
  const value = JSON.parse(plain.toString("utf8"));
  if (value.id !== artifact.id || value.version !== artifact.version || !Array.isArray(value.files) || value.files.length !== artifact.files.length) throw new Error("invalid official artifact");
  const files = artifact.files.map((entry, index) => {
    const row = value.files[index];
    if (!row || row.path !== entry.path || !/^(?:backend\/(?:src|assets)\/|backend\/package\.json$|backend\/manifest\.json$|frontend\/)/.test(entry.path)
      || entry.path.split("/").some(part => !part || part === "." || part === ".." || /[\\:\x00-\x1f]/.test(part)) || typeof row.content !== "string") throw new Error("invalid artifact file");
    const bytes = Buffer.from(row.content, "base64");
    if (bytes.length !== entry.bytes || artifactHash(bytes) !== entry.sha256) throw new Error("artifact file checksum mismatch");
    return { entry, bytes };
  });
  const parent = privateDirectory(stateDir, "optional-plugins");
  linkCoreDependencies(parent);
  const stageName = `.staging-${randomUUID()}`, stage = privateDirectory(parent, stageName);
  try {
    for (const { entry, bytes } of files) {
      const target = optionalPath(stage, entry.path); privateDirectory(stage, dirname(entry.path));
      privateFile(target, bytes);
      if (entry.executable && process.platform !== "win32") chmodSync(target, 0o700);
    }
    const receipt = join(stage, ".installed.json");
    privateFile(receipt, Buffer.from(JSON.stringify({ id: artifact.id, version: artifact.version, sha256: artifact.sha256 })));
    privateDirectory(parent, artifact.id);
    const target = optionalRoot(stateDir, artifact);
    // An intact copy of this exact package stays; a damaged one is replaced by the checked bytes.
    if (existsSync(target) && !optionalPayloadValid(stateDir, artifact)) rmSync(target, { recursive: true, force: true });
    if (!existsSync(target)) renameSync(stage, target);
  } finally {
    if (dirname(resolve(stage)) !== resolve(parent)) throw new Error("invalid staging cleanup");
    optionalPath(parent, stageName); rmSync(stage, { recursive: true, force: true });
  }
}

/** Install the newest trusted package this host can run, switch to it, and drop the plugin's older packages. */
export async function fetchOfficialArtifact(stateDir: string, packageId: string, download: ArtifactDownload = downloadArtifact): Promise<OptionalArtifact> {
  const artifact = optionalLatestByPackage(stateDir, packageId);
  if (!artifact) throw new Error("unknown official plugin");
  storeOfficialArtifact(stateDir, artifact, await download(artifact));
  activateOptional(stateDir, artifact);
  const directory = optionalPath(join(resolve(stateDir), "optional-plugins"), artifact.id);
  for (const name of readdirSync(directory)) {
    // Older packages of this plugin: a running process may still hold one, so a failed removal is retried next time.
    if (/^[0-9a-f]{64}$/.test(name) && name !== artifact.sha256) try { rmSync(optionalPath(directory, name), { recursive: true, force: true }); } catch { /* next install */ }
  }
  return artifact;
}

export function removeOfficialArtifact(stateDir: string, packageId: string): void {
  const artifact = optionalArtifactByPackage(packageId);
  if (!artifact) return;
  const directory = optionalPath(join(resolve(stateDir), "optional-plugins"), artifact.id);
  if (!existsSync(directory)) return;
  // Every installed package of this plugin and its active marker; nothing else in the folder.
  for (const name of readdirSync(directory)) {
    if (/^[0-9a-f]{64}$/.test(name) || name === "active.json") rmSync(optionalPath(directory, name), { recursive: true, force: true });
  }
}
