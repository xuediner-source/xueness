/** Zero-dependency TypeScript/JavaScript lexer for the dynamic workflow DSL. */
import type { DynParseDiagnostic } from "./dynamic-ast.ts";

export type TokKind =
  | "eof" | "ident" | "number" | "string"
  | "template_no_sub" | "template_head" | "template_middle" | "template_tail" | "regex"
  | "(" | ")" | "{" | "}" | "[" | "]" | ";" | "," | "." | ":" | "?" | "?." | "..." | "=>"
  | "+" | "-" | "*" | "/" | "%" | "**" | "++" | "--" | "!" | "~"
  | "<" | "<=" | ">" | ">=" | "<<" | ">>" | ">>>"
  | "==" | "===" | "!=" | "!=="
  | "&" | "|" | "^" | "&&" | "||" | "??"
  | "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "**="
  | "<<=" | ">>=" | ">>>=" | "&=" | "|=" | "^=" | "&&=" | "||=" | "??=";

export interface Token {
  kind: TokKind;
  text: string;
  start: number;
  end: number;
  lineBreakBefore: boolean;
}

export interface LexState {
  pos: number;
  token: Token;
  diagCount: number;
}

export const HARD_RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
  "function", "if", "import", "in", "instanceof", "new", "null", "return", "super",
  "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with",
]);

const UNICODE_ID_START = /^\p{ID_Start}$/u;
const UNICODE_ID_CONT = /^[\p{ID_Continue}\u200C\u200D]$/u;

function isDigit(c: number): boolean { return c >= 48 && c <= 57; }
function isHex(c: number): boolean { return isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102); }
function isAsciiIdStart(c: number): boolean { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36; }
function isAsciiIdCont(c: number): boolean { return isAsciiIdStart(c) || isDigit(c); }
function isLineBreak(c: number): boolean { return c === 10 || c === 13 || c === 0x2028 || c === 0x2029; }

function isIdStartAt(src: string, i: number): number {
  const c = src.charCodeAt(i);
  if (c < 128) return isAsciiIdStart(c) ? 1 : 0;
  const cp = src.codePointAt(i)!;
  const s = String.fromCodePoint(cp);
  return UNICODE_ID_START.test(s) ? s.length : 0;
}

function isIdContAt(src: string, i: number): number {
  const c = src.charCodeAt(i);
  if (c < 128) return isAsciiIdCont(c) ? 1 : 0;
  const cp = src.codePointAt(i)!;
  const s = String.fromCodePoint(cp);
  return UNICODE_ID_CONT.test(s) ? s.length : 0;
}

export class DynLexer {
  readonly source: string;
  readonly diagnostics: DynParseDiagnostic[] = [];
  pos = 0;
  token: Token;

  constructor(source: string) {
    this.source = source;
    this.token = this.scanNext();
  }

  save(): LexState {
    return { pos: this.pos, token: this.token, diagCount: this.diagnostics.length };
  }

  restore(state: LexState): void {
    this.pos = state.pos;
    this.token = state.token;
    this.diagnostics.length = state.diagCount;
  }

  error(start: number, message: string, code = 1005): void {
    this.diagnostics.push({ code, message, start });
  }

  next(): Token {
    const prev = this.token;
    this.token = this.scanNext();
    return prev;
  }

  /** Consumes one `>` inside a TypeScript type argument/parameter list, splitting `>>`/`>>>`/`>=`. */
  consumeTypeGreaterThan(): boolean {
    const t = this.token;
    if (t.kind === ">") { this.next(); return true; }
    const restMap: Partial<Record<TokKind, TokKind>> = {
      ">>": ">", ">>>": ">>", ">=": "=", ">>=": ">=", ">>>=": ">>=",
    };
    const rest = restMap[t.kind];
    if (!rest) return false;
    this.token = { kind: rest, text: rest, start: t.start + 1, end: t.end, lineBreakBefore: false };
    return true;
  }

  /** Rescans the current `/` or `/=` token as a regex literal in expression-start position. */
  rescanRegex(): Token {
    const start = this.token.start;
    const src = this.source;
    const len = src.length;
    let i = start + 1;
    let inClass = false;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (isLineBreak(c)) {
        this.error(start, "Unterminated regular expression literal.", 1161);
        break;
      }
      if (c === 92) { // \
        i += 1;
        if (i < len && !isLineBreak(src.charCodeAt(i))) i += 1;
        continue;
      }
      if (c === 91) { inClass = true; i += 1; continue; }
      if (c === 93) { inClass = false; i += 1; continue; }
      if (c === 47 && !inClass) {
        i += 1;
        while (i < len) {
          const step = isIdContAt(src, i);
          if (!step) break;
          i += step;
        }
        this.pos = i;
        this.token = { kind: "regex", text: src.slice(start, i), start, end: i, lineBreakBefore: this.token.lineBreakBefore };
        return this.token;
      }
      i += 1;
    }
    this.pos = i;
    this.token = { kind: "regex", text: src.slice(start, i), start, end: i, lineBreakBefore: this.token.lineBreakBefore };
    return this.token;
  }

  /** Called when current token is `}` closing a `${...}` template substitution. */
  scanTemplateTail(): Token {
    const start = this.token.start;
    this.pos = this.token.end;
    this.token = this.scanTemplateChunk(start, false);
    return this.token;
  }

  private skipTrivia(): boolean {
    const src = this.source;
    const len = src.length;
    let sawLineBreak = false;
    while (this.pos < len) {
      const c = src.charCodeAt(this.pos);
      if (c === 32 || c === 9 || c === 12 || c === 11 || c === 0xFEFF || c === 0xA0) {
        this.pos += 1;
        continue;
      }
      if (isLineBreak(c)) {
        sawLineBreak = true;
        this.pos += 1;
        continue;
      }
      if (c === 47) { // /
        const next = src.charCodeAt(this.pos + 1);
        if (next === 47) {
          this.pos += 2;
          while (this.pos < len && !isLineBreak(src.charCodeAt(this.pos))) this.pos += 1;
          continue;
        }
        if (next === 42) {
          const commentStart = this.pos;
          this.pos += 2;
          let closed = false;
          while (this.pos < len) {
            const cc = src.charCodeAt(this.pos);
            if (isLineBreak(cc)) sawLineBreak = true;
            if (cc === 42 && src.charCodeAt(this.pos + 1) === 47) {
              this.pos += 2;
              closed = true;
              break;
            }
            this.pos += 1;
          }
          if (!closed) this.error(commentStart, "Unterminated comment.", 1010);
          continue;
        }
      }
      break;
    }
    return sawLineBreak;
  }

  private scanNext(): Token {
    while (true) {
      const lineBreakBefore = this.skipTrivia();
      const src = this.source;
      const len = src.length;
      const start = this.pos;
      if (start >= len) return { kind: "eof", text: "", start, end: start, lineBreakBefore };

      const c = src.charCodeAt(start);
      const idStep = isIdStartAt(src, start);
      if (idStep > 0) {
        let i = start + idStep;
        while (i < len) {
          const s = isIdContAt(src, i);
          if (!s) break;
          i += s;
        }
        this.pos = i;
        return { kind: "ident", text: src.slice(start, i), start, end: i, lineBreakBefore };
      }

      if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(start + 1)))) {
        return this.scanNumber(start, lineBreakBefore);
      }
      if (c === 34 || c === 39) return this.scanString(start, c, lineBreakBefore);
      if (c === 96) {
        this.pos = start + 1;
        return this.scanTemplateChunk(start, true, lineBreakBefore);
      }

      const punct = this.scanPunctuator(start, lineBreakBefore);
      if (punct) return punct;
    }
  }

  private scanNumber(start: number, lineBreakBefore: boolean): Token {
    const src = this.source;
    const len = src.length;
    let i = start;
    if (src.charCodeAt(i) === 48) {
      const n = src.charCodeAt(i + 1);
      if (n === 120 || n === 88) { // 0x
        i += 2;
        while (i < len && (isHex(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i += 1;
      } else if (n === 98 || n === 66) { // 0b
        i += 2;
        while (i < len && (src.charCodeAt(i) === 48 || src.charCodeAt(i) === 49 || src.charCodeAt(i) === 95)) i += 1;
      } else if (n === 111 || n === 79) { // 0o
        i += 2;
        while (i < len && ((src.charCodeAt(i) >= 48 && src.charCodeAt(i) <= 55) || src.charCodeAt(i) === 95)) i += 1;
      } else {
        i = this.scanDecimalDigits(i);
      }
    } else {
      i = this.scanDecimalDigits(i);
    }
    if (i < len && src.charCodeAt(i) === 110) i += 1; // bigint 'n'
    this.pos = i;
    return { kind: "number", text: src.slice(start, i), start, end: i, lineBreakBefore };
  }

  private scanDecimalDigits(start: number): number {
    const src = this.source;
    const len = src.length;
    let i = start;
    while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i += 1;
    if (i < len && src.charCodeAt(i) === 46 && src.charCodeAt(i + 1) !== 46) {
      i += 1;
      while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i += 1;
    }
    if (i < len && (src.charCodeAt(i) === 101 || src.charCodeAt(i) === 69)) {
      let j = i + 1;
      if (j < len && (src.charCodeAt(j) === 43 || src.charCodeAt(j) === 45)) j += 1;
      if (j < len && isDigit(src.charCodeAt(j))) {
        i = j + 1;
        while (i < len && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i += 1;
      }
    }
    return i;
  }

  private scanEscape(start: number): { value: string; nextPos: number } {
    const src = this.source;
    const len = src.length;
    const i = start + 1;
    if (i >= len) return { value: "", nextPos: len };
    const ch = src.charCodeAt(i);
    if (ch === 13) return { value: "", nextPos: src.charCodeAt(i + 1) === 10 ? i + 2 : i + 1 };
    if (ch === 10 || ch === 0x2028 || ch === 0x2029) return { value: "", nextPos: i + 1 };
    switch (ch) {
      case 110: return { value: "\n", nextPos: i + 1 };
      case 114: return { value: "\r", nextPos: i + 1 };
      case 116: return { value: "\t", nextPos: i + 1 };
      case 98: return { value: "\b", nextPos: i + 1 };
      case 102: return { value: "\f", nextPos: i + 1 };
      case 118: return { value: "\v", nextPos: i + 1 };
      case 48: return { value: "\0", nextPos: i + 1 };
      case 120: { // \xHH
        const hex = src.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) return { value: String.fromCharCode(parseInt(hex, 16)), nextPos: i + 3 };
        this.error(start, "Hexadecimal digit expected.", 1125);
        return { value: "x", nextPos: i + 1 };
      }
      case 117: { // \uHHHH or \u{H...}
        if (src.charCodeAt(i + 1) === 123) {
          const close = src.indexOf("}", i + 2);
          const hex = close === -1 ? "" : src.slice(i + 2, close);
          if (close !== -1 && /^[0-9a-fA-F]+$/.test(hex)) {
            const cp = parseInt(hex, 16);
            if (cp <= 0x10FFFF) return { value: String.fromCodePoint(cp), nextPos: close + 1 };
          }
          this.error(start, "Invalid Unicode escape sequence.", 1198);
          return { value: "u", nextPos: close === -1 ? i + 2 : close + 1 };
        }
        const hex = src.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) return { value: String.fromCharCode(parseInt(hex, 16)), nextPos: i + 5 };
        this.error(start, "Hexadecimal digit expected.", 1125);
        return { value: "u", nextPos: i + 1 };
      }
      default: return { value: src[i]!, nextPos: i + 1 };
    }
  }

  private scanString(start: number, quote: number, lineBreakBefore: boolean): Token {
    const src = this.source;
    const len = src.length;
    let i = start + 1;
    let value = "";
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === quote) {
        this.pos = i + 1;
        return { kind: "string", text: value, start, end: i + 1, lineBreakBefore };
      }
      if (c === 10 || c === 13) {
        this.error(start, "Unterminated string literal.", 1002);
        this.pos = i;
        return { kind: "string", text: value, start, end: i, lineBreakBefore };
      }
      if (c === 92) {
        const esc = this.scanEscape(i);
        value += esc.value;
        i = esc.nextPos;
      } else {
        value += src[i]!;
        i += 1;
      }
    }
    this.error(start, "Unterminated string literal.", 1002);
    this.pos = len;
    return { kind: "string", text: value, start, end: len, lineBreakBefore };
  }

  private scanTemplateChunk(start: number, isStart: boolean, lineBreakBefore = false): Token {
    const src = this.source;
    const len = src.length;
    let i = this.pos;
    let value = "";
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 96) { // `
        this.pos = i + 1;
        return { kind: isStart ? "template_no_sub" : "template_tail", text: value, start, end: i + 1, lineBreakBefore };
      }
      if (c === 36 && src.charCodeAt(i + 1) === 123) { // ${
        this.pos = i + 2;
        return { kind: isStart ? "template_head" : "template_middle", text: value, start, end: i + 2, lineBreakBefore };
      }
      if (c === 92) {
        const esc = this.scanEscape(i);
        value += esc.value;
        i = esc.nextPos;
      } else if (c === 13) {
        value += "\n";
        i += src.charCodeAt(i + 1) === 10 ? 2 : 1;
      } else {
        value += src[i]!;
        i += 1;
      }
    }
    this.error(start, "Unterminated template literal.", 1160);
    this.pos = len;
    return { kind: isStart ? "template_no_sub" : "template_tail", text: value, start, end: len, lineBreakBefore };
  }

  private scanPunctuator(start: number, lineBreakBefore: boolean): Token | null {
    const src = this.source;
    const s4 = src.slice(start, start + 4);
    if (s4 === ">>>=") { this.pos = start + 4; return { kind: ">>>=", text: s4, start, end: this.pos, lineBreakBefore }; }
    const s3 = src.slice(start, start + 3);
    if (s3 === "===" || s3 === "!==" || s3 === ">>>" || s3 === "<<=" || s3 === ">>=" || s3 === "**=" || s3 === "&&=" || s3 === "||=" || s3 === "??=" || s3 === "...") {
      this.pos = start + 3;
      return { kind: s3, text: s3, start, end: this.pos, lineBreakBefore };
    }
    const s2 = src.slice(start, start + 2);
    if (s2 === "?." && !isDigit(src.charCodeAt(start + 2))) {
      this.pos = start + 2;
      return { kind: "?.", text: s2, start, end: this.pos, lineBreakBefore };
    }
    if (s2 === "==" || s2 === "!=" || s2 === "<=" || s2 === ">=" || s2 === "<<" || s2 === ">>" || s2 === "**" || s2 === "&&" || s2 === "||" || s2 === "??" || s2 === "=>" || s2 === "++" || s2 === "--" || s2 === "+=" || s2 === "-=" || s2 === "*=" || s2 === "/=" || s2 === "%=" || s2 === "&=" || s2 === "|=" || s2 === "^=") {
      this.pos = start + 2;
      return { kind: s2, text: s2, start, end: this.pos, lineBreakBefore };
    }
    const s1 = src[start]!;
    if ("(){}[];,.:?+-*/%!~<>=&|^".includes(s1)) {
      this.pos = start + 1;
      return { kind: s1 as TokKind, text: s1, start, end: this.pos, lineBreakBefore };
    }
    this.error(start, `Invalid character '${s1}'.`, 1127);
    this.pos = start + 1;
    return null;
  }
}
