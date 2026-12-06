/** Expression precedence, arrow function, unary/postfix, and member/call parser. */
import {
  DynNodeFlags, DynSyntaxKind, type DynExpression, type DynIdentifier,
  type DynParameterDeclaration, type DynToken, type DynTypeNode,
} from "./dynamic-ast.ts";
import type { TokKind } from "./dynamic-lex.ts";
import {
  isBindingIdent, parseParameterList, parseTypeArguments, parseTypeNode, type DynParserCore,
} from "./dynamic-parse-types.ts";
import {
  parseCallArguments, parseNewExpression, parsePrimaryExpression, parseTemplateLiteral,
} from "./dynamic-parse-primary.ts";

const ASSIGN_OPS: Readonly<Partial<Record<TokKind, DynSyntaxKind>>> = {
  "=": DynSyntaxKind.EqualsToken, "+=": DynSyntaxKind.PlusEqualsToken, "-=": DynSyntaxKind.MinusEqualsToken,
  "*=": DynSyntaxKind.AsteriskEqualsToken, "/=": DynSyntaxKind.SlashEqualsToken, "%=": DynSyntaxKind.PercentEqualsToken,
  "**=": DynSyntaxKind.AsteriskAsteriskEqualsToken, "<<=": DynSyntaxKind.LessThanLessThanEqualsToken,
  ">>=": DynSyntaxKind.GreaterThanGreaterThanEqualsToken, ">>>=": DynSyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  "&=": DynSyntaxKind.AmpersandEqualsToken, "|=": DynSyntaxKind.BarEqualsToken, "^=": DynSyntaxKind.CaretEqualsToken,
  "&&=": DynSyntaxKind.AmpersandAmpersandEqualsToken, "||=": DynSyntaxKind.BarBarEqualsToken, "??=": DynSyntaxKind.QuestionQuestionEqualsToken,
};

const BINARY_INFO: Readonly<Partial<Record<TokKind, { prec: number; kind: DynSyntaxKind; right?: boolean }>>> = {
  "??": { prec: 1, kind: DynSyntaxKind.QuestionQuestionToken }, "||": { prec: 2, kind: DynSyntaxKind.BarBarToken },
  "&&": { prec: 3, kind: DynSyntaxKind.AmpersandAmpersandToken }, "|": { prec: 4, kind: DynSyntaxKind.BarToken },
  "^": { prec: 5, kind: DynSyntaxKind.CaretToken }, "&": { prec: 6, kind: DynSyntaxKind.AmpersandToken },
  "==": { prec: 7, kind: DynSyntaxKind.EqualsEqualsToken }, "!=": { prec: 7, kind: DynSyntaxKind.ExclamationEqualsToken },
  "===": { prec: 7, kind: DynSyntaxKind.EqualsEqualsEqualsToken }, "!==": { prec: 7, kind: DynSyntaxKind.ExclamationEqualsEqualsToken },
  "<": { prec: 8, kind: DynSyntaxKind.LessThanToken }, "<=": { prec: 8, kind: DynSyntaxKind.LessThanEqualsToken },
  ">": { prec: 8, kind: DynSyntaxKind.GreaterThanToken }, ">=": { prec: 8, kind: DynSyntaxKind.GreaterThanEqualsToken },
  "<<": { prec: 9, kind: DynSyntaxKind.LessThanLessThanToken }, ">>": { prec: 9, kind: DynSyntaxKind.GreaterThanGreaterThanToken },
  ">>>": { prec: 9, kind: DynSyntaxKind.GreaterThanGreaterThanGreaterThanToken },
  "+": { prec: 10, kind: DynSyntaxKind.PlusToken }, "-": { prec: 10, kind: DynSyntaxKind.MinusToken },
  "*": { prec: 11, kind: DynSyntaxKind.AsteriskToken }, "/": { prec: 11, kind: DynSyntaxKind.SlashToken },
  "%": { prec: 11, kind: DynSyntaxKind.PercentToken }, "**": { prec: 12, kind: DynSyntaxKind.AsteriskAsteriskToken, right: true },
};

const PREFIX_OPS: Readonly<Partial<Record<TokKind, DynSyntaxKind>>> = {
  "!": DynSyntaxKind.ExclamationToken, "+": DynSyntaxKind.PlusToken, "-": DynSyntaxKind.MinusToken,
  "~": DynSyntaxKind.TildeToken, "++": DynSyntaxKind.PlusPlusToken, "--": DynSyntaxKind.MinusMinusToken,
};

export function parseExpression(p: DynParserCore, allowIn = true): DynExpression {
  let expr = parseAssignmentExpression(p, allowIn);
  while (p.at(",")) {
    const comma = p.lex.next();
    const right = parseAssignmentExpression(p, allowIn);
    expr = {
      kind: DynSyntaxKind.BinaryExpression, left: expr,
      operatorToken: { kind: DynSyntaxKind.CommaToken, start: comma.start, end: comma.end },
      right, start: expr.start, end: right.end,
    };
  }
  return expr;
}

export function parseAssignmentExpression(p: DynParserCore, allowIn = true): DynExpression {
  return p.withDepth(() => {
    const arrow = tryArrowFunction(p, allowIn);
    if (arrow) return arrow;
    const left = parseConditionalExpression(p, allowIn);
    const assignKind = ASSIGN_OPS[p.tok().kind];
    if (assignKind) {
      const op = p.lex.next();
      const right = parseAssignmentExpression(p, allowIn);
      return {
        kind: DynSyntaxKind.BinaryExpression, left,
        operatorToken: { kind: assignKind, start: op.start, end: op.end },
        right, start: left.start, end: right.end,
      };
    }
    return left;
  });
}

function tryArrowFunction(p: DynParserCore, allowIn: boolean): DynExpression | null {
  const start = p.tok().start;
  const header = p.tryParse(() => {
    let asyncMod: DynToken | undefined;
    if (p.atWord("async")) {
      const a = p.lex.next();
      if (p.tok().lineBreakBefore) return null;
      asyncMod = { kind: DynSyntaxKind.AsyncKeyword, start: a.start, end: a.end };
    }
    let parameters: DynParameterDeclaration[];
    let type: DynTypeNode | undefined;
    if (p.at("(")) {
      p.lex.next();
      parameters = parseParameterList(p);
      if (!p.eat(")")) return null;
      if (p.eat(":")) type = parseTypeNode(p);
    } else if (isBindingIdent(p.tok())) {
      const id = p.lex.next();
      const name: DynIdentifier = { kind: DynSyntaxKind.Identifier, text: id.text, start: id.start, end: id.end };
      parameters = [{ kind: DynSyntaxKind.Parameter, name, start: id.start, end: id.end }];
    } else {
      return null;
    }
    if (p.tok().lineBreakBefore || !p.eat("=>")) return null;
    return { asyncMod, parameters, type };
  });
  if (!header) return null;
  const body = p.at("{") ? p.parseBlock() : parseAssignmentExpression(p, allowIn);
  return {
    kind: DynSyntaxKind.ArrowFunction,
    ...(header.asyncMod ? { modifiers: [header.asyncMod] } : {}),
    parameters: header.parameters,
    ...(header.type ? { type: header.type } : {}),
    body, start, end: body.end,
  };
}

function parseConditionalExpression(p: DynParserCore, allowIn: boolean): DynExpression {
  const expr = parseBinaryExpression(p, 1, allowIn);
  if (!p.eat("?")) return expr;
  const whenTrue = parseAssignmentExpression(p, true);
  p.expect(":");
  const whenFalse = parseAssignmentExpression(p, allowIn);
  return { kind: DynSyntaxKind.ConditionalExpression, condition: expr, whenTrue, whenFalse, start: expr.start, end: whenFalse.end };
}

function parseBinaryExpression(p: DynParserCore, minPrec: number, allowIn: boolean): DynExpression {
  let left = parseUnaryExpression(p);
  while (true) {
    const t = p.tok();
    if (!t.lineBreakBefore && t.kind === "ident" && (t.text === "as" || t.text === "satisfies") && minPrec <= 8) {
      p.lex.next();
      const type = parseTypeNode(p);
      const kind = t.text === "as" ? DynSyntaxKind.AsExpression : DynSyntaxKind.SatisfiesExpression;
      left = { kind, expression: left, type, start: left.start, end: type.end };
      continue;
    }
    let prec = 0;
    let opKind: DynSyntaxKind | undefined;
    let rightAssoc = false;
    if (t.kind === "ident" && t.text === "in" && allowIn) { prec = 8; opKind = DynSyntaxKind.InKeyword; }
    else if (t.kind === "ident" && t.text === "instanceof") { prec = 8; opKind = DynSyntaxKind.InstanceOfKeyword; }
    else {
      const info = BINARY_INFO[t.kind];
      if (info) { prec = info.prec; opKind = info.kind; rightAssoc = info.right === true; }
    }
    if (!opKind || prec < minPrec) break;
    const opTok = p.lex.next();
    const right = parseBinaryExpression(p, rightAssoc ? prec : prec + 1, allowIn);
    left = {
      kind: DynSyntaxKind.BinaryExpression, left,
      operatorToken: { kind: opKind, start: opTok.start, end: opTok.end },
      right, start: left.start, end: right.end,
    };
  }
  return left;
}

function parseUnaryExpression(p: DynParserCore): DynExpression {
  return p.withDepth(() => {
    const t = p.tok();
    if (t.kind === "ident") {
      if (t.text === "typeof") { p.lex.next(); const expression = parseUnaryExpression(p); return { kind: DynSyntaxKind.TypeOfExpression, expression, start: t.start, end: expression.end }; }
      if (t.text === "void") { p.lex.next(); const expression = parseUnaryExpression(p); return { kind: DynSyntaxKind.VoidExpression, expression, start: t.start, end: expression.end }; }
      if (t.text === "delete") { p.lex.next(); const expression = parseUnaryExpression(p); return { kind: DynSyntaxKind.DeleteExpression, expression, start: t.start, end: expression.end }; }
      if (t.text === "await") { p.lex.next(); const expression = parseUnaryExpression(p); return { kind: DynSyntaxKind.AwaitExpression, expression, start: t.start, end: expression.end }; }
    }
    const prefix = PREFIX_OPS[t.kind];
    if (prefix) {
      p.lex.next();
      const operand = parseUnaryExpression(p);
      return { kind: DynSyntaxKind.PrefixUnaryExpression, operator: prefix, operand, start: t.start, end: operand.end };
    }
    if (t.kind === "<") {
      p.lex.next();
      const type = parseTypeNode(p);
      if (!p.lex.consumeTypeGreaterThan()) p.error("'>' expected.", p.tok().start);
      const expression = parseUnaryExpression(p);
      return { kind: DynSyntaxKind.TypeAssertionExpression, type, expression, start: t.start, end: expression.end };
    }
    return parsePostfixExpression(p);
  });
}

function parsePostfixExpression(p: DynParserCore): DynExpression {
  const expr = parseLeftHandSideExpression(p);
  const t = p.tok();
  if (!t.lineBreakBefore && (t.kind === "++" || t.kind === "--")) {
    p.lex.next();
    const operator = t.kind === "++" ? DynSyntaxKind.PlusPlusToken : DynSyntaxKind.MinusMinusToken;
    return { kind: DynSyntaxKind.PostfixUnaryExpression, operator, operand: expr, start: expr.start, end: t.end };
  }
  return expr;
}

function parseLeftHandSideExpression(p: DynParserCore): DynExpression {
  let expr = p.atWord("new") ? parseNewExpression(p) : parsePrimaryExpression(p);
  while (true) {
    const t = p.tok();
    const chainFlag = expr.flags && (expr.flags & DynNodeFlags.OptionalChain) ? DynNodeFlags.OptionalChain : DynNodeFlags.None;
    if (t.kind === ".") {
      p.lex.next();
      const name = p.expectIdent(true);
      expr = { kind: DynSyntaxKind.PropertyAccessExpression, expression: expr, name, start: expr.start, end: name.end, flags: chainFlag };
      continue;
    }
    if (t.kind === "?.") {
      p.lex.next();
      const questionDotToken: DynToken = { kind: DynSyntaxKind.QuestionDotToken, start: t.start, end: t.end };
      if (p.at("[")) {
        p.lex.next();
        const argumentExpression = parseExpression(p, true);
        const close = p.expect("]");
        expr = { kind: DynSyntaxKind.ElementAccessExpression, expression: expr, questionDotToken, argumentExpression, start: expr.start, end: close.end, flags: DynNodeFlags.OptionalChain };
      } else if (p.at("(")) {
        const { args, end } = parseCallArguments(p);
        expr = { kind: DynSyntaxKind.CallExpression, expression: expr, questionDotToken, arguments: args, start: expr.start, end, flags: DynNodeFlags.OptionalChain };
      } else if (p.at("<")) {
        const typeArgs = parseTypeArguments(p) ?? [];
        const { args, end } = parseCallArguments(p);
        expr = { kind: DynSyntaxKind.CallExpression, expression: expr, questionDotToken, typeArguments: typeArgs, arguments: args, start: expr.start, end, flags: DynNodeFlags.OptionalChain };
      } else {
        const name = p.expectIdent(true);
        expr = { kind: DynSyntaxKind.PropertyAccessExpression, expression: expr, questionDotToken, name, start: expr.start, end: name.end, flags: DynNodeFlags.OptionalChain };
      }
      continue;
    }
    if (t.kind === "[") {
      p.lex.next();
      const argumentExpression = parseExpression(p, true);
      const close = p.expect("]");
      expr = { kind: DynSyntaxKind.ElementAccessExpression, expression: expr, argumentExpression, start: expr.start, end: close.end, flags: chainFlag };
      continue;
    }
    if (t.kind === "(") {
      const { args, end } = parseCallArguments(p);
      expr = { kind: DynSyntaxKind.CallExpression, expression: expr, arguments: args, start: expr.start, end, flags: chainFlag };
      continue;
    }
    if (t.kind === "<") {
      const typeArgs = p.tryParse(() => {
        const parsed = parseTypeArguments(p);
        if (!parsed || parsed.length === 0) return null;
        return (p.at("(") || p.at("template_no_sub") || p.at("template_head")) ? parsed : null;
      });
      if (typeArgs) {
        if (p.at("(")) {
          const { args, end } = parseCallArguments(p);
          expr = { kind: DynSyntaxKind.CallExpression, expression: expr, typeArguments: typeArgs, arguments: args, start: expr.start, end, flags: chainFlag };
        } else {
          const template = parseTemplateLiteral(p);
          expr = { kind: DynSyntaxKind.TaggedTemplateExpression, tag: expr, typeArguments: typeArgs, template, start: expr.start, end: template.end };
        }
        continue;
      }
    }
    if (t.kind === "template_no_sub" || t.kind === "template_head") {
      const template = parseTemplateLiteral(p);
      expr = { kind: DynSyntaxKind.TaggedTemplateExpression, tag: expr, template, start: expr.start, end: template.end };
      continue;
    }
    if (!t.lineBreakBefore && t.kind === "!") {
      p.lex.next();
      expr = { kind: DynSyntaxKind.NonNullExpression, expression: expr, start: expr.start, end: t.end };
      continue;
    }
    break;
  }
  return expr;
}
