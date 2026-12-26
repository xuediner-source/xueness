/**
 * The web UI bundle, ported from `do_GET` in `xueness/web.py`: `/` and
 * `/index.html`, Vite's named files under `/assets/` (name pattern, suffix
 * allowlist, the resolved file must sit directly in the assets directory),
 * and a fixed allowlist of root files. Not a general file server.
 *
 * Content types are a fixed table instead of the host's mimetypes database,
 * so fonts are `font/*` on every machine (Python answers
 * application/octet-stream where /etc/mime.types lacks them).
 */
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip as gzipLater } from "node:zlib";

export const ASSET_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".ico": "image/vnd.microsoft.icon", ".wasm": "application/wasm", ".mp3": "audio/mpeg",
});

export const ROOT_FILES: Readonly<Record<string, readonly [string, string]>> = Object.freeze({
  "/xueness-mark.svg": ["xueness-mark.svg", "image/svg+xml"],
  "/favicon.ico": ["favicon.ico", "image/x-icon"],
  "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
  "/icon_512@2x.png": ["icon_512@2x.png", "image/png"],
  "/third-party-notices.txt": ["third-party-notices.txt", "text/plain; charset=utf-8"],
});

export interface StaticRequestHeaders {
  ifNoneMatch?: string | null;
  acceptEncoding?: string | null;
}

export type StaticResponse =
  | { kind: "file"; status: 200; body: Buffer; contentType: string; headers?: Record<string, string> }
  | { kind: "not-modified"; status: 304; headers: Record<string, string> }
  | { kind: "error"; status: 404 | 503; payload: { error: string } };

/** Off the main thread: a page that opens asks for a hundred files at once, and conversations wait behind them. */
const gzipped: (body: Buffer) => Promise<Buffer> = promisify(gzipLater);

interface CachedAsset {
  stamp: string;
  etag: string;
  body: Buffer;
  gzip: Buffer | null;
  bytes: number;
}

const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const GZIP_MIN_BYTES = 1024;
const HASHED_ASSET = /-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+$/;
const assetCache = new Map<string, CachedAsset>();
let cacheBytes = 0;

function isCompressible(contentType: string): boolean {
  return contentType.startsWith("text/") || contentType === "image/svg+xml" || contentType === "application/wasm";
}

function acceptsGzip(header: string | null | undefined): boolean {
  if (!header) return false;
  return /\bgzip\b(?!\s*;\s*q\s*=\s*0(?:\.0+)?\b)/i.test(header);
}

function matchesEtag(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  for (const raw of ifNoneMatch.split(",")) {
    const tag = raw.trim();
    if (tag === "*" || tag === etag || tag.replace(/^W\//, "") === etag) return true;
  }
  return false;
}

function cacheAsset(key: string, entry: CachedAsset): void {
  const existing = assetCache.get(key);
  if (existing) { cacheBytes -= existing.bytes; assetCache.delete(key); }
  if (entry.bytes > MAX_CACHE_BYTES / 2) return;
  while (assetCache.size >= MAX_CACHE_ENTRIES || cacheBytes + entry.bytes > MAX_CACHE_BYTES) {
    const oldest = assetCache.entries().next().value as [string, CachedAsset] | undefined;
    if (!oldest) break;
    cacheBytes -= oldest[1].bytes;
    assetCache.delete(oldest[0]);
  }
  assetCache.set(key, entry);
  cacheBytes += entry.bytes;
}

async function loadCachedAsset(path: string, compressible: boolean): Promise<CachedAsset | null> {
  let info;
  try { info = await stat(path, { bigint: true }); } catch { return null; }
  if (!info.isFile()) return null;
  const stamp = `${info.ino}:${info.size}:${info.mtimeNs}`;
  const cached = assetCache.get(path);
  if (cached?.stamp === stamp) {
    assetCache.delete(path);
    assetCache.set(path, cached);
    return cached;
  }
  let body: Buffer;
  try { body = await readFile(path); } catch { return null; }
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
  let gzip: Buffer | null = null;
  if (compressible && body.length >= GZIP_MIN_BYTES) {
    const compressed = await gzipped(body);
    if (compressed.length < body.length) gzip = compressed;
  }
  const entry: CachedAsset = { stamp, etag, body, gzip, bytes: body.length + (gzip?.length ?? 0) };
  cacheAsset(path, entry);
  return entry;
}

export function isStaticPath(path: string): boolean {
  return path === "/" || path === "/index.html" || path.startsWith("/assets/") || path in ROOT_FILES;
}

/** `Path.resolve()` (non-strict): real path of the deepest existing ancestor. */
async function resolvePath(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(await resolvePath(parent), basename(absolute));
  }
}

const NOT_FOUND = { kind: "error", status: 404, payload: { error: "not found" } } as const;

async function fileOrNotFound(path: string, contentType: string): Promise<StaticResponse> {
  try {
    return { kind: "file", status: 200, body: await readFile(path), contentType };
  } catch {
    return NOT_FOUND;
  }
}

export async function serveStatic(
  path: string,
  webappDir: string,
  optionalAsset?: (name: string) => Buffer | null,
  headers: StaticRequestHeaders = {},
  rootFile = "index.html",
): Promise<StaticResponse | null> {
  if (path === "/" || path === "/index.html") {
    try {
      const page = path === "/" && /^[a-z]+\.html$/.test(rootFile) ? rootFile : "index.html";
      return { kind: "file", status: 200, body: await readFile(join(webappDir, page)), contentType: "text/html; charset=utf-8" };
    } catch {
      return { kind: "error", status: 503, payload: { error: "ui asset missing" } };
    }
  }
  if (path.startsWith("/assets/")) {
    const name = path.slice("/assets/".length);
    if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) return NOT_FOUND;
    const root = await resolvePath(join(webappDir, "assets"));
    const asset = await resolvePath(join(root, name));
    const type = ASSET_TYPES[extname(basename(asset))];
    if (dirname(asset) !== root || !type) return NOT_FOUND;
    const compressible = isCompressible(type);
    const cached = await loadCachedAsset(asset, compressible);
    if (cached) {
      const cacheControl = HASHED_ASSET.test(name) ? "public, max-age=31536000, immutable" : "no-cache";
      const baseHeaders: Record<string, string> = {
        ETag: cached.etag,
        "Cache-Control": cacheControl,
        ...(compressible ? { Vary: "Accept-Encoding" } : {}),
      };
      if (matchesEtag(headers.ifNoneMatch, cached.etag)) {
        return { kind: "not-modified", status: 304, headers: baseHeaders };
      }
      if (cached.gzip && acceptsGzip(headers.acceptEncoding)) {
        return { kind: "file", status: 200, body: cached.gzip, contentType: type, headers: { ...baseHeaders, "Content-Encoding": "gzip" } };
      }
      return { kind: "file", status: 200, body: cached.body, contentType: type, headers: baseHeaders };
    }
    const downloaded = optionalAsset?.(name);
    if (!downloaded) return NOT_FOUND;
    if (compressible && downloaded.length >= GZIP_MIN_BYTES && acceptsGzip(headers.acceptEncoding)) {
      const compressed = await gzipped(downloaded);
      if (compressed.length < downloaded.length) {
        return { kind: "file", status: 200, body: compressed, contentType: type, headers: { "Cache-Control": "no-store", "Content-Encoding": "gzip", Vary: "Accept-Encoding" } };
      }
    }
    return { kind: "file", status: 200, body: downloaded, contentType: type, headers: { "Cache-Control": "no-store" } };
  }
  const entry = ROOT_FILES[path];
  if (entry) {
    const root = await resolvePath(webappDir);
    const file = await resolvePath(join(root, entry[0]));
    if (dirname(file) !== root) return NOT_FOUND;
    return fileOrNotFound(file, entry[1]);
  }
  return null;
}
