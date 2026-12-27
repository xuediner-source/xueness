/**
 * Official executable artifacts: trusted only when this build pins them or the signed marketplace index lists them
 * (kernel `optional-packages.ts`), independently of market data. The index is fetched from the official repository
 * when the marketplace is listed (at most every 30 minutes unless asked), and kept only when it verifies.
 */
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { open as openAsync, rm as rmAsync } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, gunzipSync } from "node:zlib";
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
const PATH_RE = /^(?:backend\/(?:src|assets)\/|backend\/package\.json$|backend\/manifest\.json$|frontend\/)/;

function validArtifactFilePath(path: string): boolean {
  return PATH_RE.test(path) && !path.split("/").some((part) => !part || part === "." || part === ".." || /[\\:\x00-\x1f]/.test(part));
}

/** GitHub's file host answers 503 for moments at a time; waits before each further try, in ms. */
const BUSY = new Set([429, 502, 503, 504]), BUSY_WAITS = [700, 1500, 3000];
async function officialResponse(url: string, timeoutMs: number): Promise<Response & { body: ReadableStream<Uint8Array> }> {
  for (let turn = 0; ; turn += 1) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/octet-stream" } });
    if (response.ok && response.body) return response as Response & { body: ReadableStream<Uint8Array> };
    const wait = BUSY.has(response.status) ? BUSY_WAITS[turn] : undefined; await response.body?.cancel().catch(() => undefined);
    if (wait === undefined) throw new Error(`GitHub download failed (${response.status})`);
    await new Promise((done) => setTimeout(done, wait));
  }
}
async function boundedDownload(url: string, limit: number, timeoutMs: number): Promise<Buffer> {
  if (!url.startsWith("https://raw.githubusercontent.com/xuediner-source/xueness-marketplace/main/")) throw new Error("untrusted artifact origin");
  const response = await officialResponse(url, timeoutMs);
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
 * directory unless `force`; a failure (offline, GitHub down) does not poison the throttle cache.
 */
export async function refreshOfficialIndex(stateDir: string, options: { force?: boolean; download?: IndexDownload; now?: number } = {}): Promise<string> {
  const key = resolve(stateDir), now = options.now ?? Date.now(), last = refreshed.get(key);
  if (last?.pending) return last.pending;
  if (last && !options.force && now - last.at < INDEX_REFRESH_MS) return "skipped";
  const pending = (options.download ?? downloadIndex)().then(
    (text) => { const status = storeOptionalIndex(stateDir, text); refreshed.set(key, { at: now, pending: null }); return status; },
    () => { if (last) refreshed.set(key, { at: last.at, pending: null }); else refreshed.delete(key); return "unreachable"; },
  );
  refreshed.set(key, { at: last?.at ?? 0, pending });
  return pending;
}

function privateDirectory(root: string, relative: string): string {
  const path = optionalPath(root, relative); mkdirSync(path, { recursive: true, mode: 0o700 }); protectPrivateDirectory(path); return path;
}

function privateFile(path: string, bytes: Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try { protectPrivateFile(fd); writeAll(fd, bytes); } finally { closeSync(fd); }
}

/** Stream JSON pull-reader over a 256 KB window so large base64 payloads never enter V8 string heap. */
class JsonFileCursor {
  private readonly fh: Awaited<ReturnType<typeof openAsync>>;
  private readonly buf = Buffer.allocUnsafe(256 * 1024);
  private pos = 0;
  private len = 0;
  private eof = false;

  constructor(fh: Awaited<ReturnType<typeof openAsync>>) { this.fh = fh; }

  private async fill(): Promise<boolean> {
    if (this.pos < this.len) return true;
    if (this.eof) return false;
    const { bytesRead } = await this.fh.read(this.buf, 0, this.buf.length, null);
    this.pos = 0; this.len = bytesRead;
    if (bytesRead === 0) { this.eof = true; return false; }
    return true;
  }

  async peek(): Promise<number> { return (await this.fill()) ? this.buf[this.pos]! : -1; }
  async next(): Promise<number> { return (await this.fill()) ? this.buf[this.pos++]! : -1; }

  async skipWs(): Promise<number> {
    for (;;) {
      const ch = await this.peek();
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) { this.pos += 1; continue; }
      return ch;
    }
  }

  async expect(code: number): Promise<void> {
    if (await this.skipWs() !== code) throw new Error("invalid official artifact");
    this.pos += 1;
  }

  async readString(maxLen: number): Promise<string> {
    await this.expect(0x22);
    const bytes: number[] = [];
    for (;;) {
      const ch = await this.next();
      if (ch < 0) throw new Error("invalid official artifact");
      if (ch === 0x22) return JSON.parse(`"${Buffer.from(bytes).toString("utf8")}"`) as string;
      bytes.push(ch);
      if (ch === 0x5c) { const esc = await this.next(); if (esc < 0) throw new Error("invalid official artifact"); bytes.push(esc); }
      if (bytes.length > maxLen) throw new Error("invalid official artifact");
    }
  }

  async skipValue(): Promise<void> {
    const ch = await this.skipWs();
    if (ch === 0x22) { await this.readString(65_536); return; }
    if (ch === 0x7b || ch === 0x5b) {
      const close = ch === 0x7b ? 0x7d : 0x5d;
      this.pos += 1;
      if (await this.skipWs() === close) { this.pos += 1; return; }
      for (;;) {
        if (close === 0x7d) { await this.readString(1024); await this.expect(0x3a); }
        await this.skipValue();
        const sep = await this.skipWs();
        if (sep === 0x2c) { this.pos += 1; continue; }
        if (sep === close) { this.pos += 1; return; }
        throw new Error("invalid official artifact");
      }
    }
    for (;;) {
      const c = await this.peek();
      if (c < 0 || c === 0x2c || c === 0x7d || c === 0x5d || c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) return;
      this.pos += 1;
    }
  }

  async streamBase64ToFile(targetPath: string, expectedBytes: number, expectedSha: string): Promise<void> {
    await this.expect(0x22);
    const out = await openAsync(targetPath, "wx", 0o600);
    const hash = createHash("sha256");
    let written = 0, carry = "";
    try {
      protectPrivateFile(out.fd);
      const flush = async (block: string): Promise<void> => {
        if (!block) return;
        const decoded = Buffer.from(block, "base64");
        written += decoded.length;
        if (written > expectedBytes) throw new Error("artifact file checksum mismatch");
        hash.update(decoded);
        let offset = 0;
        while (offset < decoded.length) {
          const { bytesWritten } = await out.write(decoded, offset, decoded.length - offset);
          if (bytesWritten <= 0) throw new Error("artifact write made no progress");
          offset += bytesWritten;
        }
      };
      for (;;) {
        if (!await this.fill()) throw new Error("invalid official artifact");
        const quote = this.buf.indexOf(0x22, this.pos);
        const end = quote === -1 || quote >= this.len ? this.len : quote;
        const slice = this.buf.toString("ascii", this.pos, end);
        if (slice.includes("\\")) throw new Error("invalid artifact file");
        this.pos = end;
        const combined = carry + slice;
        if (quote !== -1 && quote < this.len) {
          this.pos += 1;
          await flush(combined);
          break;
        }
        const cut = combined.length - (combined.length % 4);
        if (cut > 0) await flush(combined.slice(0, cut));
        carry = combined.slice(cut);
      }
      if (written !== expectedBytes || hash.digest("hex") !== expectedSha) throw new Error("artifact file checksum mismatch");
    } finally { await out.close(); }
  }
}

async function extractStreamingPayload(payloadPath: string, stage: string, artifact: OptionalArtifact): Promise<void> {
  const fh = await openAsync(payloadPath, "r");
  try {
    const cur = new JsonFileCursor(fh);
    let seenId: string | null = null, seenVersion: string | null = null, fileCount = -1;
    await cur.expect(0x7b);
    if (await cur.skipWs() !== 0x7d) {
      for (;;) {
        const key = await cur.readString(256);
        await cur.expect(0x3a);
        if (key === "id") seenId = await cur.readString(256);
        else if (key === "version") seenVersion = await cur.readString(128);
        else if (key === "files") {
          await cur.expect(0x5b);
          fileCount = 0;
          if (await cur.skipWs() !== 0x5d) {
            for (;;) {
              if (fileCount >= artifact.files.length) throw new Error("invalid official artifact");
              const entry = artifact.files[fileCount]!;
              if (!validArtifactFilePath(entry.path)) throw new Error("invalid artifact file");
              const target = optionalPath(stage, entry.path);
              privateDirectory(stage, dirname(entry.path));
              await cur.expect(0x7b);
              let filePath: string | null = null, wroteContent = false;
              const tempTarget = join(stage, `.file-${fileCount}`);
              if (await cur.skipWs() !== 0x7d) {
                for (;;) {
                  const fk = await cur.readString(256);
                  await cur.expect(0x3a);
                  if (fk === "path") {
                    filePath = await cur.readString(1024);
                    if (filePath !== entry.path) throw new Error("invalid artifact file");
                  } else if (fk === "content") {
                    if (wroteContent) throw new Error("invalid artifact file");
                    await cur.streamBase64ToFile(filePath !== null ? target : tempTarget, entry.bytes, entry.sha256);
                    wroteContent = true;
                  } else await cur.skipValue();
                  const fsep = await cur.skipWs();
                  if (fsep === 0x2c) { await cur.next(); continue; }
                  if (fsep === 0x7d) { await cur.next(); break; }
                  throw new Error("invalid official artifact");
                }
              } else await cur.next();
              if (filePath !== entry.path || !wroteContent) throw new Error("invalid artifact file");
              if (existsSync(tempTarget)) renameSync(tempTarget, target);
              if (entry.executable && process.platform !== "win32") chmodSync(target, 0o700);
              fileCount += 1;
              const asep = await cur.skipWs();
              if (asep === 0x2c) { await cur.next(); continue; }
              if (asep === 0x5d) { await cur.next(); break; }
              throw new Error("invalid official artifact");
            }
          } else await cur.next();
        } else await cur.skipValue();
        const sep = await cur.skipWs();
        if (sep === 0x2c) { await cur.next(); continue; }
        if (sep === 0x7d) { await cur.next(); break; }
        throw new Error("invalid official artifact");
      }
    }
    if (seenId !== artifact.id || seenVersion !== artifact.version || fileCount !== artifact.files.length) throw new Error("invalid official artifact");
  } finally { await fh.close(); }
}

/** Stream-decompresses, verifies SHA-256, and writes files one-by-one without holding the payload in RAM. */
export async function storeOfficialArtifactAsync(stateDir: string, artifact: OptionalArtifact, source: Buffer | Readable): Promise<void> {
  const parent = privateDirectory(stateDir, "optional-plugins");
  linkCoreDependencies(parent);
  const stageName = `.staging-${randomUUID()}`, stage = privateDirectory(parent, stageName);
  const payloadPath = join(stage, ".payload.json");
  try {
    const out = await openAsync(payloadPath, "wx", 0o600);
    const hash = createHash("sha256");
    let plainBytes = 0;
    try {
      protectPrivateFile(out.fd);
      const input = Buffer.isBuffer(source) ? Readable.from((function* () {
        for (let off = 0; off < source.length; off += 256 * 1024) yield source.subarray(off, Math.min(source.length, off + 256 * 1024));
      })()) : source;
      const gunzip = createGunzip({ maxOutputLength: Math.min(MAX_PAYLOAD_BYTES, artifact.bytes + 1) });
      const writeChunk = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          plainBytes += chunk.length;
          if (plainBytes > artifact.bytes) { cb(new Error("official artifact checksum mismatch")); return; }
          hash.update(chunk);
          void out.write(chunk).then(() => cb(), cb);
        },
      });
      await pipeline(input, gunzip, writeChunk);
    } finally { await out.close(); }
    if (plainBytes !== artifact.bytes || hash.digest("hex") !== artifact.sha256) throw new Error("official artifact checksum mismatch");
    await extractStreamingPayload(payloadPath, stage, artifact);
    await rmAsync(payloadPath, { force: true });
    privateFile(join(stage, ".installed.json"), Buffer.from(JSON.stringify({ id: artifact.id, version: artifact.version, sha256: artifact.sha256 })));
    privateDirectory(parent, artifact.id);
    const target = optionalRoot(stateDir, artifact);
    if (existsSync(target) && !optionalPayloadValid(stateDir, artifact)) rmSync(target, { recursive: true, force: true });
    if (!existsSync(target)) renameSync(stage, target);
  } finally {
    if (dirname(resolve(stage)) !== resolve(parent)) throw new Error("invalid staging cleanup");
    optionalPath(parent, stageName);
    await rmAsync(stage, { recursive: true, force: true }).catch(() => {});
  }
}

/** Sync fallback for direct callers: decodes and writes one file at a time. */
export function storeOfficialArtifact(stateDir: string, artifact: OptionalArtifact, compressed: Buffer): void {
  const plain = gunzipSync(compressed, { maxOutputLength: Math.min(MAX_PAYLOAD_BYTES, artifact.bytes + 1) });
  if (plain.length !== artifact.bytes || artifactHash(plain) !== artifact.sha256) throw new Error("official artifact checksum mismatch");
  const value = JSON.parse(plain.toString("utf8"));
  if (value.id !== artifact.id || value.version !== artifact.version || !Array.isArray(value.files) || value.files.length !== artifact.files.length) throw new Error("invalid official artifact");
  const parent = privateDirectory(stateDir, "optional-plugins");
  linkCoreDependencies(parent);
  const stageName = `.staging-${randomUUID()}`, stage = privateDirectory(parent, stageName);
  try {
    for (let index = 0; index < artifact.files.length; index += 1) {
      const entry = artifact.files[index]!, row = value.files[index];
      if (!row || row.path !== entry.path || !validArtifactFilePath(entry.path) || typeof row.content !== "string") throw new Error("invalid artifact file");
      const bytes = Buffer.from(row.content, "base64");
      row.content = "";
      if (bytes.length !== entry.bytes || artifactHash(bytes) !== entry.sha256) throw new Error("artifact file checksum mismatch");
      const target = optionalPath(stage, entry.path); privateDirectory(stage, dirname(entry.path));
      privateFile(target, bytes);
      if (entry.executable && process.platform !== "win32") chmodSync(target, 0o700);
    }
    privateFile(join(stage, ".installed.json"), Buffer.from(JSON.stringify({ id: artifact.id, version: artifact.version, sha256: artifact.sha256 })));
    privateDirectory(parent, artifact.id);
    const target = optionalRoot(stateDir, artifact);
    if (existsSync(target) && !optionalPayloadValid(stateDir, artifact)) rmSync(target, { recursive: true, force: true });
    if (!existsSync(target)) renameSync(stage, target);
  } finally {
    if (dirname(resolve(stage)) !== resolve(parent)) throw new Error("invalid staging cleanup");
    optionalPath(parent, stageName); rmSync(stage, { recursive: true, force: true });
  }
}

function removeDirBestEffort(directory: string, name: string): void {
  const target = optionalPath(directory, name);
  try { rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); return; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (process.platform === "win32" && ["EBUSY", "EPERM", "EACCES"].includes(code) && !name.startsWith(".removing-")) {
      try { renameSync(target, optionalPath(directory, `.removing-${randomUUID()}`)); return; } catch { /* retry next install */ }
    }
  }
}

async function streamOfficialDownload(artifact: OptionalArtifact): Promise<Readable> {
  if (!artifact.url.startsWith(OFFICIAL_ARTIFACT_ORIGIN)) throw new Error("untrusted artifact origin");
  const response = await officialResponse(artifact.url, 600_000);
  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > MAX_DOWNLOAD_BYTES) { cb(new Error("download exceeds the size limit")); return; }
      cb(null, chunk);
    },
  });
  return Readable.fromWeb(response.body as never).pipe(meter);
}

/** Download, verify and stage the newest trusted package on disk without switching `active.json` yet. */
export async function stageOfficialArtifact(stateDir: string, packageId: string, download?: ArtifactDownload): Promise<{ artifact: OptionalArtifact; existed: boolean }> {
  const artifact = optionalLatestByPackage(stateDir, packageId);
  if (!artifact) throw new Error("unknown official plugin");
  const existed = existsSync(optionalRoot(stateDir, artifact));
  const source = download && download !== downloadArtifact ? await download(artifact) : await streamOfficialDownload(artifact);
  await storeOfficialArtifactAsync(stateDir, artifact, source);
  return { artifact, existed };
}

/** Switch `active.json` to the staged artifact and prune older packages and Windows `.removing-*` orphans. */
export function activateOfficialArtifact(stateDir: string, artifact: OptionalArtifact): void {
  activateOptional(stateDir, artifact);
  const directory = optionalPath(join(resolve(stateDir), "optional-plugins"), artifact.id);
  for (const name of readdirSync(directory)) {
    if ((/^[0-9a-f]{64}$/.test(name) && name !== artifact.sha256) || name.startsWith(".removing-")) removeDirBestEffort(directory, name);
  }
}

/** Roll back a newly staged package if manifest persistence failed before activation. */
export function rollbackStagedArtifact(stateDir: string, staged: { artifact: OptionalArtifact; existed: boolean }): void {
  if (staged.existed) return;
  const directory = optionalPath(join(resolve(stateDir), "optional-plugins"), staged.artifact.id);
  if (existsSync(directory)) removeDirBestEffort(directory, staged.artifact.sha256);
}

/** Install the newest trusted package this host can run, switch to it, and drop the plugin's older packages. */
export async function fetchOfficialArtifact(stateDir: string, packageId: string, download: ArtifactDownload = downloadArtifact): Promise<OptionalArtifact> {
  const { artifact } = await stageOfficialArtifact(stateDir, packageId, download);
  activateOfficialArtifact(stateDir, artifact);
  return artifact;
}

export function removeOfficialArtifact(stateDir: string, packageId: string): void {
  const artifact = optionalArtifactByPackage(packageId);
  if (!artifact) return;
  const directory = optionalPath(join(resolve(stateDir), "optional-plugins"), artifact.id);
  if (!existsSync(directory)) return;
  const activeFile = optionalPath(directory, "active.json");
  if (existsSync(activeFile)) { try { rmSync(activeFile, { force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* ignore */ } }
  for (const name of readdirSync(directory)) {
    if (/^[0-9a-f]{64}$/.test(name) || name.startsWith(".removing-") || name.startsWith(".staging-")) removeDirBestEffort(directory, name);
  }
}
