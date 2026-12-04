/** Destructuring binding patterns, parameter lists, and property names for the dynamic workflow parser. */
import {
  DynSyntaxKind, type DynArrayBindingPattern, type DynBindingElement, type DynBindingName,
  type DynExpression, type DynIdentifier, type DynObjectBindingPattern, type DynOmittedExpression,
  type DynParameterDeclaration, type DynPropertyName, type DynToken, type DynTypeNode,
} from "./dynamic-ast.ts";
import { HARD_RESERVED, type DynLexer, type TokKind, type Token } from "./dynamic-lex.ts";

export interface DynParserCore {
  readonly lex: DynLexer;
  tok(): Token;
  at(kind: TokKind): boolean;
  atWord(word: string): boolean;
  eat(kind: TokKind): boolean;
  eatWord(word: string): boolean;
  expect(kind: TokKind, message?: string): Token;
  expectIdent(allowReserved?: boolean): DynIdentifier;
  eatSemicolon(): void;
  error(message: string, start?: number, code?: number): void;
  withDepth<T>(fn: () => T): T;
  tryParse<T>(fn: () => T | null): T | null;
  parseExpression(allowIn?: boolean): DynExpression;
  parseAssignmentExpression(allowIn?: boolean): DynExpression;
  parseBlock(): import("./dynamic-ast.ts").DynBlock;
  parseStatement(): import("./dynamic-ast.ts").DynStatement;
  parseTypeNode(): DynTypeNode;
  parseBindingName(): DynBindingName;
  parseParameterList(): DynParameterDeclaration[];
  parsePropertyName(): DynPropertyName;
}

export function isBindingIdent(t: Token): boolean {
  return t.kind === "ident" && !HARD_RESERVED.has(t.text);
}

export function parsePropertyName(p: DynParserCore): DynPropertyName {
  const t = p.tok();
  if (t.kind === "string") {
    p.lex.next();
    return { kind: DynSyntaxKind.StringLiteral, text: t.text, start: t.start, end: t.end };
  }
  if (t.kind === "number") {
    p.lex.next();
    return { kind: DynSyntaxKind.NumericLiteral, text: t.text, start: t.start, end: t.end };
  }
  if (t.kind === "[") {
    p.lex.next();
    const expression = p.parseAssignmentExpression();
    const close = p.expect("]");
    return { kind: DynSyntaxKind.ComputedPropertyName, expression, start: t.start, end: close.end };
  }
  return p.expectIdent(true);
}

export function parseBindingName(p: DynParserCore): DynBindingName {
  return p.withDepth(() => {
    const t = p.tok();
    if (t.kind === "[") return parseArrayBinding(p);
    if (t.kind === "{") return parseObjectBinding(p);
    return p.expectIdent(false);
  });
}

function parseArrayBinding(p: DynParserCore): DynArrayBindingPattern {
  const open = p.expect("[");
  const elements: (DynBindingElement | DynOmittedExpression)[] = [];
  while (!p.at("]") && !p.at("eof")) {
    if (p.at(",")) {
      const comma = p.lex.next();
      elements.push({ kind: DynSyntaxKind.OmittedExpression, start: comma.start, end: comma.end });
      continue;
    }
    const start = p.tok().start;
    let dotDotDotToken: DynToken | undefined;
    if (p.at("...")) {
      const d = p.lex.next();
      dotDotDotToken = { kind: DynSyntaxKind.DotDotDotToken, start: d.start, end: d.end };
    }
    const name = parseBindingName(p);
    let initializer: DynExpression | undefined;
    if (p.eat("=")) initializer = p.parseAssignmentExpression();
    elements.push({
      kind: DynSyntaxKind.BindingElement, start, end: (initializer ?? name).end,
      ...(dotDotDotToken ? { dotDotDotToken } : {}), name, ...(initializer ? { initializer } : {}),
    });
    if (!p.eat(",")) break;
  }
  const close = p.expect("]");
  return { kind: DynSyntaxKind.ArrayBindingPattern, elements, start: open.start, end: close.end };
}

function parseObjectBinding(p: DynParserCore): DynObjectBindingPattern {
  const open = p.expect("{");
  const elements: DynBindingElement[] = [];
  while (!p.at("}") && !p.at("eof")) {
    const start = p.tok().start;
    if (p.at("...")) {
      const d = p.lex.next();
      const dotDotDotToken: DynToken = { kind: DynSyntaxKind.DotDotDotToken, start: d.start, end: d.end };
      const name = parseBindingName(p);
      let initializer: DynExpression | undefined;
      if (p.eat("=")) initializer = p.parseAssignmentExpression();
      elements.push({
        kind: DynSyntaxKind.BindingElement, start, end: (initializer ?? name).end,
        dotDotDotToken, name, ...(initializer ? { initializer } : {}),
      });
      if (!p.eat(",")) break;
      continue;
    }
    let propertyName: DynPropertyName | undefined;
    let name: DynBindingName;
    if (p.at("string") || p.at("number") || p.at("[")) {
      propertyName = parsePropertyName(p);
      p.expect(":");
      name = parseBindingName(p);
    } else {
      const ident = p.expectIdent(true);
      if (p.eat(":")) {
        propertyName = ident;
        name = parseBindingName(p);
      } else {
        if (HARD_RESERVED.has(ident.text)) p.error(`Unexpected reserved word '${ident.text}'.`, ident.start);
        name = ident;
      }
    }
    let initializer: DynExpression | undefined;
    if (p.eat("=")) initializer = p.parseAssignmentExpression();
    elements.push({
      kind: DynSyntaxKind.BindingElement, start, end: (initializer ?? name).end,
      ...(propertyName ? { propertyName } : {}), name, ...(initializer ? { initializer } : {}),
    });
    if (!p.eat(",")) break;
  }
  const close = p.expect("}");
  return { kind: DynSyntaxKind.ObjectBindingPattern, elements, start: open.start, end: close.end };
}

export function parseParameterList(p: DynParserCore): DynParameterDeclaration[] {
  const params: DynParameterDeclaration[] = [];
  while (!p.at(")") && !p.at("eof")) {
    const start = p.tok().start;
    let dotDotDotToken: DynToken | undefined;
    if (p.at("...")) {
      const d = p.lex.next();
      dotDotDotToken = { kind: DynSyntaxKind.DotDotDotToken, start: d.start, end: d.end };
    }
    const name = parseBindingName(p);
    let questionToken: DynToken | undefined;
    if (p.at("?")) {
      const q = p.lex.next();
      questionToken = { kind: DynSyntaxKind.QuestionToken, start: q.start, end: q.end };
    }
    let type: DynTypeNode | undefined;
    if (p.eat(":")) type = p.parseTypeNode();
    let initializer: DynExpression | undefined;
    if (p.eat("=")) initializer = p.parseAssignmentExpression();
    params.push({
      kind: DynSyntaxKind.Parameter, start, end: (initializer ?? type ?? questionToken ?? name).end,
      ...(dotDotDotToken ? { dotDotDotToken } : {}),
      name,
      ...(questionToken ? { questionToken } : {}),
      ...(type ? { type } : {}),
      ...(initializer ? { initializer } : {}),
    });
    if (!p.eat(",")) break;
  }
  return params;
}
