/**
 * Words read from the picture of a window, for programs that tell the system nothing about what they show: chat programs with
 * a drawing of their own, games, remote screens. The reading is done by Windows' own text recognition on this computer; here
 * the readings of several languages become one list of lines with the points to click them at.
 */
import type { OsBounds, OsSnapshot, OsWords } from "./platform.ts";

export interface SeenLine { text: string; x: number; y: number }
interface Piece { text: string; x: number; y: number; w: number; h: number }

const MAX_LINES = 160;
const MAX_TEXT = 200;
const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** The frame every window has, which says nothing about what is in it. */
const FRAME = new Set(["Window", "TitleBar", "Pane", "Group", "Custom", "ScrollBar", "Thumb", "Separator"]);
const FRAME_BUTTON = /^(?:minimi[sz]e|maximi[sz]e|restore|close|system|system menu|help|最小化|最大化|还原|關閉|关闭|系统)$/iu;
/** A window with fewer things to read or use than this, and large enough to hold more, has more in its picture. */
const FEW = 4;
const LARGE = { w: 480, h: 320 };

export function tellsLittle(snapshot: OsSnapshot): boolean {
  const { w, h } = snapshot.window.bounds;
  if (w < LARGE.w || h < LARGE.h || snapshot.window.minimized) return false;
  let told = 0;
  for (const node of snapshot.nodes) {
    const label = (node.label ?? "").trim(), value = typeof node.value === "string" ? node.value.trim() : "";
    if (FRAME.has(node.role) || (!label && !value) || label === snapshot.window.title || (node.role === "Button" || node.role === "MenuItem") && FRAME_BUTTON.test(label)) continue;
    told += 1;
    if (told >= FEW) return false;
  }
  return true;
}

const squeezed = (text: string): string => text.toLowerCase().replace(/\s+/gu, "");
const join = (pieces: readonly Piece[]): string => {
  let text = "";
  // Between ideographs there is no space; the recognition gives each of them as a word.
  for (const { text: word } of pieces) text += text && !(IDEOGRAPH.test(text.at(-1)!) && IDEOGRAPH.test(word[0]!)) ? ` ${word}` : word;
  return text.replace(/(?<=\d) ?[．.·] ?(?=\d)/gu, ".").replace(/ (?=[，。、；：！？）》」』％,.;:!?)%])/gu, "").replace(/(?<=[（《「『(]) /gu, "").trim();
};
const around = (pieces: readonly Piece[]): Piece => {
  const x = Math.min(...pieces.map((piece) => piece.x)), y = Math.min(...pieces.map((piece) => piece.y));
  return { text: join(pieces), x, y, w: Math.max(...pieces.map((piece) => piece.x + piece.w)) - x, h: Math.max(...pieces.map((piece) => piece.y + piece.h)) - y };
};
/** What stands far apart is not one line, though it is at the same height: a list at the side and a message beside it. */
function parts(words: readonly Piece[]): Piece[][] {
  const out: Piece[][] = [];
  for (const word of words) {
    const last = out.at(-1)?.at(-1);
    if (last && word.x - (last.x + last.w) < Math.max(last.h, word.h) * 1.8) out.at(-1)!.push(word); else out.push([word]);
  }
  return out;
}
const covers = (a: Piece, b: Piece): boolean => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > Math.min(a.w * a.h, b.w * b.h) * 0.4;
};

/** One list from the readings of all languages: ideographs from who knows them, everything else from who reads Latin letters best. */
export function linesOf(words: OsWords): SeenLine[] {
  const readings = words.readings.map((reading) => ({
    asian: /^(?:zh|ja|ko)/iu.test(reading.language),
    lines: reading.lines.flatMap((line) => parts(line.map(([text, x, y, w, h]) => ({ text, x, y, w, h })).filter((piece) => piece.text.trim() && piece.w > 0 && piece.h > 0)).map(around)).filter((line) => line.text),
  }));
  const plain = readings.find((reading) => !reading.asian) ?? readings[0];
  let lines = [...plain?.lines ?? []];
  for (const reading of readings) {
    if (reading === plain) continue;
    for (const line of reading.lines) {
      const known = lines.filter((other) => covers(line, other));
      if (!IDEOGRAPH.test(line.text) && known.length) continue;
      // A little picture beside a word is easily taken for an ideograph.
      const bare = line.text.replace(/^[\p{Script=Han}] ?(?=[^\p{Script=Han}])|(?<=[^\p{Script=Han}]) ?[\p{Script=Han}]$/gu, "");
      if (!IDEOGRAPH.test(bare) && known.some((other) => squeezed(other.text) === squeezed(bare))) continue;
      lines = [...lines.filter((other) => !known.includes(other) || IDEOGRAPH.test(other.text) && other.text.length > line.text.length), ...known.some((other) => IDEOGRAPH.test(other.text) && other.text.length > line.text.length) ? [] : [line]];
    }
  }
  // As one reads: from top to bottom, and what stands at one height from left to right.
  lines.sort((a, b) => Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < Math.min(a.h, b.h) / 2 ? a.x - b.x : a.y - b.y);
  return lines.slice(0, MAX_LINES).map((line) => ({ text: line.text.slice(0, MAX_TEXT), x: Math.round(line.x + line.w / 2), y: Math.round(line.y + line.h / 2) }));
}

export const withWords = (lines: readonly SeenLine[], wanted: string): SeenLine[] => lines.filter((line) => squeezed(line.text).includes(squeezed(wanted)));

export const wordLines = (lines: readonly SeenLine[]): string[] => lines.map((line) => `- ${JSON.stringify(line.text)} @${line.x},${line.y}`);
/** Said once above the lines. */
export const WORDS_NOTE = "This program tells Windows little about what it shows. These words were read from its picture (a letter may be wrong; icons without words are missing). Click one by its point:";

/** Points of the picture as points of the window, which may be larger than the picture that was read. */
export const inside = (line: SeenLine, bounds: OsBounds): boolean => line.x >= 0 && line.y >= 0 && line.x < bounds.w && line.y < bounds.h;
