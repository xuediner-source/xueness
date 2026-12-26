/** Typed, bounded attachment reads. Content never grants execution authority. */
import { execFile } from "node:child_process";
import { extname } from "node:path";
import { pyCasefold, pyLen, pySlice } from "@xueness/contracts";
import { b64decodeStrict, validMediaSignature } from "@xueness/providers";
import { MAX_DOCUMENT_BYTES, MAX_TEXT_BYTES, readRegularBeneath, realish } from "@xueness/sessions";
import { MediaArtifactStore } from "./media-store.ts";
import type { AttachmentFiles } from "./attachment-fs.ts";
import { attachmentText, boundedAttachmentText, textDigest, workspaceText, type DocumentReader } from "./attachment-text.ts";
import { AttachmentError, byteLimit, digest, DOCUMENT_TYPES, IMAGE_BYTES, isDocument, MEDIA_BYTES, MEDIA_TYPES, textMime, type AttachmentRow } from "./attachment-types.ts";
const HIDDEN = new Set([".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".state", ".web-runs"]);
export function boundedAttachmentPath(path: unknown): string {
  if (typeof path !== "string" || !path || pyLen(path) > 1024 || /[\\\0]/.test(path) || /^[A-Za-z]:/.test(path) || path.split("/").some((p) => !p || p === "." || p === "..")) throw new AttachmentError("workspace file unavailable");
  return path;
}
export function decodeAttachment(encoded: unknown, limit = MEDIA_BYTES): Buffer {
  if (typeof encoded !== "string") throw new AttachmentError();
  if (encoded.length > 4 * Math.ceil(limit / 3)) throw new AttachmentError("attachment exceeds its size limit");
  try { return b64decodeStrict(encoded, "3.11"); } catch { throw new AttachmentError("invalid attachment data"); }
}
function probeVideoFrames(raw: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "ffmpeg",
      ["-v", "error", "-i", "pipe:0", "-vf", "fps=1/10,scale=768:768:force_original_aspect_ratio=decrease", "-frames:v", "6", "-fs", "12582912", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"],
      { timeout: 8000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: "buffer" },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          reject(new AttachmentError(code === "ENOENT" ? "video attachments require ffmpeg; extract up to 6 frames and attach those images" : code ? "video could not be decoded within the local preview limit" : "video could not be decoded", 400, code === "ENOENT" ? "ffmpeg" : "video"));
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
    child.stdin?.on("error", () => { /* Ignore EPIPE if ffmpeg exits early. */ });
    child.stdin?.end(raw);
  });
}
export async function validateContent(raw: Buffer, mime: string, name: string, durable = false, read?: DocumentReader | null): Promise<string> {
  const expected = MEDIA_TYPES[extname(name).toLowerCase()];
  if (textMime(mime) || isDocument(name, mime)) {
    if (expected || raw.length > byteLimit(name, mime)) throw new AttachmentError("text attachment exceeds its size limit", 400, "size", { limit: byteLimit(name, mime) });
    return boundedAttachmentText(raw, name, mime, read);
  }
  if (expected !== mime || !validMediaSignature(raw, mime)) throw new AttachmentError("attachment type does not match its contents", 400, "type");
  if (raw.length > (durable && mime.startsWith("image/") ? IMAGE_BYTES : MEDIA_BYTES)) throw new AttachmentError("attachment exceeds its size limit", 400, "size", { limit: durable && mime.startsWith("image/") ? IMAGE_BYTES : MEDIA_BYTES });
  if (mime.startsWith("video/")) {
    const frames = await probeVideoFrames(raw);
    const start = frames.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
    if (start < 0 || frames.indexOf(Buffer.from([0xff, 0xd9]), start + 3) < 0) throw new AttachmentError("video contains no decodable frames");
  }
  return "";
}
export async function workspaceBytes(files: AttachmentFiles, root: string, path: unknown, expectedMime?: string): Promise<{ raw: Buffer; mime: string; text: string; path: string }> {
  if (!files.options.enabled("files")) throw new AttachmentError("plugin disabled or dependency unavailable: files", 403);
  if ([realish(files.options.webRuns), realish("/tmp")].includes(root)) throw new AttachmentError("isolated workspaces cannot reference shared files or sessions");
  const name = boundedAttachmentPath(path);
  if (name.split("/").some((p) => HIDDEN.has(pyCasefold(p)))) throw new AttachmentError("workspace file unavailable");
  const suffix = extname(name).toLowerCase(), mime = MEDIA_TYPES[suffix] ?? DOCUMENT_TYPES[suffix] ?? "text/plain", readable = !MEDIA_TYPES[suffix], max = readable ? Math.max(MAX_DOCUMENT_BYTES, MAX_TEXT_BYTES) : Math.min(byteLimit(name, mime), MEDIA_BYTES);
  const result = readRegularBeneath(root, name, max + 1);
  if (!result || expectedMime && mime !== expectedMime) throw new AttachmentError("workspace file unavailable");
  if (result.size > max) throw new AttachmentError("attachment exceeds its size limit", 400, "size", { limit: max });
  const read = files.options.documentText?.() ?? null;
  return { raw: result.raw, mime, text: readable ? workspaceText(result.raw, name, mime, read) : await validateContent(result.raw, mime, name), path: name };
}
export async function authorizedAttachment(files: AttachmentFiles, root: string, directory: string, record: AttachmentRow): Promise<Buffer> {
  if (record.artifact) return new MediaArtifactStore(files.options.stateDir, files.options.store.locks).resolve(files.draftOwner(record), record.artifact.id);
  if (record.source === "workspace") {
    // A restored text was kept as UTF-8 (attachment-text.ts), so it is compared as text.
    const { raw, text } = await workspaceBytes(files, root, record.path, record.mimeType || ""), same = MEDIA_TYPES[extname(record.path).toLowerCase()] ? digest(raw) === record.sha256 : textDigest(text) === record.sha256;
    if (record.restored && !same) throw new AttachmentError("workspace file unavailable");
    return raw;
  }
  const raw = files.readBytes(files.path(directory, record.id, ".bin"));
  if (raw.length !== record.size || digest(raw) !== record.sha256) throw new AttachmentError();
  return raw;
}
export function attachmentPreview(record: AttachmentRow, raw: Buffer, index?: unknown, read?: DocumentReader | null): AttachmentRow {
  const mime = record.mimeType;
  if (typeof mime !== "string") throw new AttachmentError();
  const kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime === "application/pdf" ? "pdf" : textMime(mime) || isDocument(record.name, mime) ? "text" : "file";
  const result: AttachmentRow = { id: record.id, name: record.name, mimeType: mime, size: raw.length, kind, truncated: false };
  if (kind === "image" && (raw.length > MEDIA_BYTES || index !== undefined)) {
    if (raw.length <= 0 || raw.length > IMAGE_BYTES || !validMediaSignature(raw, mime)) throw new AttachmentError("invalid image preview");
    const chunk = index ?? 0, chunkBytes = 256 * 1024, count = Math.ceil(raw.length / chunkBytes);
    if (!Number.isInteger(chunk) || Number(chunk) < 0 || Number(chunk) >= count) throw new AttachmentError("invalid image preview chunk");
    return { ...result, schema: "xueness.image-preview-chunk.v1", sha256: digest(raw), chunkIndex: chunk, chunkBytes, totalChunks: count, data: raw.subarray(Number(chunk) * chunkBytes, (Number(chunk) + 1) * chunkBytes).toString("base64") };
  }
  if (index !== undefined) throw new AttachmentError("chunk preview requires an image");
  if (["image", "video", "pdf"].includes(kind)) {
    if (raw.length > MEDIA_BYTES) throw new AttachmentError("large image preview unavailable; the attachment remains ready to send", 413);
    if (!validMediaSignature(raw, mime)) throw new AttachmentError(); return { ...result, data: raw.toString("base64") };
  }
  if (kind === "text") {
    const text = attachmentText(raw, record.name, mime, read);
    return { ...result, text: pySlice(text, 2000), truncated: pyLen(text) > 2000 };
  }
  return result;
}
