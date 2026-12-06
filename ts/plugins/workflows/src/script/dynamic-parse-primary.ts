/** Primary expression, literal, template, object, array, and `new` expression parser. */
import {
  DynSyntaxKind, type DynExpression, type DynObjectLiteralElement, type DynTemplateSpan,
} from "./dynamic-ast.ts";
import { HARD_RESERVED } from "./dynamic-lex.ts";
import {
  parseParameterList, parsePropertyName, parseTypeArguments, parseTypeNode, type DynParserCore,
} from "./dynamic-parse-types.ts";

export function parseCallArguments(p: DynParserCore): { args: DynExpression[]; end: number } {
  p.expect("(");
  const args: DynExpression[] = [];
  while (!p.at(")") && !p.at("eof")) {
    if (p.at("...")) {
      const d = p.lex.next();
      const expression = p.parseAssignmentExpression(true);
      args.push({ kind: DynSyntaxKind.SpreadElement, expression, start: d.start, end: expression.end });
    } else {
      args.push(p.parseAssignmentExpression(true));
    }
    if (!p.eat(",")) break;
  }
  const close = p.expect(")");
  return { args, end: close.end };
}

export function parseNewExpression(p: DynParserCore): DynExpression {
  const start = p.lex.next().start;
  let callee = parsePrimaryExpression(p);
  while (p.at(".") || p.at("[")) {
    if (p.eat(".")) {
      const name = p.expectIdent(true);
      callee = { kind: DynSyntaxKind.PropertyAccessExpression, expression: callee, name, start: callee.start, end: name.end };
    } else {
      p.lex.next();
      const argumentExpression = p.parseExpression(true);
      const close = p.expect("]");
      callee = { kind: DynSyntaxKind.ElementAccessExpression, expression: callee, argumentExpression, start: callee.start, end: close.end };
    }
  }
  const typeArguments = p.at("<") ? (p.tryParse(() => { const a = parseTypeArguments(p); return a && p.at("(") ? a : null; }) ?? undefined) : undefined;
  let args: DynExpression[] | undefined;
  let end = callee.end;
  if (p.at("(")) {
    const parsed = parseCallArguments(p);
    args = parsed.args;
    end = parsed.end;
  }
  return { kind: DynSyntaxKind.NewExpression, expression: callee, ...(typeArguments ? { typeArguments } : {}), ...(args ? { arguments: args } : {}), start, end };
}

export function parseTemplateLiteral(p: DynParserCore): DynExpression {
  const t = p.tok();
  if (t.kind === "template_no_sub") {
    p.lex.next();
    return { kind: DynSyntaxKind.NoSubstitutionTemplateLiteral, text: t.text, start: t.start, end: t.end };
  }
  const headTok = p.lex.next();
  const head = { kind: DynSyntaxKind.TemplateHead, text: headTok.text, start: headTok.start, end: headTok.end };
  const templateSpans: DynTemplateSpan[] = [];
  while (true) {
    const expression = p.parseExpression(true);
    if (!p.at("}")) { p.error("'}' expected in template expression.", p.tok().start); break; }
    const tail = p.lex.scanTemplateTail();
    p.lex.next();
    const litKind = tail.kind === "template_middle" ? DynSyntaxKind.TemplateMiddle : DynSyntaxKind.TemplateTail;
    templateSpans.push({
      kind: DynSyntaxKind.TemplateSpan, expression,
      literal: { kind: litKind, text: tail.text, start: tail.start, end: tail.end },
      start: expression.start, end: tail.end,
    });
    if (tail.kind !== "template_middle") break;
  }
  const end = templateSpans.length ? templateSpans[templateSpans.length - 1]!.end : head.end;
  return { kind: DynSyntaxKind.TemplateExpression, head, templateSpans, start: head.start, end };
}

export function parsePrimaryExpression(p: DynParserCore): DynExpression {
  const t = p.tok();
  if (t.kind === "number") { p.lex.next(); return { kind: DynSyntaxKind.NumericLiteral, text: t.text, start: t.start, end: t.end }; }
  if (t.kind === "string") { p.lex.next(); return { kind: DynSyntaxKind.StringLiteral, text: t.text, start: t.start, end: t.end }; }
  if (t.kind === "template_no_sub" || t.kind === "template_head") return parseTemplateLiteral(p);
  if (t.kind === "/" || t.kind === "/=") {
    const rx = p.lex.rescanRegex();
    p.lex.next();
    return { kind: DynSyntaxKind.RegularExpressionLiteral, text: rx.text, start: rx.start, end: rx.end };
  }
  if (t.kind === "(") {
    p.lex.next();
    const expression = p.parseExpression(true);
    const close = p.expect(")");
    return { kind: DynSyntaxKind.ParenthesizedExpression, expression, start: t.start, end: close.end };
  }
  if (t.kind === "[") return parseArrayLiteral(p);
  if (t.kind === "{") return parseObjectLiteral(p);
  if (t.kind === "ident") {
    if (t.text === "true") { p.lex.next(); return { kind: DynSyntaxKind.TrueKeyword, start: t.start, end: t.end }; }
    if (t.text === "false") { p.lex.next(); return { kind: DynSyntaxKind.FalseKeyword, start: t.start, end: t.end }; }
    if (t.text === "null") { p.lex.next(); return { kind: DynSyntaxKind.NullKeyword, start: t.start, end: t.end }; }
    if (t.text === "this") { p.lex.next(); return { kind: DynSyntaxKind.ThisKeyword, start: t.start, end: t.end }; }
    if (t.text === "super") { p.lex.next(); return { kind: DynSyntaxKind.SuperKeyword, start: t.start, end: t.end }; }
    if (t.text === "function") return skipBalancedUnsupported(p, DynSyntaxKind.FunctionExpression);
    if (t.text === "class") return skipBalancedUnsupported(p, DynSyntaxKind.ClassExpression);
    if (t.text === "async") {
      const saved = p.lex.save();
      p.lex.next();
      if (!p.tok().lineBreakBefore && p.atWord("function")) {
        const end = skipBalancedUnsupported(p, DynSyntaxKind.FunctionExpression).end;
        return { kind: DynSyntaxKind.FunctionExpression, start: t.start, end };
      }
      p.lex.restore(saved);
    }
    if (!HARD_RESERVED.has(t.text)) {
      p.lex.next();
      return { kind: DynSyntaxKind.Identifier, text: t.text, start: t.start, end: t.end };
    }
  }
  p.error(`Expression expected, got '${t.text || t.kind}'.`, t.start);
  if (!p.at("eof") && !p.at(")") && !p.at("]") && !p.at("}") && !p.at(";") && !p.at(",")) p.lex.next();
  return { kind: DynSyntaxKind.Identifier, text: "", start: t.start, end: t.end };
}

function skipBalancedUnsupported(p: DynParserCore, kind: typeof DynSyntaxKind.FunctionExpression | typeof DynSyntaxKind.ClassExpression): DynExpression {
  const start = p.tok().start;
  let end = p.lex.next().end;
  while (!p.at("{") && !p.at("eof") && !p.at(";")) end = p.lex.next().end;
  if (p.at("{")) {
    let depth = 0;
    while (!p.at("eof")) {
      const cur = p.lex.next();
      end = cur.end;
      if (cur.kind === "{") depth += 1;
      else if (cur.kind === "}") { depth -= 1; if (depth <= 0) break; }
    }
  }
  return { kind, start, end };
}

function parseArrayLiteral(p: DynParserCore): DynExpression {
  const open = p.expect("[");
  const elements: DynExpression[] = [];
  while (!p.at("]") && !p.at("eof")) {
    if (p.at(",")) {
      const comma = p.lex.next();
      elements.push({ kind: DynSyntaxKind.OmittedExpression, start: comma.start, end: comma.end });
      continue;
    }
    if (p.at("...")) {
      const d = p.lex.next();
      const expression = p.parseAssignmentExpression(true);
      elements.push({ kind: DynSyntaxKind.SpreadElement, expression, start: d.start, end: expression.end });
    } else {
      elements.push(p.parseAssignmentExpression(true));
    }
    if (!p.eat(",")) break;
  }
  const close = p.expect("]");
  return { kind: DynSyntaxKind.ArrayLiteralExpression, elements, start: open.start, end: close.end };
}

function parseObjectLiteral(p: DynParserCore): DynExpression {
  const open = p.expect("{");
  const properties: DynObjectLiteralElement[] = [];
  while (!p.at("}") && !p.at("eof")) {
    const start = p.tok().start;
    if (p.at("...")) {
      p.lex.next();
      const expression = p.parseAssignmentExpression(true);
      properties.push({ kind: DynSyntaxKind.SpreadAssignment, expression, start, end: expression.end });
    } else {
      if ((p.atWord("get") || p.atWord("set") || p.atWord("async")) && !p.at(":")) {
        const saved = p.lex.save();
        p.lex.next();
        if (!p.at(":") && !p.at(",") && !p.at("}") && !p.at("(")) {
          const name = parsePropertyName(p);
          if (p.at("(")) {
            p.lex.next(); parseParameterList(p); p.expect(")");
            if (p.eat(":")) parseTypeNode(p);
            const block = p.parseBlock();
            properties.push({ kind: DynSyntaxKind.MethodDeclaration, name, start, end: block.end });
            if (!p.eat(",")) break;
            continue;
          }
        }
        p.lex.restore(saved);
      }
      const name = parsePropertyName(p);
      if (p.eat(":")) {
        const initializer = p.parseAssignmentExpression(true);
        properties.push({ kind: DynSyntaxKind.PropertyAssignment, name, initializer, start, end: initializer.end });
      } else if (p.at("(")) {
        p.lex.next(); parseParameterList(p); p.expect(")");
        if (p.eat(":")) parseTypeNode(p);
        const block = p.parseBlock();
        properties.push({ kind: DynSyntaxKind.MethodDeclaration, name, start, end: block.end });
      } else if (name.kind === DynSyntaxKind.Identifier) {
        if (HARD_RESERVED.has(name.text)) p.error(`Unexpected reserved word '${name.text}'.`, name.start);
        properties.push({ kind: DynSyntaxKind.ShorthandPropertyAssignment, name, start, end: name.end });
      } else {
        p.error("':' expected after property name.", p.tok().start);
      }
    }
    if (!p.eat(",")) break;
  }
  const close = p.expect("}");
  return { kind: DynSyntaxKind.ObjectLiteralExpression, properties, start: open.start, end: close.end };
}
