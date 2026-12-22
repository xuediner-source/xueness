// Enforce ZCode's oxlint max-lines standard (.oxlintrc.json):
// - Production source files: max 400 effective lines (skipBlankLines: true, skipComments: true)
// - Test/spec files (*.test.ts, *.spec.ts, test/, tests/, __tests__/, test-support/) and i18n locales: max-lines off
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_LINES = Number(process.env.XUENESS_MAX_LINES ?? 400);
const ROOT = join(import.meta.dirname, "..");
const SCANNED = ["packages", "plugins", "apps", "scripts"];
const SKIPPED = new Set(["node_modules", "dist", ".tmp", "test", "tests", "__tests__", "test-support"]);

function isExemptFile(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/");
  if (
    normalized.endsWith(".test.ts") ||
    normalized.endsWith(".test.tsx") ||
    normalized.endsWith(".spec.ts") ||
    normalized.endsWith(".spec.tsx")
  ) {
    return true;
  }
  if (normalized.includes("/i18n/locales/")) {
    return true;
  }
  const segments = normalized.split("/");
  return segments.some((seg) => SKIPPED.has(seg));
}

const REGEX_KEYWORDS = new Set([
  "return", "throw", "case", "delete", "void", "typeof", "yield", "await",
  "in", "instanceof", "of", "new", "else", "do", "export", "default",
]);
const PAREN_REGEX_KEYWORDS = new Set(["if", "while", "for", "with"]);

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

export function countEffectiveLines(source: string): number {
  if (source.length === 0) return 0;

  let count = 0;
  let hasCode = false;
  let i = 0;
  const len = source.length;
  let canStartRegex = true;
  let lastWord = "";
  const parenRegexStack: boolean[] = [];
  const templateBraceDepth: number[] = [];

  const finishLine = () => {
    if (hasCode) count += 1;
    hasCode = false;
  };

  // Skip optional shebang on line 1.
  if (source.startsWith("#!")) {
    while (i < len && source[i] !== "\n") i += 1;
  }

  while (i < len) {
    const ch = source[i]!;
    if (ch === "\n") {
      finishLine();
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    // Block comment
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < len) {
        if (source[i] === "\n") {
          finishLine();
          i += 1;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      hasCode = true;
      canStartRegex = false;
      lastWord = "";
      i += 1;
      while (i < len) {
        const c = source[i]!;
        if (c === "\\") {
          i += 1;
          if (i < len) {
            if (source[i] === "\r" && source[i + 1] === "\n") { finishLine(); i += 2; }
            else if (source[i] === "\n") { finishLine(); i += 1; }
            else i += 1;
          }
        } else if (c === quote) {
          i += 1;
          break;
        } else if (c === "\n") {
          break;
        } else {
          if (c !== " " && c !== "\t" && c !== "\r") hasCode = true;
          i += 1;
        }
      }
      continue;
    }

    // Template literal
    if (ch === "`") {
      hasCode = true;
      canStartRegex = false;
      lastWord = "";
      i += 1;
      i = scanTemplateBody(source, i, finishLine, () => { hasCode = true; }, templateBraceDepth);
      if (templateBraceDepth.length > 0 && source[i - 1] === "{") {
        canStartRegex = true;
      }
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex) {
      hasCode = true;
      canStartRegex = false;
      lastWord = "";
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = source[i]!;
        if (c === "\\") {
          i += i + 1 < len && source[i + 1] !== "\n" ? 2 : 1;
        } else if (c === "[") {
          inClass = true;
          i += 1;
        } else if (c === "]") {
          inClass = false;
          i += 1;
        } else if (c === "/" && !inClass) {
          i += 1;
          while (i < len && isIdentPart(source.charCodeAt(i))) i += 1;
          break;
        } else if (c === "\n") {
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Template expression closing brace
    if (ch === "}" && templateBraceDepth.length > 0) {
      const top = templateBraceDepth[templateBraceDepth.length - 1]!;
      if (top === 0) {
        templateBraceDepth.pop();
        hasCode = true;
        canStartRegex = false;
        lastWord = "";
        i += 1;
        i = scanTemplateBody(source, i, finishLine, () => { hasCode = true; }, templateBraceDepth);
        if (templateBraceDepth.length > 0 && source[i - 1] === "{") {
          canStartRegex = true;
        }
        continue;
      }
      templateBraceDepth[templateBraceDepth.length - 1] = top - 1;
    } else if (ch === "{" && templateBraceDepth.length > 0) {
      templateBraceDepth[templateBraceDepth.length - 1] = templateBraceDepth[templateBraceDepth.length - 1]! + 1;
    }

    hasCode = true;
    const code = ch.charCodeAt(0);
    if (isIdentStart(code)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source.charCodeAt(i))) i += 1;
      const word = source.slice(start, i);
      lastWord = word;
      canStartRegex = REGEX_KEYWORDS.has(word);
      continue;
    }
    if (code >= 48 && code <= 57) {
      i += 1;
      while (i < len && (isIdentPart(source.charCodeAt(i)) || source[i] === ".")) i += 1;
      lastWord = "";
      canStartRegex = false;
      continue;
    }

    if (ch === "(") {
      parenRegexStack.push(PAREN_REGEX_KEYWORDS.has(lastWord));
      canStartRegex = true;
      lastWord = "";
      i += 1;
      continue;
    }
    if (ch === ")") {
      canStartRegex = parenRegexStack.pop() ?? false;
      lastWord = "";
      i += 1;
      continue;
    }
    if (ch === "]") {
      canStartRegex = false;
      lastWord = "";
      i += 1;
      continue;
    }
    if ((ch === "+" && source[i + 1] === "+") || (ch === "-" && source[i + 1] === "-")) {
      // Preserve canStartRegex for prefix ++/-- vs postfix ++/--
      lastWord = "";
      i += 2;
      continue;
    }

    lastWord = "";
    canStartRegex = ch !== ".";
    i += 1;
  }

  finishLine();
  return count;
}

function scanTemplateBody(
  source: string,
  start: number,
  finishLine: () => void,
  markCode: () => void,
  braceDepth: number[],
): number {
  let i = start;
  const len = source.length;
  while (i < len) {
    const c = source[i]!;
    if (c === "\\") {
      markCode();
      i += 1;
      if (i < len) {
        if (source[i] === "\r" && source[i + 1] === "\n") { finishLine(); i += 2; }
        else if (source[i] === "\n") { finishLine(); i += 1; }
        else i += 1;
      }
    } else if (c === "`") {
      markCode();
      return i + 1;
    } else if (c === "$" && source[i + 1] === "{") {
      markCode();
      braceDepth.push(0);
      return i + 2;
    } else if (c === "\n") {
      finishLine();
      i += 1;
    } else {
      if (c !== " " && c !== "\t" && c !== "\r") markCode();
      i += 1;
    }
  }
  return i;
}

function* productionFiles(dir: string, includeTsx = false): Generator<string> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIPPED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* productionFiles(path, includeTsx);
    else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".cjs") || (includeTsx && entry.name.endsWith(".tsx")))) yield path;
  }
}

export type LineBaseline = Record<string, number>;

/** Check backend under its existing rule and frontend against its gradual baseline. */
export function checkLines(root: string, maxLines: number, baseline: LineBaseline) {
  const tooLong: string[] = [];
  let count = 0;
  let largest = { file: "", lines: 0 };
  const groups = [
    ...SCANNED.map((top) => ({ dir: join(root, top), web: false })),
    { dir: join(root, "..", "webapp", "src"), web: true },
    { dir: join(root, "..", "desktop", "src"), web: false },
  ];
  for (const group of groups) {
    for (const file of productionFiles(group.dir, group.web)) {
      const rel = relative(root, file).replaceAll("\\", "/");
      if (isExemptFile(rel) || (group.web && /(?:^|\/)i18n\.[^.]+\.ts$/.test(rel))) continue;
      count += 1;
      const lines = countEffectiveLines(readFileSync(file, "utf8"));
      if (lines > largest.lines) largest = { file: rel, lines };
      // A legacy entry is a ceiling, not a permanent exemption. A newly created
      // or renamed file must satisfy the normal limit.
      const limit = group.web ? (baseline[rel] ?? 400) : maxLines;
      if (lines > limit) tooLong.push(`${rel}: ${lines} effective lines (max ${limit})`);
    }
  }
  return { tooLong, count, largest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseline = JSON.parse(readFileSync(join(ROOT, "scripts", "frontend-lines-baseline.json"), "utf8")) as LineBaseline;
  const { tooLong, count, largest } = checkLines(ROOT, MAX_LINES, baseline);
  if (tooLong.length) {
    process.stderr.write(`Files over their effective-line limit (skipBlankLines + skipComments):\n${tooLong.map((line) => `  ${line}`).join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(`check:lines ok: ${count} prod files, largest ${largest.file} (${largest.lines} effective lines; backend/desktop max ${MAX_LINES}; frontend max 400 or baseline; tests/comments/blanks exempt)\n`);
}
