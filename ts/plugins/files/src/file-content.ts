/**
 * A workspace file as it is, for the page to show: pictures, sound, video and PDF. `/file` puts small ones into JSON, which
 * keeps a photo of a few megabytes out; here a picture goes out whole, and a video in the parts the player asks for.
 */
import { open, stat } from "node:fs/promises";
import { extname } from "node:path";
import { PyValueError } from "@xueness/contracts";
import type { DirectoryReply } from "./directory-http.ts";
import { pathIn } from "./preview.ts";

export type MediaKind = "image" | "audio" | "video" | "pdf";
const TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png", ".apng": "image/apng", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".ogv": "video/ogg", ".pdf": "application/pdf",
};
export const mediaMime = (path: string): string | null => TYPES[extname(path).toLowerCase()] ?? null;
const kindOf = (mime: string): MediaKind => mime === "application/pdf" ? "pdf" : mime.split("/")[0] as MediaKind;

/** Sent in one piece at most, and in one part of a longer file. */
export const MAX_WHOLE = 64 * 1024 * 1024, MAX_PART = 4 * 1024 * 1024;
/** Opened by itself, an SVG or a PDF is a document of this origin; it may show itself and nothing else. */
const HEADERS: Readonly<Record<string, string>> = { "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'; sandbox" };

export interface MediaFacts { path: string; size: number; truncated: false; media: { kind: MediaKind; mime: string; version: string } }
/** What the page needs before it asks for the bytes. `version` changes with the file, so a new picture under an old name is not mistaken for it. */
export async function mediaFacts(root: string, path: string): Promise<MediaFacts | null> {
  const mime = mediaMime(path);
  if (!mime) return null;
  const info = await stat(pathIn(root, path)), kind = kindOf(mime);
  if (!info.isFile()) throw new PyValueError("not a file");
  if (info.size > MAX_WHOLE && (kind === "image" || kind === "pdf")) throw new PyValueError("file too large");
  return { path, size: info.size, truncated: false, media: { kind, mime, version: `${Math.round(info.mtimeMs)}-${info.size}` } };
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n`; anything else is answered whole. */
function readRange(value: string | undefined, size: number): { from: number; to: number } | "none" | "outside" {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/u.exec(value?.trim() ?? "");
  if (!match || !match[1] && !match[2]) return "none";
  const from = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2])), to = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return from >= size || from > to ? "outside" : { from, to };
}

export async function fileContent(root: string, path: string, range?: string): Promise<DirectoryReply> {
  const mime = mediaMime(path);
  if (!mime) throw new PyValueError("not a previewable file");
  const handle = await open(pathIn(root, path), "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new PyValueError("not a file");
    const asked = readRange(range, info.size);
    if (asked === "outside") return [416, Buffer.alloc(0), mime, { ...HEADERS, "Content-Range": `bytes */${info.size}` }];
    if (asked === "none" && info.size > MAX_WHOLE) throw new PyValueError("file too large");
    const from = asked === "none" ? 0 : asked.from, length = asked === "none" ? info.size : Math.min(MAX_PART, asked.to - asked.from + 1), bytes = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) { const { bytesRead } = await handle.read(bytes, read, length - read, from + read); if (!bytesRead) break; read += bytesRead; }
    const body = read === length ? bytes : bytes.subarray(0, read);
    return asked === "none" ? [200, body, mime, HEADERS] : [206, body, mime, { ...HEADERS, "Content-Range": `bytes ${from}-${from + body.length - 1}/${info.size}` }];
  } finally { await handle.close(); }
}
