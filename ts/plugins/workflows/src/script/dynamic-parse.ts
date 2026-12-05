/** Top-level recursive-descent parser for the dynamic workflow TypeScript subset. */
import {
  computeLineStarts, DynNodeFlags, DynSyntaxKind, lineAndCharOf,
  type DynBlock, type DynCaseClause, type DynCatchClause, type DynDefaultClause,
  type DynExpression, type DynForInitializer, type DynIdentifier, type DynParameterDeclaration,
  type DynPropertyName, type DynSourceFile, type DynStatement, type DynToken,
  type DynTypeNode, type DynVariableDeclaration, type DynVariableDeclarationList,
} from "./dynamic-ast.ts";
import { DynLexer, HARD_RESERVED, type TokKind, type Token } from "./dynamic-lex.ts";
import { parseAssignmentExpression, parseExpression } from "./dynamic-parse-expr.ts";
import {
  isBindingIdent, parseBindingName, parseInterfaceDeclaration, parseParameterList,
  parsePropertyName, parseTypeAliasDeclaration, parseTypeNode, type DynParserCore,
} from "./dynamic-parse-types.ts";

const MAX_PARSE_DEPTH = 128;

class ParseAbort extends Error {}

class DynParser implements DynParserCore {
  readonly lex: DynLexer;
  private depth = 0;

  constructor(source: string) { this.lex = new DynLexer(source); }
  tok(): Token { return this.lex.token; }
  at(kind: TokKind): boolean { return this.lex.token.kind === kind; }
  atWord(word: string): boolean { return this.lex.token.kind === "ident" && this.lex.token.text === word; }
  eat(kind: TokKind): boolean { if (this.lex.token.kind !== kind) return false; this.lex.next(); return true; }
  eatWord(word: string): boolean { if (!this.atWord(word)) return false; this.lex.next(); return true; }

  expect(kind: TokKind, message?: string): Token {
    const t = this.lex.token;
    if (t.kind === kind) return this.lex.next();
    this.error(message ?? `'${kind}' expected.`, t.start);
    return t;
  }

  expectIdent(allowReserved = false): DynIdentifier {
    const t = this.lex.token;
    if (t.kind === "ident" && (allowReserved || !HARD_RESERVED.has(t.text))) {
      this.lex.next();
      return { kind: DynSyntaxKind.Identifier, text: t.text, start: t.start, end: t.end };
    }
    this.error(`Identifier expected, got '${t.text || t.kind}'.`, t.start);
    return { kind: DynSyntaxKind.Identifier, text: "", start: t.start, end: t.start };
  }

  eatSemicolon(): void {
    if (this.eat(";") || this.at("eof") || this.at("}") || this.tok().lineBreakBefore) return;
    this.error("';' expected.", this.tok().start);
  }

  error(message: string, start = this.lex.token.start, code = 1005): void { this.lex.error(start, message, code); }

  withDepth<T>(fn: () => T): T {
    if (this.depth >= MAX_PARSE_DEPTH) {
      this.error(`Maximum syntax nesting depth (${MAX_PARSE_DEPTH}) exceeded.`, this.tok().start, 1099);
      throw new ParseAbort();
    }
    this.depth += 1;
    try { return fn(); } finally { this.depth -= 1; }
  }

  tryParse<T>(fn: () => T | null): T | null {
    const saved = this.lex.save();
    const prevDepth = this.depth;
    try {
      const result = fn();
      if (result !== null && this.lex.diagnostics.length === saved.diagCount) return result;
    } catch (err) {
      if (!(err instanceof ParseAbort)) throw err;
    }
    this.lex.restore(saved);
    this.depth = prevDepth;
    return null;
  }

  parseExpression(allowIn = true): DynExpression { return parseExpression(this, allowIn); }
  parseAssignmentExpression(allowIn = true): DynExpression { return parseAssignmentExpression(this, allowIn); }
  parseTypeNode(): DynTypeNode { return parseTypeNode(this); }
  parseBindingName() { return parseBindingName(this); }
  parseParameterList(): DynParameterDeclaration[] { return parseParameterList(this); }
  parsePropertyName(): DynPropertyName { return parsePropertyName(this); }

  parseProgram(): DynStatement[] {
    const statements: DynStatement[] = [];
    try {
      while (!this.at("eof")) {
        const before = this.tok().start;
        statements.push(this.parseStatement());
        if (this.tok().start === before && !this.at("eof")) this.lex.next();
      }
    } catch (err) {
      if (!(err instanceof ParseAbort)) throw err;
    }
    return statements;
  }

  parseBlock(): DynBlock {
    return this.withDepth(() => {
      const open = this.expect("{");
      const statements: DynStatement[] = [];
      while (!this.at("}") && !this.at("eof")) {
        const before = this.tok().start;
        statements.push(this.parseStatement());
        if (this.tok().start === before && !this.at("}") && !this.at("eof")) this.lex.next();
      }
      const close = this.expect("}");
      return { kind: DynSyntaxKind.Block, statements, start: open.start, end: close.end };
    });
  }

  parseStatement(): DynStatement {
    return this.withDepth(() => {
      const t = this.tok();
      if (t.kind === ";") { this.lex.next(); return { kind: DynSyntaxKind.EmptyStatement, start: t.start, end: t.end }; }
      if (t.kind === "{") return this.parseBlock();
      if (t.kind === "ident") {
        if (t.text === "export" || t.text === "declare") return this.parseModifiedStatement();
        if (t.text === "const" || t.text === "var") return this.parseVariableStatement();
        if (t.text === "let" && this.peekCheck((n) => n.kind === "[" || n.kind === "{" || isBindingIdent(n))) return this.parseVariableStatement();
        if (t.text === "interface" && this.peekCheck((n) => !n.lineBreakBefore && isBindingIdent(n))) {
          this.lex.next();
          return parseInterfaceDeclaration(this, t.start);
        }
        if (t.text === "type" && this.looksLikeTypeAlias()) {
          this.lex.next();
          return parseTypeAliasDeclaration(this, t.start);
        }
        if (t.text === "if") return this.parseIfStatement();
        if (t.text === "for") return this.parseForStatement();
        if (t.text === "while") return this.parseWhileStatement();
        if (t.text === "do") return this.parseDoStatement();
        if (t.text === "switch") return this.parseSwitchStatement();
        if (t.text === "try") return this.parseTryStatement();
        if (t.text === "return") return this.parseReturnStatement();
        if (t.text === "break" || t.text === "continue") return this.parseJumpStatement(t.text === "break");
        if (t.text === "throw") return this.parseThrowStatement();
        if (t.text === "debugger") { this.lex.next(); this.eatSemicolon(); return { kind: DynSyntaxKind.DebuggerStatement, start: t.start, end: t.end }; }
        if (t.text === "with") return this.parseWithStatement();
        if (t.text === "function" || (t.text === "async" && this.peekCheck((n) => !n.lineBreakBefore && n.kind === "ident" && n.text === "function"))) {
          return this.skipDeclaration(DynSyntaxKind.FunctionDeclaration);
        }
        if (t.text === "class") return this.skipDeclaration(DynSyntaxKind.ClassDeclaration);
        if (t.text === "import") return this.skipUntilStatementEnd(DynSyntaxKind.ImportDeclaration);
        if (isBindingIdent(t) && this.peekCheck((n) => n.kind === ":")) {
          this.lex.next(); this.lex.next();
          const stmt = this.parseStatement();
          return { kind: DynSyntaxKind.LabeledStatement, start: t.start, end: stmt.end };
        }
      }
      const expression = this.parseExpression(true);
      this.eatSemicolon();
      return { kind: DynSyntaxKind.ExpressionStatement, expression, start: expression.start, end: expression.end };
    });
  }

  private peekCheck(pred: (next: Token) => boolean): boolean {
    const saved = this.lex.save();
    this.lex.next();
    const ok = pred(this.tok());
    this.lex.restore(saved);
    return ok;
  }

  private looksLikeTypeAlias(): boolean {
    const saved = this.lex.save();
    this.lex.next();
    const n = this.tok();
    if (n.lineBreakBefore || !isBindingIdent(n)) { this.lex.restore(saved); return false; }
    this.lex.next();
    const ok = this.at("=") || this.at("<");
    this.lex.restore(saved);
    return ok;
  }

  private parseModifiedStatement(): DynStatement {
    const start = this.tok().start;
    const modifiers: DynToken[] = [];
    while (this.atWord("export") || this.atWord("declare")) {
      const m = this.lex.next();
      modifiers.push({ kind: m.text === "export" ? DynSyntaxKind.ExportKeyword : DynSyntaxKind.DeclareKeyword, start: m.start, end: m.end });
    }
    if (this.atWord("const") || this.atWord("let") || this.atWord("var")) return this.parseVariableStatement(modifiers, start);
    if (this.atWord("interface")) { this.lex.next(); return parseInterfaceDeclaration(this, start, modifiers); }
    if (this.atWord("type")) { this.lex.next(); return parseTypeAliasDeclaration(this, start, modifiers); }
    if (this.atWord("function") || (this.atWord("async") && this.peekCheck((n) => !n.lineBreakBefore && n.kind === "ident" && n.text === "function"))) {
      return this.skipDeclaration(DynSyntaxKind.FunctionDeclaration, start);
    }
    if (this.atWord("class")) return this.skipDeclaration(DynSyntaxKind.ClassDeclaration, start);
    return this.skipUntilStatementEnd(DynSyntaxKind.ExportDeclaration, start);
  }

  private parseVariableDeclarationList(allowIn: boolean): DynVariableDeclarationList {
    const kw = this.lex.next();
    const flags = kw.text === "const" ? DynNodeFlags.Const : kw.text === "let" ? DynNodeFlags.Let : DynNodeFlags.None;
    const declarations: DynVariableDeclaration[] = [];
    do {
      const dStart = this.tok().start;
      const name = parseBindingName(this);
      this.eat("!");
      const type = this.eat(":") ? parseTypeNode(this) : undefined;
      const initializer = this.eat("=") ? parseAssignmentExpression(this, allowIn) : undefined;
      declarations.push({ kind: DynSyntaxKind.VariableDeclaration, name, ...(type ? { type } : {}), ...(initializer ? { initializer } : {}), start: dStart, end: (initializer ?? type ?? name).end });
    } while (this.eat(","));
    return { kind: DynSyntaxKind.VariableDeclarationList, flags, declarations, start: kw.start, end: declarations[declarations.length - 1]!.end };
  }

  private parseVariableStatement(modifiers?: readonly DynToken[], start = this.tok().start): DynStatement {
    const declarationList = this.parseVariableDeclarationList(true);
    this.eatSemicolon();
    return { kind: DynSyntaxKind.VariableStatement, ...(modifiers?.length ? { modifiers } : {}), declarationList, start, end: declarationList.end };
  }

  private parseIfStatement(): DynStatement {
    const start = this.lex.next().start;
    this.expect("(");
    const expression = this.parseExpression(true);
    this.expect(")");
    const thenStatement = this.parseStatement();
    const elseStatement = this.eatWord("else") ? this.parseStatement() : undefined;
    return { kind: DynSyntaxKind.IfStatement, expression, thenStatement, ...(elseStatement ? { elseStatement } : {}), start, end: (elseStatement ?? thenStatement).end };
  }

  private parseForStatement(): DynStatement {
    const start = this.lex.next().start;
    let awaitModifier: DynToken | undefined;
    if (this.atWord("await")) {
      const a = this.lex.next();
      awaitModifier = { kind: DynSyntaxKind.AwaitKeyword, start: a.start, end: a.end };
    }
    this.expect("(");
    let initializer: DynForInitializer | undefined;
    if (!this.at(";")) {
      if (this.atWord("const") || this.atWord("var") || (this.atWord("let") && this.peekCheck((n) => n.kind === "[" || n.kind === "{" || isBindingIdent(n)))) {
        initializer = this.parseVariableDeclarationList(false);
      } else {
        initializer = this.parseExpression(false);
      }
      if (this.eatWord("of")) {
        const expression = parseAssignmentExpression(this, true);
        this.expect(")");
        const statement = this.parseStatement();
        return { kind: DynSyntaxKind.ForOfStatement, ...(awaitModifier ? { awaitModifier } : {}), initializer, expression, statement, start, end: statement.end };
      }
      if (this.eatWord("in")) {
        const expression = this.parseExpression(true);
        this.expect(")");
        const statement = this.parseStatement();
        return { kind: DynSyntaxKind.ForInStatement, initializer, expression, statement, start, end: statement.end };
      }
    }
    this.expect(";");
    const condition = this.at(";") ? undefined : this.parseExpression(true);
    this.expect(";");
    const incrementor = this.at(")") ? undefined : this.parseExpression(true);
    this.expect(")");
    const statement = this.parseStatement();
    return { kind: DynSyntaxKind.ForStatement, ...(initializer ? { initializer } : {}), ...(condition ? { condition } : {}), ...(incrementor ? { incrementor } : {}), statement, start, end: statement.end };
  }

  private parseWhileStatement(): DynStatement {
    const start = this.lex.next().start;
    this.expect("(");
    const expression = this.parseExpression(true);
    this.expect(")");
    const statement = this.parseStatement();
    return { kind: DynSyntaxKind.WhileStatement, expression, statement, start, end: statement.end };
  }

  private parseDoStatement(): DynStatement {
    const start = this.lex.next().start;
    const statement = this.parseStatement();
    if (!this.eatWord("while")) this.error("'while' expected.", this.tok().start);
    this.expect("(");
    const expression = this.parseExpression(true);
    const close = this.expect(")");
    this.eat(";");
    return { kind: DynSyntaxKind.DoStatement, statement, expression, start, end: close.end };
  }

  private parseSwitchStatement(): DynStatement {
    const start = this.lex.next().start;
    this.expect("(");
    const expression = this.parseExpression(true);
    this.expect(")");
    this.expect("{");
    const clauses: (DynCaseClause | DynDefaultClause)[] = [];
    while (!this.at("}") && !this.at("eof")) {
      const cStart = this.tok().start;
      if (this.eatWord("case")) {
        const caseExpr = this.parseExpression(true);
        this.expect(":");
        const stmts: DynStatement[] = [];
        while (!this.at("}") && !this.at("eof") && !this.atWord("case") && !this.atWord("default")) stmts.push(this.parseStatement());
        clauses.push({ kind: DynSyntaxKind.CaseClause, expression: caseExpr, statements: stmts, start: cStart, end: stmts.length ? stmts[stmts.length - 1]!.end : caseExpr.end });
      } else if (this.eatWord("default")) {
        const colon = this.expect(":");
        const stmts: DynStatement[] = [];
        while (!this.at("}") && !this.at("eof") && !this.atWord("case") && !this.atWord("default")) stmts.push(this.parseStatement());
        clauses.push({ kind: DynSyntaxKind.DefaultClause, statements: stmts, start: cStart, end: stmts.length ? stmts[stmts.length - 1]!.end : colon.end });
      } else {
        this.error("'case' or 'default' expected.", this.tok().start);
        this.lex.next();
      }
    }
    const close = this.expect("}");
    return { kind: DynSyntaxKind.SwitchStatement, expression, caseBlock: { clauses }, start, end: close.end };
  }

  private parseTryStatement(): DynStatement {
    const start = this.lex.next().start;
    const tryBlock = this.parseBlock();
    let catchClause: DynCatchClause | undefined;
    if (this.atWord("catch")) {
      const cStart = this.lex.next().start;
      let variableDeclaration: DynVariableDeclaration | undefined;
      if (this.eat("(")) {
        const dStart = this.tok().start;
        const name = parseBindingName(this);
        const type = this.eat(":") ? parseTypeNode(this) : undefined;
        this.expect(")");
        variableDeclaration = { kind: DynSyntaxKind.VariableDeclaration, name, ...(type ? { type } : {}), start: dStart, end: (type ?? name).end };
      }
      const block = this.parseBlock();
      catchClause = { kind: DynSyntaxKind.CatchClause, ...(variableDeclaration ? { variableDeclaration } : {}), block, start: cStart, end: block.end };
    }
    const finallyBlock = this.eatWord("finally") ? this.parseBlock() : undefined;
    if (!catchClause && !finallyBlock) this.error("'catch' or 'finally' expected.", this.tok().start);
    return { kind: DynSyntaxKind.TryStatement, tryBlock, ...(catchClause ? { catchClause } : {}), ...(finallyBlock ? { finallyBlock } : {}), start, end: (finallyBlock ?? catchClause ?? tryBlock).end };
  }

  private parseReturnStatement(): DynStatement {
    const kw = this.lex.next();
    const expression = !this.tok().lineBreakBefore && !this.at(";") && !this.at("}") && !this.at("eof") ? this.parseExpression(true) : undefined;
    this.eatSemicolon();
    return { kind: DynSyntaxKind.ReturnStatement, ...(expression ? { expression } : {}), start: kw.start, end: (expression ?? kw).end };
  }

  private parseJumpStatement(isBreak: boolean): DynStatement {
    const kw = this.lex.next();
    const label = !this.tok().lineBreakBefore && isBindingIdent(this.tok()) ? this.expectIdent(false) : undefined;
    this.eatSemicolon();
    return { kind: isBreak ? DynSyntaxKind.BreakStatement : DynSyntaxKind.ContinueStatement, ...(label ? { label } : {}), start: kw.start, end: (label ?? kw).end };
  }

  private parseThrowStatement(): DynStatement {
    const kw = this.lex.next();
    const end = this.tok().lineBreakBefore ? (this.error("Line break not permitted here.", this.tok().start), kw.end) : this.parseExpression(true).end;
    this.eatSemicolon();
    return { kind: DynSyntaxKind.ThrowStatement, start: kw.start, end };
  }

  private parseWithStatement(): DynStatement {
    const start = this.lex.next().start;
    this.expect("("); this.parseExpression(true); this.expect(")");
    const stmt = this.parseStatement();
    return { kind: DynSyntaxKind.WithStatement, start, end: stmt.end };
  }

  private skipDeclaration(kind: typeof DynSyntaxKind.FunctionDeclaration | typeof DynSyntaxKind.ClassDeclaration, start = this.tok().start): DynStatement {
    let end = this.lex.next().end;
    while (!this.at("{") && !this.at(";") && !this.at("eof")) end = this.lex.next().end;
    if (this.at("{")) {
      let depth = 0;
      while (!this.at("eof")) {
        const cur = this.lex.next();
        end = cur.end;
        if (cur.kind === "{") depth += 1;
        else if (cur.kind === "}") { depth -= 1; if (depth <= 0) break; }
      }
    } else this.eat(";");
    return { kind, start, end };
  }

  private skipUntilStatementEnd(kind: typeof DynSyntaxKind.ImportDeclaration | typeof DynSyntaxKind.ExportDeclaration, start = this.tok().start): DynStatement {
    let end = this.tok().end;
    while (!this.at("eof")) {
      if (this.eat(";")) break;
      if (this.tok().lineBreakBefore && end > start) break;
      end = this.lex.next().end;
    }
    return { kind, start, end };
  }
}

export function parseDynamicSource(source: string): DynSourceFile {
  const parser = new DynParser(source);
  const statements = parser.parseProgram();
  const lineStarts = computeLineStarts(source);
  return {
    kind: DynSyntaxKind.SourceFile, text: source, start: 0, end: source.length,
    statements, parseDiagnostics: parser.lex.diagnostics,
    getLineAndCharacterOfPosition: (pos: number) => lineAndCharOf(lineStarts, pos),
  };
}
