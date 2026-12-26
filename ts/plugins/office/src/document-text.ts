/**
 * A document as plain text for a message: paragraphs and tables in their order, sheets as tab-separated rows,
 * slides and pages one after another. Unlike the delivery check it accepts a document that is longer than the
 * limits and says that something was left out.
 */
import { readPdf } from "./pdf-read.ts";
import { previewBytes } from "./preview.ts";
import { NS, Package, W_VAL, type Row } from "./preview-common.ts";
import { MAX_FILE_BYTES, safeZip } from "./read.ts";
import { find, findall, joinedText, type XmlElement } from "./xml.ts";
import { ZipArchive } from "./zip.ts";

export interface DocumentText { text: string; truncated: boolean }
const MAX_BLOCKS = 20_000, MAX_ROWS = 5000, MAX_COLUMNS = 100;
const cellText = (value: unknown): string => String(value ?? "").replace(/[\t\r\n]+/gu, " ").trim();
/** Rows as tab-separated lines, without empty cells at the end or empty lines between. */
const table = (rows: readonly (readonly unknown[])[]): string => rows.map((row) => row.map(cellText).join("\t").trimEnd()).filter(Boolean).join("\n");

function wordText(data: Buffer): DocumentText {
  const document = new Package(new ZipArchive(data)).xml("word/document.xml"), body = find(document, "w:body", NS), out: string[] = [];
  let left = MAX_BLOCKS;
  const block = (element: XmlElement): void => {
    if (left <= 0) return;
    left -= 1;
    if (element.tag.endsWith("}tbl")) { out.push(table(findall(element, "w:tr", NS).map((row) => findall(row, "w:tc", NS).map((cell) => joinedText(cell, ".//w:t", NS))))); return; }
    // Content controls hold ordinary paragraphs.
    if (element.tag.endsWith("}sdt")) { for (const child of find(element, "w:sdtContent", NS)?.children ?? []) block(child); return; }
    if (!element.tag.endsWith("}p")) return;
    const text = joinedText(element, ".//w:t", NS).trim(), style = find(element, "w:pPr/w:pStyle", NS)?.attrib[W_VAL] ?? "", level = /^(?:heading|标题)\s*([1-6])$/iu.exec(style)?.[1];
    if (text) out.push(level ? `${"#".repeat(Number(level))} ${text}` : text);
  };
  for (const child of body?.children ?? []) block(child);
  return { text: out.filter(Boolean).join("\n"), truncated: left <= 0 };
}

/** `suffix` with its dot. Throws for a file that is not what its name says or can not be read. */
export function documentText(data: Buffer, suffix: string): DocumentText {
  if (data.length > MAX_FILE_BYTES) throw new Error("document exceeds the 8 MB limit");
  const kind = suffix.toLowerCase();
  if (kind === ".pdf") { const { document, truncated } = readPdf(data); return { text: (document.pages as unknown as Row[]).map((page) => String(page.text ?? "").trim()).filter(Boolean).join("\n\n"), truncated }; }
  safeZip(data);
  if (kind === ".docx") return wordText(data);
  const preview = previewBytes(data, kind, { maxTableRows: MAX_ROWS, maxTableCols: MAX_COLUMNS }), sections = preview.sections as Row[], out: string[] = [];
  sections.forEach((section, index) => {
    const blocks = (section.blocks ?? []) as Row[];
    const lines = blocks.map((item) => item.type === "table" ? table((item.table ?? []) as unknown[][]) : String(item.text ?? "").trim()).filter(Boolean);
    if (lines.length) out.push(`${kind === ".xlsx" ? `[${cellText(section.name) || `Sheet ${index + 1}`}]` : `[${index + 1}]`}\n${lines.join("\n")}`);
  });
  return { text: out.join("\n\n"), truncated: preview.truncated === true };
}
