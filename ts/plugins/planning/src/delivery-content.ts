/**
 * What `contains` and `headings` mean when a finished file is checked.
 *
 * Plain substring search failed both ways: a wish written in prose ("all three
 * chapters are covered") can never be found word for word, and a marker left in
 * a comment ("TODO: add login") counted as done work. So:
 *  - `contains` is for exact strings. Case, spacing, full-width forms, quotes
 *    and Markdown emphasis are ignored; in source files comments do not count,
 *    and a name has to stand on its own ("id" is not found inside "width").
 *  - `headings` are section titles, compared with the file's real headings
 *    without their numbering.
 *  - A description is no exact string. It is kept as `unchecked` and shown as
 *    such, instead of failing the delivery or passing it silently.
 */
const SLASH = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".java", ".kt", ".kts", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".go", ".rs", ".swift", ".php", ".scala", ".dart"]);
const BLOCK_ONLY = new Set([".css"]);
const SLASH_STYLE = new Set([".scss", ".less"]);
const HASH = new Set([".py", ".rb", ".sh", ".bash", ".zsh", ".ps1", ".psm1", ".yml", ".yaml", ".toml", ".r", ".pl"]);
const DASH = new Set([".sql", ".lua", ".hs"]);
const MARKUP = new Set([".html", ".htm", ".xml", ".svg", ".vue", ".svelte", ".md", ".markdown"]);
const MAX_HEADINGS = 2000;

/** `text` with the comments of a known source language replaced by spaces; strings are left alone. */
export function withoutComments(text: string, suffix: string): string {
  const slash = SLASH.has(suffix) || SLASH_STYLE.has(suffix), block = slash || BLOCK_ONLY.has(suffix) || suffix === ".sql";
  const line = slash ? "//" : HASH.has(suffix) ? "#" : DASH.has(suffix) ? "--" : "";
  if (MARKUP.has(suffix)) return text.replace(/<!--[\s\S]*?-->/gu, " ");
  if (!line && !block) return text;
  const out: string[] = [];
  let from = 0, at = 0;
  const skip = (end: number): void => { out.push(text.slice(from, at), " "); at = end; from = end; };
  while (at < text.length) {
    const char = text[at]!;
    if (char === '"' || char === "'" || char === "`" && slash) {
      // A quote that never closes on its line (an apostrophe in prose, a regular expression) is not a string.
      let end = at + 1;
      while (end < text.length && text[end] !== char && (char === "`" || text[end] !== "\n")) end += text[end] === "\\" ? 2 : 1;
      at = text[end] === char ? end + 1 : at + 1;
    } else if (block && text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      skip(end < 0 ? text.length : end + 2);
    } else if (line && text.startsWith(line, at) && (line !== "#" || at === 0 || /\s/u.test(text[at - 1]!))) {
      const end = text.indexOf("\n", at);
      skip(end < 0 ? text.length : end);
    } else at += 1;
  }
  out.push(text.slice(from));
  return out.join("");
}

/** Text compared without case, spacing, width, quote style or Markdown emphasis. */
export function normalizeForMatch(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[“”„«»]/gu, '"').replace(/[‘’`´]/gu, "'").replace(/\*\*|__/gu, "").replace(/\s+/gu, "");
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A wish or a sentence rather than a string the file could hold word for word. */
export function isDescription(marker: string): boolean {
  if (/[。！？；]|[.!?;]\s+\S/u.test(marker)) return true;
  if (/[=<>{}()[\]_/\\@#$|"'`]/u.test(marker)) return false;
  const words = marker.trim().split(/\s+/u);
  const cjk = Array.from(marker).filter((char) => CJK.test(char)).length;
  return cjk > 18 || cjk > 10 && /[，,、]/u.test(marker) || cjk === 0 && words.length > 7;
}

export type MarkerState = "found" | "comment" | "missing";
const NAME = /^[A-Za-z_$][\w$]*$/u;
const isSource = (suffix: string): boolean => SLASH.has(suffix) || SLASH_STYLE.has(suffix) || BLOCK_ONLY.has(suffix) || HASH.has(suffix) || DASH.has(suffix);
export function findMarker(text: string, marker: string, suffix: string): MarkerState {
  const body = withoutComments(text, suffix);
  if (NAME.test(marker) && isSource(suffix)) {
    const whole = new RegExp(`(?<![\\w$])${marker.replaceAll("$", "\\$")}(?![\\w$])`, "iu");
    return whole.test(body) ? "found" : whole.test(text) ? "comment" : "missing";
  }
  if (body.includes(marker)) return "found";
  const wanted = normalizeForMatch(marker);
  if (wanted && normalizeForMatch(body).includes(wanted)) return "found";
  // A marker that is itself a comment asks for the comment.
  if (/^\s*(?:\/\/|\/\*|#|--|<!--)/u.test(marker)) return text.includes(marker) ? "found" : "missing";
  return body !== text && text.includes(marker) ? "comment" : "missing";
}

const NUMBERING = /^(?:第\s*[\d一二三四五六七八九十百]+\s*[章节部分篇]|[(（]?[\d一二三四五六七八九十]+(?:\.\d+)*[)）.、．:：]?(?=\D|$)|[a-z][.)])[\s、.．:：-]*/iu;
const bare = (heading: string): string => normalizeForMatch(heading.trim().replace(NUMBERING, "")).replace(/[:：。.]+$/u, "");

/** The section titles of a document: Markdown or HTML headings, otherwise its short lines. */
export function headingsOf(text: string, suffix: string): string[] {
  const out: string[] = [];
  if (suffix === ".html" || suffix === ".htm") {
    for (const match of text.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu)) out.push(match[2]!.replace(/<[^>]+>/gu, ""));
  } else if (suffix === ".md" || suffix === ".markdown") {
    const lines = text.split(/\r?\n/u);
    let fence = "";
    lines.forEach((line, index) => {
      const mark = /^\s*(```|~~~)/u.exec(line)?.[1];
      if (mark) { fence = fence ? fence === mark ? "" : fence : mark; return; }
      if (fence) return;
      const atx = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u.exec(line);
      if (atx) out.push(atx[1]!);
      else if (line.trim() && /^\s{0,3}(?:=+|-{2,})\s*$/u.test(lines[index + 1] ?? "")) out.push(line);
    });
  } else out.push(...text.split(/\r?\n/u).filter((line) => line.trim() && Array.from(line.trim()).length <= 80));
  return out.slice(0, MAX_HEADINGS);
}

/** Wanted titles with no heading that contains them. */
export function missingHeadings(text: string, wanted: readonly string[], suffix: string): string[] {
  const have = headingsOf(text, suffix).map(bare).filter(Boolean);
  return wanted.filter((title) => { const name = bare(title); return !name || !have.some((heading) => heading.includes(name)); });
}
