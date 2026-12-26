/**
 * A command the way a person can check it before it runs: its own lines, and a
 * mark for everything on the screen that would otherwise look like nothing.
 */
export type CommandPiece = { kind: 'text'; text: string } | { kind: 'hidden'; code: string } | { kind: 'spaces'; count: number } | { kind: 'cut'; count: number };
export type CommandLine = { kind: 'line'; pieces: CommandPiece[] } | { kind: 'blank'; count: number } | { kind: 'cut'; count: number };

/** Control, direction, zero-width, filler and tag characters. Line breaks and tabs are not among them. */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
/** Spaces that push what follows out of sight. */
const WIDE_GAP = /[ \t\u00a0\u2000-\u200a\u3000]{24,}(?=\S)/gu;
const BLANK_RUN = 3;
const HEAD_LINES = 9, TAIL_LINES = 3, HEAD_CHARS = 420, TAIL_CHARS = 160;

/** An emoji is one picture made of several characters; the joiner between them is nothing to warn about. */
const joinsEmoji = (text: string, at: number): boolean => text[at] === '\u200d' && /\p{Extended_Pictographic}\ufe0f?$/u.test(text.slice(0, at)) && /^\p{Extended_Pictographic}/u.test(text.slice(at + 1));
const code = (char: string): string => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** Text in which every hidden character is written out, for a title or a single row. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (char, at: number) => (joinsEmoji(text, at) ? char : `⟨${code(char)}⟩`));
}

function pieces(line: string): CommandPiece[] {
  const found: { at: number; length: number; piece: CommandPiece }[] = [];
  for (const match of line.matchAll(HIDDEN)) if (!joinsEmoji(line, match.index)) found.push({ at: match.index, length: match[0].length, piece: { kind: 'hidden', code: code(match[0]) } });
  for (const match of line.matchAll(WIDE_GAP)) found.push({ at: match.index, length: match[0].length, piece: { kind: 'spaces', count: match[0].length } });
  found.sort((a, b) => a.at - b.at);
  const result: CommandPiece[] = [];
  let from = 0;
  for (const { at, length, piece } of found) {
    if (at < from) continue;
    if (at > from) result.push({ kind: 'text', text: line.slice(from, at) });
    result.push(piece);
    from = at + length;
  }
  if (from < line.length || !result.length) result.push({ kind: 'text', text: line.slice(from) });
  return result;
}

/** PowerShell also ends a line at a lone carriage return. */
export const splitCommand = (text: string): string[] => text.replace(/\s+$/u, '').split(/\r\n|\n|\r/u);

/** The first and the last part of a long line; what comes last is just as likely to be the important half. */
function shorten(line: string): CommandPiece[] {
  const cut = line.length - HEAD_CHARS - TAIL_CHARS;
  return cut <= 400 ? pieces(line) : [...pieces(line.slice(0, HEAD_CHARS)), { kind: 'cut', count: cut }, ...pieces(line.slice(-TAIL_CHARS))];
}

export function commandLines(text: string, whole: boolean): { lines: CommandLine[]; shortened: boolean } {
  const all: CommandLine[] = [], source = splitCommand(text);
  let shortened = false;
  for (let i = 0; i < source.length; i += 1) {
    let end = i;
    while (end < source.length && !source[end]!.trim()) end += 1;
    if (end - i >= BLANK_RUN) { all.push({ kind: 'blank', count: end - i }); i = end - 1; continue; }
    const shown = whole ? pieces(source[i]!) : shorten(source[i]!);
    shortened ||= shown.some(piece => piece.kind === 'cut');
    all.push({ kind: 'line', pieces: shown });
  }
  const cut = all.length - HEAD_LINES - TAIL_LINES;
  if (whole || cut <= 1) return { lines: all, shortened };
  return { lines: [...all.slice(0, HEAD_LINES), { kind: 'cut', count: cut }, ...all.slice(-TAIL_LINES)], shortened: true };
}

/** True when the command fits on one ordinary row and hides nothing. */
export function isPlainCommand(text: string): boolean {
  const lines = splitCommand(text);
  return lines.length === 1 && lines[0]!.length <= 240 && pieces(lines[0]!).every(piece => piece.kind === 'text');
}

/** The first line that says something, and how many more there are. */
export function commandSummary(text: string): { first: string; more: number } {
  const lines = splitCommand(text), at = Math.max(0, lines.findIndex(line => line.trim()));
  return { first: visibleText(lines[at] ?? ''), more: lines.length - at - 1 };
}
