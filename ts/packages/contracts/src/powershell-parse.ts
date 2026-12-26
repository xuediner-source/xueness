/**
 * A small reader of Windows PowerShell 5.1 command lines, for permission
 * decisions and for checks before a command runs.
 *
 * It finds every command a line can run: in pipelines, script blocks,
 * assignments, control flow and subexpressions, also those inside double-quoted
 * strings. Nothing is evaluated. A word whose value is only known at run time is
 * marked `dynamic`; a variable that the same line sets once to a plain string is
 * filled in. The reader accepts more than PowerShell does and never throws, so
 * its answer says what a line may run, not that the line is valid.
 */

export interface PsWord {
  /** Quotes and escapes removed; variables and subexpressions stay as written. */
  text: string;
  /** Some part is only known at run time. */
  dynamic: boolean;
  /** Began with a quote, so it is a value and no parameter name. */
  quoted: boolean;
  /** `{ … }`; its commands are listed on their own. */
  block?: boolean;
  /** The values of `a, b`; absent for a single value. */
  items?: PsWord[];
}

export interface PsCommand {
  name: PsWord;
  args: PsWord[];
  /** Started with `&` or `.`. */
  called: boolean;
  /** Reads what the command before it hands over. */
  piped: boolean;
  /** Runs once for every item: in a loop, or in a block of `ForEach-Object`. */
  repeated: boolean;
  /** At the top of the line, not inside a block, a subexpression or a function. */
  top: boolean;
  /** Where it starts in the text. */
  at: number;
}

/** `[IO.File]::Delete('a')` has the type `IO.File`; `$x.Delete()` has none. */
export interface PsCall { type: string | null; member: string; args: string; repeated: boolean }

export interface ParsedPowerShell {
  commands: PsCommand[];
  calls: PsCall[];
  /** `&&` and `||`, which Windows PowerShell 5.1 does not have. */
  chains: string[];
  /** Where output is sent, without `2>&1`. */
  redirects: string[];
  /** Names of functions the line defines, in lower case. */
  functions: ReadonlySet<string>;
  /** False when a quote or a bracket is never closed. */
  closed: boolean;
}

interface Scope { repeated: boolean; top: boolean }

const SINGLE = "'\u2018\u2019\u201a\u201b", DOUBLE = '"\u201c\u201d\u201e';
const SPACE = /[ \t\v\f\u0085\p{Zs}\p{Zl}\p{Zp}]/u;
const ESCAPES: Record<string, string> = { 0: "\0", a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const NUMBER = /(?:0x[0-9a-f]+|(?:\d+(?:\.(?!\.)\d*)?|\.\d+)(?:e[+-]?\d+)?)[dlu]*(?:[kmgtp]b)?(?=$|[\s(){}\],;|&+\-*/%=<>.])/iuy;
const REDIRECT = /[1-6*]?>>?(?:&[1-6])?/y;
const VARIABLE = /\$(?:[$^?]|(?:[\p{L}\p{N}_]+:(?=[\p{L}\p{N}_]))?[\p{L}\p{N}_]+)/uy;
const ASSIGNMENT = /(?:[-+*/%]|\?\?)?=(?!=)/y;
const KEYWORD = /[A-Za-z]+(?=$|[\s({;}#])/y;
const CONDITIONS = new Set(["if", "elseif", "while", "until", "switch", "for"]), LOOPS = new Set(["while", "for", "foreach", "do"]);
/** Keywords only in front of a block; elsewhere they may be the name of a command. */
const BLOCKS = new Set(["else", "do", "try", "finally", "begin", "process", "end", "dynamicparam", "data", "parallel", "sequence", "inlinescript", "default", "catch", "trap"]);
const DEFINITIONS = new Set(["function", "filter", "workflow", "configuration", "class", "enum"]), ENDINGS = new Set(["return", "throw", "exit"]);
const CONTINUES: Record<string, readonly string[]> = { if: ["elseif", "else"], elseif: ["elseif", "else"], try: ["catch", "finally"], catch: ["catch", "finally"], do: ["while", "until"] };
const EACH = new Set(["foreach-object", "foreach", "%", "where-object", "where", "?"]), MAX_DEPTH = 40;

const word = (text: string, dynamic = false, quoted = false): PsWord => ({ text, dynamic, quoted });

class Reader {
  readonly commands: PsCommand[] = [];
  readonly calls: PsCall[] = [];
  readonly chains: string[] = [];
  readonly redirects: string[] = [];
  readonly functions = new Set<string>();
  closed = true;
  #i = 0;
  #depth = 0;
  readonly #s: string;
  readonly #set = new Map<string, PsWord | null>();

  constructor(source: string) { this.#s = source; }

  run(): void { this.#statements(null, { repeated: false, top: true }); }

  #ch(): string { return this.#s[this.#i] ?? ""; }
  #at(offset: number): string { return this.#s[this.#i + offset] ?? ""; }
  #take(pattern: RegExp): string | null {
    pattern.lastIndex = this.#i;
    const found = pattern.exec(this.#s)?.[0];
    if (!found) return null;
    this.#i += found.length;
    return found;
  }

  /** Spaces, comments and line continuations; with `breaks` also the ends of lines and statements. */
  #space(breaks = false): void {
    for (;;) {
      const c = this.#ch();
      if (!c) return;
      if (SPACE.test(c) || (breaks && (c === "\n" || c === "\r" || c === ";"))) this.#i += 1;
      else if (c === "`" && (this.#at(1) === "\n" || this.#at(1) === "\r")) this.#i += this.#at(1) === "\r" && this.#at(2) === "\n" ? 3 : 2;
      else if (c === "#") while (this.#ch() && this.#ch() !== "\n" && this.#ch() !== "\r") this.#i += 1;
      else if (c === "<" && this.#at(1) === "#") this.#skipTo("#>");
      else return;
    }
  }

  #skipTo(end: string): void {
    const at = this.#s.indexOf(end, this.#i);
    if (at < 0) this.closed = false;
    this.#i = at < 0 ? this.#s.length : at + end.length;
  }

  /** Statements up to `close`, which is consumed, or to the end of the text. */
  #statements(close: string | null, scope: Scope): void {
    this.#depth += 1;
    if (this.#depth > MAX_DEPTH) { this.closed = false; this.#i = this.#s.length; }
    for (;;) {
      this.#space(true);
      if (!this.#ch()) { if (close) this.closed = false; break; }
      if (this.#ch() === close) { this.#i += 1; break; }
      const before = this.#i;
      if (!")}],".includes(this.#ch())) this.#statement(scope);
      if (this.#i === before) this.#i += 1;
    }
    this.#depth -= 1;
  }

  #group(close: string, scope: Scope, repeated = scope.repeated): void {
    this.#i += 1;
    this.#statements(close, { repeated, top: false });
  }

  #block(scope: Scope, repeated = scope.repeated): void {
    this.#space(true);
    if (this.#ch() === "{") this.#group("}", scope, repeated);
  }

  /** Returns the value when the whole statement is one plain string or block. */
  #statement(scope: Scope): PsWord | null {
    if (this.#take(/:[A-Za-z_]\w*(?=\s)/y)) this.#space(true);
    const start = this.#i, key = this.#take(KEYWORD)?.toLowerCase();
    if (key) {
      if (this.#keyword(key, scope)) { this.#continued(key, scope); return null; }
      this.#i = start;
    }
    return this.#pipeline(scope);
  }

  /** `else` after `if`, `catch` after `try` and so on belong to the same statement. */
  #continued(key: string, scope: Scope): void {
    for (let last = key; CONTINUES[last];) {
      const start = this.#i;
      this.#space(true);
      const next = this.#take(KEYWORD)?.toLowerCase();
      if (!next || !CONTINUES[last]!.includes(next) || !this.#keyword(next, scope)) { this.#i = start; return; }
      last = next;
    }
  }

  #keyword(key: string, scope: Scope): boolean {
    this.#space();
    if (key === "using" && /^(?:namespace|module|assembly|type|command)\b/iu.test(this.#s.slice(this.#i, this.#i + 10))) {
      while (this.#ch() && !"\n\r;".includes(this.#ch())) this.#i += 1;
      return true;
    }
    if (key === "break" || key === "continue") { this.#take(/[A-Za-z_]\w*/y); return true; }
    if (ENDINGS.has(key)) { if (this.#ch() && !"\n\r;)}|".includes(this.#ch())) this.#statement(scope); return true; }
    if (key === "param") { this.#space(true); if (this.#ch() !== "(") return false; this.#group(")", scope); return true; }
    if (DEFINITIONS.has(key)) {
      const name = this.#take(/[^\s({;]+/y);
      if (!name) return false;
      this.functions.add(name.toLowerCase().replace(/^(?:global|script|local|private):/u, ""));
      while (this.#ch() && !"({;".includes(this.#ch())) this.#i += 1;
      if (this.#ch() === "(") this.#group(")", scope);
      this.#space(true);
      if (key === "enum") this.#skipTo("}");
      else this.#block({ ...scope, top: false });
      return true;
    }
    if (key === "foreach" || CONDITIONS.has(key)) return this.#condition(key, scope);
    if (!BLOCKS.has(key)) return false;
    const start = this.#i;
    while (this.#ch() && !"{;\n\r|)}".includes(this.#ch())) this.#i += 1;
    // `catch [Type] {`, `data name {`; anything longer in between is an ordinary command line.
    const between = this.#s.slice(start, this.#i).trim();
    this.#space(true);
    if (this.#ch() !== "{" || (between && !(key === "catch" || key === "trap" || key === "data"))) return key === "else" && !between ? true : (this.#i = start, key === "else");
    this.#block(scope, scope.repeated || LOOPS.has(key));
    return true;
  }

  #condition(key: string, scope: Scope): boolean {
    while (this.#ch() === "-") { this.#take(/-[A-Za-z]*/y); this.#space(); if (this.#ch() && !"-({".includes(this.#ch())) this.#argument(scope); this.#space(); }
    this.#space(true);
    if (this.#ch() === "(") {
      if (key === "foreach") {
        this.#i += 1; this.#space(true);
        if (this.#ch() === "$") this.#variable(scope);
        this.#space(true);
        if (/^in(?![\p{L}\p{N}_-])/iu.test(this.#s.slice(this.#i, this.#i + 3))) this.#i += 2;
        this.#statements(")", { ...scope, top: false });
      } else this.#group(")", scope);
    } else if (this.#ch() !== "{") return false;
    this.#block(scope, scope.repeated || LOOPS.has(key));
    return true;
  }

  #pipeline(scope: Scope): PsWord | null {
    let piped = false, value: PsWord | null = null, elements = 0;
    for (;;) {
      value = this.#element(piped, scope);
      elements += 1;
      this.#space();
      const two = this.#ch() + this.#at(1);
      if (two === "||" || two === "&&") { this.chains.push(two); this.#i += 2; piped = false; }
      else if (this.#ch() === "|") { this.#i += 1; piped = true; }
      else { if (this.#ch() === "&") this.#i += 1; return elements === 1 ? value : null; }
      this.#space(true);
      if (!this.#ch() || ")}]".includes(this.#ch())) return null;
    }
  }

  #element(piped: boolean, scope: Scope): PsWord | null {
    const c = this.#ch(), next = this.#at(1);
    if (c === "&" || (c === "." && (!next || SPACE.test(next) || ("$({&" + SINGLE + DOUBLE).includes(next)))) {
      this.#i += 1;
      this.#space();
      return this.#command(true, piped, scope);
    }
    NUMBER.lastIndex = this.#i;
    const expression = ("$([{+!,@-\u2013\u2014\u2015" + SINGLE + DOUBLE).includes(c) || NUMBER.test(this.#s);
    return expression ? this.#expression(scope) : this.#command(false, piped, scope);
  }

  #command(called: boolean, piped: boolean, scope: Scope): null {
    const at = this.#i, name = this.#argument(scope);
    if (!name) return null;
    const command: PsCommand = { name, args: [], called, piped, repeated: scope.repeated, top: scope.top, at };
    if (!name.block) this.commands.push(command);
    const inner = { repeated: scope.repeated || EACH.has(name.text.toLowerCase()), top: false };
    for (let list = false; ;) {
      this.#space();
      if (!this.#ch() || "\n\r;|)}&".includes(this.#ch())) return null;
      if (this.#ch() === ",") { this.#i += 1; list = true; this.#space(true); continue; }
      if (this.#redirect(scope)) continue;
      if (this.#take(/--%(?=$|\s)/y)) {
        const from = this.#i;
        while (this.#ch() && !"\n\r|".includes(this.#ch())) this.#i += 1;
        command.args.push(...this.#s.slice(from, this.#i).split(/\s+/u).filter(Boolean).map((text) => word(text.replace(/"/gu, ""))));
        continue;
      }
      const value = this.#argument(inner);
      if (!value) { this.#i += 1; continue; }
      const last = command.args.at(-1);
      if (list && last) command.args[command.args.length - 1] = { ...last, text: `${last.text},${value.text}`, dynamic: last.dynamic || value.dynamic, items: [...last.items ?? [last], value] };
      else command.args.push(value);
      list = false;
    }
  }

  #redirect(scope: Scope): boolean {
    const mark = this.#take(REDIRECT);
    if (!mark) return false;
    this.#space();
    if (!mark.includes("&")) { const target = this.#argument(scope); if (target) this.redirects.push(target.text); }
    return true;
  }

  /** One word of a command: a name, a value or a parameter. Null where none starts. */
  #argument(scope: Scope): PsWord | null {
    const c = this.#ch();
    if (c === "{") { this.#group("}", scope); return { ...word("{}"), block: true }; }
    if (c === "(") { this.#group(")", scope); this.#members(scope); return word("()", true); }
    if (c === "@") {
      const literal = this.#literal(scope);
      if (literal) return literal;
    }
    if (c && (SINGLE + DOUBLE).includes(c)) {
      const text = SINGLE.includes(c) ? word(this.#single(), false, true) : this.#double(scope);
      return this.#members(scope) ? word("()", true) : text;
    }
    return this.#bare(scope);
  }

  #bare(scope: Scope): PsWord | null {
    const start = this.#i;
    let text = "", dynamic = false, block = false;
    for (;;) {
      const c = this.#ch();
      // `$x.Delete()` and `$x[0]` may stand in an argument as they are.
      if (c === "(" && this.#s[start] === "$" && /\.[\p{L}_][\p{L}\p{N}_]*$/u.test(text)) { this.#i -= text.length - text.lastIndexOf("."); this.#members(scope); dynamic = true; continue; }
      if (!c || SPACE.test(c) || "\n\r(){};,|&>".includes(c)) break;
      if (c === "`") {
        const next = this.#at(1);
        if (!next || next === "\n" || next === "\r") break;
        text += ESCAPES[next] ?? next; this.#i += 2;
      } else if (SINGLE.includes(c)) text += this.#single();
      else if (DOUBLE.includes(c)) { const part = this.#double(scope); text += part.text; dynamic ||= part.dynamic; }
      else if (c === "$") { const part = this.#variable(scope); text += part.text; dynamic ||= part.dynamic; block ||= part.block === true; }
      else { text += c; this.#i += 1; }
    }
    if (this.#i === start) return null;
    if (/^[\u2013-\u2015]/u.test(text)) text = `-${text.slice(1)}`;
    return { ...word(text, dynamic), ...block ? { block } : {} };
  }

  /** `.Name`, `.Call(…)`, `::Call(…)` and `[index]` after a value. True when at least one was read. */
  #members(scope: Scope, type: string | null = null): boolean {
    let read = false;
    for (;;) {
      if (this.#ch() === "[" && (type === null || read)) { this.#group("]", scope); read = true; continue; }
      const member = this.#take(/(?:\.|::)\s*[\p{L}_][\p{L}\p{N}_]*/uy);
      if (!member) return read;
      read = true;
      const name = member.replace(/^[.:\s]+/u, ""), each = /^(?:foreach|where)$/iu.test(name);
      if (this.#ch() === "(") {
        const from = this.#i + 1;
        this.#group(")", scope, scope.repeated || each);
        this.calls.push({ type: member.startsWith("::") ? type : null, member: name, args: this.#s.slice(from, this.#i - 1), repeated: scope.repeated });
      } else if (each && this.#ch() === "{") this.#group("}", scope, true);
    }
  }

  /** Values, operators and calls, up to the end of the statement or of the pipeline element. */
  #expression(scope: Scope): PsWord | null {
    let value: PsWord | null = null, parts = 0, operand = true, pending = false, target: string | null = null, assigned: string | null = null;
    const push = (next: PsWord | null): void => { parts += 1; value = parts === 1 ? next : null; operand = false; pending = false; };
    for (;;) {
      this.#space();
      const c = this.#ch();
      if (!c || ";|)}]&".includes(c)) break;
      if (c === "\n" || c === "\r") {
        if (!pending) break;
        this.#space(true);
        // Nothing that is still missing here can start like a command, so this is the next statement.
        if (/[\p{L}%?&~]/u.test(this.#ch()) || (this.#ch() === "." && SPACE.test(this.#at(1)))) break;
        continue;
      }
      if (!operand && this.#redirect(scope)) continue;
      if (c === "$") {
        const from = this.#i, found = this.#variable(scope);
        if (parts === 0) target = this.#s.slice(from, this.#i);
        push(found);
        if (this.#members(scope)) { value = null; parts += 1; target &&= ""; }
      } else if (SINGLE.includes(c)) { push(word(this.#single(), false, true)); if (this.#members(scope)) value = null; }
      else if (DOUBLE.includes(c)) { push(this.#double(scope)); if (this.#members(scope)) value = null; }
      else if (c === "@") { push(this.#literal(scope) ?? (this.#i += 1, null)); if (this.#members(scope)) value = null; }
      else if (c === "(") { this.#group(")", scope); push(null); this.#members(scope); }
      else if (c === "{") { this.#group("}", scope); push({ ...word("{}"), block: true }); if (this.#members(scope)) value = null; }
      else if (c === "[" && operand) { const type = this.#type(scope); if (this.#members(scope, type)) push(null); }
      else if (!operand && (assigned = this.#take(ASSIGNMENT))) {
        this.#space(true);
        const given = this.#ch() ? this.#statement(scope) : null;
        if (target) this.#remember(target, assigned === "=" && parts === 1 ? given : null);
        return null;
      } else if (this.#take(/\+\+|--/y)) pending = false;
      else if (this.#take(/\.\.|[-\u2013-\u2015][A-Za-z]+/uy) || this.#take(/[-+*/%!,=<\u2013-\u2015]/uy)) { operand = true; pending = true; parts += 1; value = null; }
      else if (this.#take(NUMBER) || this.#take(/[\p{L}\p{N}_]+/uy)) { push(null); this.#members(scope); }
      else this.#i += 1;
    }
    return value;
  }

  #remember(name: string, value: PsWord | null): void {
    const key = variableKey(name);
    this.#set.set(key, this.#set.has(key) || !value || value.dynamic ? null : value);
  }

  /** The text of `[Type]` or `[Attribute(…)]`; a script block in an attribute runs when the value is checked. */
  #type(scope: Scope): string {
    const start = this.#i + 1;
    for (let depth = 0; this.#ch();) {
      const c = this.#ch();
      if (c === "{") this.#group("}", scope);
      else if (SINGLE.includes(c)) this.#single();
      else if (DOUBLE.includes(c)) this.#double(scope);
      else {
        this.#i += 1;
        if (c === "[") depth += 1;
        else if (c === "]" && (depth -= 1) === 0) return this.#s.slice(start, this.#i - 1).trim();
      }
    }
    this.closed = false;
    return "";
  }

  /** `$x`, `${x}`, `$env:X` and `$( … )`. */
  #variable(scope: Scope): PsWord {
    if (this.#at(1) === "(") { this.#i += 1; this.#group(")", scope); return word("$()", true); }
    let name: string | null;
    if (this.#at(1) === "{") { const from = this.#i; this.#skipTo("}"); name = `$${this.#s.slice(from + 2, this.#i - 1)}`; }
    else name = this.#take(VARIABLE);
    if (!name) { this.#i += 1; return word("$"); }
    const key = variableKey(name);
    if (key === "true" || key === "false" || key === "null") return word(`$${key}`);
    const known = this.#set.get(key);
    return known ? { ...known } : word(name, true);
  }

  #single(): string {
    let text = "";
    for (this.#i += 1; ; this.#i += 1) {
      if (!this.#ch()) { this.closed = false; return text; }
      if (SINGLE.includes(this.#ch())) { if (!this.#at(1) || !SINGLE.includes(this.#at(1))) { this.#i += 1; return text; } this.#i += 1; }
      text += this.#ch();
    }
  }

  #double(scope: Scope): PsWord {
    let text = "", dynamic = false;
    this.#i += 1;
    for (;;) {
      const c = this.#ch(), next = this.#at(1);
      if (!c) { this.closed = false; break; }
      if (DOUBLE.includes(c)) { this.#i += 1; if (!next || !DOUBLE.includes(next)) break; text += '"'; this.#i += 1; }
      else if (c === "`") { text += ESCAPES[next] ?? next; this.#i += 2; }
      else if (c === "$") { const part = this.#variable({ ...scope, top: false }); text += part.text; dynamic ||= part.dynamic; }
      else { text += c; this.#i += 1; }
    }
    return word(text, dynamic, true);
  }

  /** `@( … )`, `@{ … }`, here-strings and `@name`. Null for a lone `@`. */
  #literal(scope: Scope): PsWord | null {
    const next = this.#at(1);
    if (next === "(") { this.#i += 1; this.#group(")", scope); return word("@()", true); }
    if (next === "{") { this.#i += 2; this.#hash({ ...scope, top: false }); return word("@{}", true); }
    if (next && (SINGLE + DOUBLE).includes(next)) return this.#hereString(next, scope);
    const name = this.#take(/@[\p{L}_][\p{L}\p{N}_:]*/uy);
    return name ? word(name, true) : null;
  }

  #hash(scope: Scope): void {
    for (;;) {
      this.#space(true);
      if (!this.#ch()) { this.closed = false; return; }
      if (this.#ch() === "}") { this.#i += 1; return; }
      const before = this.#i;
      if (!this.#take(/[^\s=}"'$(\u2018-\u201e]+/uy)) this.#argument(scope);
      this.#space();
      if (this.#ch() === "=") { this.#i += 1; this.#space(true); if (this.#ch() !== "}") this.#statement(scope); }
      if (this.#i === before) this.#i += 1;
    }
  }

  #hereString(quote: string, scope: Scope): PsWord {
    const expands = DOUBLE.includes(quote), start = /\n|\r\n?/gu;
    start.lastIndex = this.#i;
    const from = start.exec(this.#s) ? start.lastIndex : this.#s.length;
    const close = new RegExp(`(?:^|\\r\\n|\\n|\\r)[${expands ? DOUBLE : SINGLE}]@`, "gu"), rest = this.#s.slice(from), found = close.exec(rest);
    if (!found) this.closed = false;
    const text = found ? rest.slice(0, found.index) : rest;
    let dynamic = false;
    if (expands) for (this.#i = from; this.#i < from + text.length;) {
      if (this.#ch() === "`") this.#i += 2;
      else if (this.#ch() === "$") dynamic = this.#variable({ ...scope, top: false }).dynamic || dynamic;
      else this.#i += 1;
    }
    this.#i = found ? from + close.lastIndex : this.#s.length;
    return word(text, dynamic, true);
  }
}

const variableKey = (name: string): string => name.replace(/^\$/u, "").toLowerCase().replace(/^(?:script|global|local|private|variable|using):/u, "");

export function parsePowerShell(source: string): ParsedPowerShell {
  const reader = new Reader(source);
  reader.run();
  return { commands: reader.commands, calls: reader.calls, chains: reader.chains, redirects: reader.redirects, functions: reader.functions, closed: reader.closed };
}
