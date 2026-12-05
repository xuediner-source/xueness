/** TypeScript type annotation, interface, and type alias parser. */
import {
  DynSyntaxKind, type DynEntityName, type DynExpression, type DynExpressionWithTypeArguments,
  type DynHeritageClause, type DynInterfaceDeclaration, type DynToken, type DynTypeAliasDeclaration,
  type DynTypeElement, type DynTypeNode, type DynTypeParameter,
} from "./dynamic-ast.ts";
import {
  parseParameterList, parsePropertyName, type DynParserCore,
} from "./dynamic-parse-bindings.ts";

export { isBindingIdent, parseBindingName, parseParameterList, parsePropertyName, type DynParserCore } from "./dynamic-parse-bindings.ts";

const KEYWORD_TYPES: Readonly<Record<string, DynSyntaxKind>> = {
  string: DynSyntaxKind.StringKeyword, number: DynSyntaxKind.NumberKeyword, boolean: DynSyntaxKind.BooleanKeyword,
  undefined: DynSyntaxKind.UndefinedKeyword, void: DynSyntaxKind.VoidKeyword, any: DynSyntaxKind.AnyKeyword,
  unknown: DynSyntaxKind.UnknownKeyword, never: DynSyntaxKind.NeverKeyword, object: DynSyntaxKind.ObjectKeyword,
  symbol: DynSyntaxKind.SymbolKeyword, bigint: DynSyntaxKind.BigIntKeyword,
};

export function parseTypeParameters(p: DynParserCore): DynTypeParameter[] {
  const params: DynTypeParameter[] = [];
  p.expect("<");
  while (!p.at(">") && !p.at(">>") && !p.at(">>>") && !p.at("eof")) {
    const name = p.expectIdent(false);
    let end = name.end;
    if (p.eatWord("extends")) end = parseTypeNode(p).end;
    if (p.eat("=")) end = parseTypeNode(p).end;
    params.push({ kind: DynSyntaxKind.TypeParameter, name, start: name.start, end });
    if (!p.eat(",")) break;
  }
  if (!p.lex.consumeTypeGreaterThan()) p.error("'>' expected.", p.tok().start);
  return params;
}

export function parseTypeArguments(p: DynParserCore): DynTypeNode[] | null {
  if (!p.eat("<")) return null;
  const args: DynTypeNode[] = [];
  while (!p.at("eof")) {
    if (p.lex.consumeTypeGreaterThan()) return args;
    args.push(parseTypeNode(p));
    if (p.eat(",")) continue;
    if (p.lex.consumeTypeGreaterThan()) return args;
    p.error("'>' expected.", p.tok().start);
    return null;
  }
  p.error("'>' expected.", p.tok().start);
  return null;
}

export function parseTypeNode(p: DynParserCore): DynTypeNode {
  return p.withDepth(() => {
    const start = p.tok().start;
    if (p.atWord("new")) {
      const ctor = p.tryParse(() => {
        p.lex.next();
        if (p.at("<")) parseTypeParameters(p);
        if (!p.eat("(")) return null;
        const parameters = parseParameterList(p);
        if (!p.eat(")") || !p.eat("=>")) return null;
        return parameters;
      });
      if (ctor) {
        const ret = parseTypeNode(p);
        return { kind: DynSyntaxKind.ConstructorType, parameters: ctor, type: ret, start, end: ret.end };
      }
    }
    const check = parseUnionType(p);
    if (p.eatWord("extends")) {
      const extendsType = parseTypeNode(p);
      p.expect("?");
      const trueType = parseTypeNode(p);
      p.expect(":");
      const falseType = parseTypeNode(p);
      return { kind: DynSyntaxKind.ConditionalType, checkType: check, extendsType, trueType, falseType, start, end: falseType.end };
    }
    return check;
  });
}

function parseUnionType(p: DynParserCore): DynTypeNode {
  const start = p.tok().start;
  const leading = p.eat("|");
  const first = parseIntersectionType(p);
  if (!leading && !p.at("|")) return first;
  const types: DynTypeNode[] = [first];
  while (p.eat("|")) types.push(parseIntersectionType(p));
  return types.length === 1 ? first : { kind: DynSyntaxKind.UnionType, types, start, end: types[types.length - 1]!.end };
}

function parseIntersectionType(p: DynParserCore): DynTypeNode {
  const start = p.tok().start;
  const leading = p.eat("&");
  const first = parseTypeOperator(p);
  if (!leading && !p.at("&")) return first;
  const types: DynTypeNode[] = [first];
  while (p.eat("&")) types.push(parseTypeOperator(p));
  return types.length === 1 ? first : { kind: DynSyntaxKind.IntersectionType, types, start, end: types[types.length - 1]!.end };
}

function parseTypeOperator(p: DynParserCore): DynTypeNode {
  const t = p.tok();
  if (t.kind === "ident" && (t.text === "readonly" || t.text === "keyof")) {
    p.lex.next();
    const inner = parseTypeOperator(p);
    const operator = t.text === "readonly" ? DynSyntaxKind.ReadonlyKeyword : DynSyntaxKind.KeyOfKeyword;
    return { kind: DynSyntaxKind.TypeOperator, operator, type: inner, start: t.start, end: inner.end };
  }
  return parsePostfixType(p);
}

function parsePostfixType(p: DynParserCore): DynTypeNode {
  let type = parsePrimaryType(p);
  while (p.at("[") && !p.tok().lineBreakBefore) {
    p.lex.next();
    if (p.at("]")) {
      const close = p.lex.next();
      type = { kind: DynSyntaxKind.ArrayType, elementType: type, start: type.start, end: close.end };
    } else {
      const indexType = parseTypeNode(p);
      const close = p.expect("]");
      type = { kind: DynSyntaxKind.IndexedAccessType, objectType: type, indexType, start: type.start, end: close.end };
    }
  }
  return type;
}

function parseEntityName(p: DynParserCore): DynEntityName {
  let left: DynEntityName = p.expectIdent(true);
  while (p.eat(".")) {
    const right = p.expectIdent(true);
    left = { kind: DynSyntaxKind.QualifiedName, left, right, start: left.start, end: right.end };
  }
  return left;
}

function parsePrimaryType(p: DynParserCore): DynTypeNode {
  const t = p.tok();
  if (t.kind === "(") {
    const fnParams = p.tryParse(() => {
      p.lex.next();
      const params = parseParameterList(p);
      if (!p.eat(")") || !p.eat("=>")) return null;
      return params;
    });
    if (fnParams) {
      const ret = parseTypeNode(p);
      return { kind: DynSyntaxKind.FunctionType, parameters: fnParams, type: ret, start: t.start, end: ret.end };
    }
    p.lex.next();
    const inner = parseTypeNode(p);
    const close = p.expect(")");
    return { kind: DynSyntaxKind.ParenthesizedType, type: inner, start: t.start, end: close.end };
  }
  if (t.kind === "{") {
    p.lex.next();
    const members = parseTypeElements(p);
    const close = p.expect("}");
    return { kind: DynSyntaxKind.TypeLiteral, members, start: t.start, end: close.end };
  }
  if (t.kind === "[") {
    p.lex.next();
    const elements: DynTypeNode[] = [];
    while (!p.at("]") && !p.at("eof")) {
      p.eat("...");
      elements.push(parseTypeNode(p));
      p.eat("?");
      if (!p.eat(",")) break;
    }
    const close = p.expect("]");
    return { kind: DynSyntaxKind.TupleType, elements, start: t.start, end: close.end };
  }
  if (t.kind === "string" || t.kind === "template_no_sub") {
    p.lex.next();
    const kind = t.kind === "string" ? DynSyntaxKind.StringLiteral : DynSyntaxKind.NoSubstitutionTemplateLiteral;
    return { kind: DynSyntaxKind.LiteralType, literal: { kind, text: t.text, start: t.start, end: t.end }, start: t.start, end: t.end };
  }
  if (t.kind === "number") {
    p.lex.next();
    return { kind: DynSyntaxKind.LiteralType, literal: { kind: DynSyntaxKind.NumericLiteral, text: t.text, start: t.start, end: t.end }, start: t.start, end: t.end };
  }
  if (t.kind === "-" || t.kind === "+") {
    p.lex.next();
    const num = p.expect("number", "Numeric literal expected.");
    const operator = t.kind === "-" ? DynSyntaxKind.MinusToken : DynSyntaxKind.PlusToken;
    const operand: DynExpression = { kind: DynSyntaxKind.NumericLiteral, text: num.text, start: num.start, end: num.end };
    return { kind: DynSyntaxKind.LiteralType, literal: { kind: DynSyntaxKind.PrefixUnaryExpression, operator, operand, start: t.start, end: num.end }, start: t.start, end: num.end };
  }
  if (t.kind === "ident") {
    if (t.text === "typeof") {
      p.lex.next();
      const exprName = parseEntityName(p);
      return { kind: DynSyntaxKind.TypeQuery, exprName, start: t.start, end: exprName.end };
    }
    if (t.text === "true" || t.text === "false" || t.text === "null") {
      p.lex.next();
      const litKind = t.text === "true" ? DynSyntaxKind.TrueKeyword : t.text === "false" ? DynSyntaxKind.FalseKeyword : DynSyntaxKind.NullKeyword;
      return { kind: DynSyntaxKind.LiteralType, literal: { kind: litKind, start: t.start, end: t.end }, start: t.start, end: t.end };
    }
    const kw = KEYWORD_TYPES[t.text];
    if (kw) { p.lex.next(); return { kind: kw, start: t.start, end: t.end } as DynTypeNode; }
    const typeName = parseEntityName(p);
    let typeArguments: DynTypeNode[] | undefined;
    let end = typeName.end;
    if (p.at("<")) {
      const parsed = parseTypeArguments(p);
      if (parsed) { typeArguments = parsed; end = p.lex.pos; }
    }
    return { kind: DynSyntaxKind.TypeReference, typeName, ...(typeArguments ? { typeArguments } : {}), start: t.start, end };
  }
  p.error(`Type expected, got '${t.text || t.kind}'.`, t.start);
  if (!p.at("eof")) p.lex.next();
  return { kind: DynSyntaxKind.UnknownKeyword, start: t.start, end: t.end };
}

function parseTypeElements(p: DynParserCore): DynTypeElement[] {
  const members: DynTypeElement[] = [];
  while (!p.at("}") && !p.at("eof")) {
    const start = p.tok().start;
    if (p.eat(";") || p.eat(",")) continue;
    if (p.atWord("readonly")) {
      const saved = p.lex.save();
      p.lex.next();
      if (p.at(":") || p.at("?") || p.at(";") || p.at(",") || p.at("}")) p.lex.restore(saved);
    }
    if (p.at("(") || p.at("<") || p.at("[")) {
      skipUnsupportedTypeElement(p);
      members.push({ kind: DynSyntaxKind.UnsupportedTypeElement, start, end: p.tok().start });
      continue;
    }
    const name = parsePropertyName(p);
    let questionToken: DynToken | undefined;
    if (p.at("?")) {
      const q = p.lex.next();
      questionToken = { kind: DynSyntaxKind.QuestionToken, start: q.start, end: q.end };
    }
    if (p.at("(") || p.at("<")) {
      skipUnsupportedTypeElement(p);
      members.push({ kind: DynSyntaxKind.UnsupportedTypeElement, start, end: p.tok().start });
      continue;
    }
    const type = p.eat(":") ? parseTypeNode(p) : undefined;
    members.push({ kind: DynSyntaxKind.PropertySignature, name, ...(questionToken ? { questionToken } : {}), ...(type ? { type } : {}), start, end: (type ?? questionToken ?? name).end });
    if (!p.eat(";") && !p.eat(",") && !p.at("}") && !p.tok().lineBreakBefore) {
      p.error("';' or ',' expected.", p.tok().start);
      break;
    }
  }
  return members;
}

function skipUnsupportedTypeElement(p: DynParserCore): void {
  let depth = 0;
  while (!p.at("eof")) {
    const k = p.tok().kind;
    if (depth === 0 && (k === ";" || k === "," || k === "}")) { if (k !== "}") p.lex.next(); return; }
    if (k === "(" || k === "[" || k === "{") depth += 1;
    else if (k === ")" || k === "]" || k === "}") depth = Math.max(0, depth - 1);
    p.lex.next();
  }
}

export function parseInterfaceDeclaration(p: DynParserCore, start: number, modifiers?: readonly DynToken[]): DynInterfaceDeclaration {
  const name = p.expectIdent(false);
  const typeParameters = p.at("<") ? parseTypeParameters(p) : undefined;
  const heritageClauses: DynHeritageClause[] = [];
  while (p.atWord("extends") || p.atWord("implements")) {
    const kw = p.lex.next();
    const token = kw.text === "extends" ? DynSyntaxKind.ExtendsKeyword : DynSyntaxKind.ImplementsKeyword;
    const types: DynExpressionWithTypeArguments[] = [];
    do {
      const hStart = p.tok().start;
      let expr: DynExpression = p.expectIdent(true);
      while (p.eat(".")) {
        const right = p.expectIdent(true);
        expr = { kind: DynSyntaxKind.PropertyAccessExpression, expression: expr, name: right, start: expr.start, end: right.end };
      }
      const typeArguments = p.at("<") ? (parseTypeArguments(p) ?? undefined) : undefined;
      types.push({ kind: DynSyntaxKind.ExpressionWithTypeArguments, expression: expr, ...(typeArguments ? { typeArguments } : {}), start: hStart, end: p.lex.pos });
    } while (p.eat(","));
    heritageClauses.push({ kind: DynSyntaxKind.HeritageClause, token, types, start: kw.start, end: types[types.length - 1]!.end });
  }
  p.expect("{");
  const members = parseTypeElements(p);
  const close = p.expect("}");
  return {
    kind: DynSyntaxKind.InterfaceDeclaration, start, end: close.end,
    ...(modifiers?.length ? { modifiers } : {}), name,
    ...(typeParameters ? { typeParameters } : {}),
    ...(heritageClauses.length ? { heritageClauses } : {}),
    members,
  };
}

export function parseTypeAliasDeclaration(p: DynParserCore, start: number, modifiers?: readonly DynToken[]): DynTypeAliasDeclaration {
  const name = p.expectIdent(false);
  const typeParameters = p.at("<") ? parseTypeParameters(p) : undefined;
  p.expect("=");
  const type = parseTypeNode(p);
  p.eatSemicolon();
  return {
    kind: DynSyntaxKind.TypeAliasDeclaration, start, end: type.end,
    ...(modifiers?.length ? { modifiers } : {}), name,
    ...(typeParameters ? { typeParameters } : {}), type,
  };
}
