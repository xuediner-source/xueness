/** `_read_pdf`: bounded page text and title of a PDF, Python's limits and errors. */
import { pyLen, pySlice } from "@xueness/contracts";
import { PdfDocument } from "./pdf-document.ts";
import { MAX_STREAM_BYTES, PdfStream } from "./pdf-objects.ts";
import { PageText } from "./pdf-text.ts";

export const MAX_DOCUMENT_CHARS = 400_000;
const MAX_PDF_PAGES = 100;
const MAX_PDF_TOTAL_STREAM_BYTES = 16_000_000;

class Limit extends Error {}

export interface PdfText { title: string; pages: Array<{ number: number; text: string }> }

export function readPdf(data: Buffer): { document: PdfText; truncated: boolean } {
  try {
    const doc = new PdfDocument(data);
    if (doc.encrypted) throw new Limit("encrypted PDFs are not supported");
    const all = doc.pages(), pages: PdfText["pages"] = [];
    let remaining = MAX_DOCUMENT_CHARS, textTruncated = false;
    const streamBudget = { remaining: MAX_PDF_TOTAL_STREAM_BYTES };
    for (const [index, { page, resources }] of all.slice(0, MAX_PDF_PAGES).entries()) {
      const contents = doc.resolve(page.get("Contents"));
      const streams = contents instanceof PdfStream ? [contents] : Array.isArray(contents) ? contents.map((item) => doc.resolve(item)).filter((item): item is PdfStream => item instanceof PdfStream) : [];
      let content = Buffer.alloc(0);
      if (streams.length) {
        const parts: Buffer[] = [];
        let pageBytes = 0;
        for (let i = 0; i < streams.length; i += 1) {
          const sep = i > 0 ? 1 : 0;
          const cap = Math.min(MAX_STREAM_BYTES - pageBytes - sep, streamBudget.remaining - sep);
          if (cap <= 0) throw new Limit("PDF page content exceeds the decompressed read limit");
          let chunk: Buffer;
          try { chunk = doc.bytes(streams[i]!, cap); } catch (err) {
            if (err instanceof Error && err.message.includes("exceeds the decompressed limit")) {
              throw new Limit("PDF page content exceeds the decompressed read limit");
            }
            throw err;
          }
          pageBytes += chunk.length + sep;
          streamBudget.remaining -= chunk.length + sep;
          if (pageBytes > MAX_STREAM_BYTES || streamBudget.remaining < 0) throw new Limit("PDF page content exceeds the decompressed read limit");
          if (sep) parts.push(Buffer.from("\n"));
          parts.push(chunk);
        }
        content = Buffer.concat(parts, pageBytes);
      }
      const text = streams.length ? new PageText(doc, streamBudget).run(content, resources) : "";
      const clipped = pySlice(text, Math.min(10_000, remaining));
      textTruncated ||= pyLen(clipped) < pyLen(text);
      pages.push({ number: index + 1, text: clipped });
      remaining -= pyLen(clipped);
      if (remaining <= 0) break;
    }
    const rawTitle = doc.title(), title = pySlice(rawTitle, 200);
    textTruncated ||= pyLen(title) < pyLen(rawTitle);
    return { document: { title, pages }, truncated: all.length > pages.length || remaining <= 0 || textTruncated };
  } catch (error) {
    if (error instanceof Limit) throw new Error(error.message);
    throw new Error("invalid PDF document");
  }
}
