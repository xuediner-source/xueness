/**
 * The text of an attached file: any encoding the Read tool understands, and Word, Excel, PowerPoint or PDF files
 * through the Office plugin. A text attachment is kept as UTF-8, so its size and digest are those of that text,
 * whatever the file was written in.
 */
import { extname } from "node:path";
import { pyLen, pySlice } from "@xueness/contracts";
import { decodeText, looksBinary } from "@xueness/engine-tools";
import { MAX_ATTACHMENT_CHARS, type Attachment } from "@xueness/sessions";
import { AttachmentError, digest, DOCUMENT_TYPES } from "./attachment-types.ts";

/** Reads a document as text. The host supplies it while the Office plugin is on. */
export type DocumentReader = (raw: Buffer, suffix: string) => { text: string; truncated: boolean };
/** Of a workspace file that is too long, this much goes along; the model reads the rest itself. */
const WORKSPACE_HEAD_CHARS = 20_000;
const LEFT_OUT = "\n[The document goes on; only this part of it could be read.]";

function documentTextOf(raw: Buffer, suffix: string, read: DocumentReader | null | undefined): string {
  if (!read) throw new AttachmentError("reading this document needs the Office plugin", 400, "office_off");
  let found: ReturnType<DocumentReader>;
  try { found = read(raw, suffix); } catch { throw new AttachmentError("the document can not be read; it may be damaged or protected", 400, "document_unreadable"); }
  if (!found.text.trim()) throw new AttachmentError("the document holds no text", 400, "document_empty");
  return found.text + (found.truncated ? LEFT_OUT : "");
}

/** The whole text, or a refusal that says why. */
export function attachmentText(raw: Buffer, name: string, mime: string, read?: DocumentReader | null): string {
  const suffix = extname(name).toLowerCase();
  if (DOCUMENT_TYPES[suffix] === mime) return documentTextOf(raw, suffix, read);
  if (looksBinary(raw) && !/^(?:\xff\xfe|\xfe\xff)/u.test(raw.subarray(0, 2).toString("latin1"))) throw new AttachmentError("the file is not text", 400, "binary");
  let text: string;
  try { text = decodeText(raw).text; } catch { throw new AttachmentError("the text encoding is not supported", 400, "encoding"); }
  if (text.includes("\0")) throw new AttachmentError("the file is not text", 400, "binary");
  return text;
}
export function boundedAttachmentText(raw: Buffer, name: string, mime: string, read?: DocumentReader | null): string {
  const text = attachmentText(raw, name, mime, read), chars = pyLen(text);
  if (chars > MAX_ATTACHMENT_CHARS) throw new AttachmentError(`text attachment is too long: ${chars} characters, at most ${MAX_ATTACHMENT_CHARS}`, 400, "text_long", { chars, limit: MAX_ATTACHMENT_CHARS });
  return text;
}
const textBytes = (text: string): Buffer => Buffer.from(text, "utf8");
export const textDigest = (text: string): string => digest(textBytes(text));
export function textAttachment(path: string, content: string): Attachment {
  const raw = textBytes(content);
  return { path, content, size: raw.length, sha256: digest(raw) };
}
/** A file of the workspace: a long one goes along by its beginning, since the model can read the rest. */
export function workspaceText(raw: Buffer, path: string, mime: string, read?: DocumentReader | null): string {
  const text = attachmentText(raw, path, mime, read), chars = pyLen(text);
  if (chars <= MAX_ATTACHMENT_CHARS) return text;
  return `${pySlice(text, WORKSPACE_HEAD_CHARS)}\n[Cut here: ${path} has ${chars} characters. Read the file for the rest.]`;
}
/** A PDF for a model that takes none. */
export function pdfAsText(item: Attachment, read: DocumentReader | null | undefined): Attachment {
  let text: string;
  try { text = documentTextOf(Buffer.from(item.dataBase64 ?? "", "base64"), ".pdf", read); }
  catch (error) { throw error instanceof AttachmentError && error.code === "document_empty" ? new AttachmentError("the PDF holds no text and the model takes no PDF files", 400, "pdf_scanned") : error; }
  const chars = pyLen(text);
  if (chars > MAX_ATTACHMENT_CHARS) throw new AttachmentError(`text attachment is too long: ${chars} characters, at most ${MAX_ATTACHMENT_CHARS}`, 400, "text_long", { chars, limit: MAX_ATTACHMENT_CHARS });
  return textAttachment(`${item.path}.txt`, text);
}
