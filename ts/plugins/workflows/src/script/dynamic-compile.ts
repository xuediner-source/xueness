import type { JsonSchema } from "@xueness/contracts";
import {
  DynNodeFlags, DynSyntaxKind, forEachChild, nodeText,
  type DynBindingName, type DynCallExpression, type DynExpression, type DynForInitializer,
  type DynNode, type DynStatement, type DynTypeNode,
} from "./dynamic-ast.ts";
import { parseDynamicSource } from "./dynamic-parse.ts";
import type { CompiledDynamicWorkflow, DynamicDiagnostic, DynamicSite } from "./dynamic-types.ts";
import { synthesizeDynamicSchemas } from "./dynamic-schema.ts";
import {
  ARRAY_METHODS, BUILTIN_CALLS, CALLBACK_ARRAY_METHODS, FORBIDDEN_GLOBALS,
  FORBIDDEN_PROPERTIES, isSupportedBinaryOperator, MATH_METHODS, PREFIX_OPERATORS, STRING_METHODS,
} from "./dynamic-compile-allowlist.ts";

type SiteKind = DynamicSite["kind"];

function isStringLiteralLike(node: DynNode): node is import("./dynamic-ast.ts").DynStringLiteral {
  return node.kind === DynSyntaxKind.StringLiteral || node.kind === DynSyntaxKind.NoSubstitutionTemplateLiteral;
}

function propertyName(node: DynExpression): string | undefined {
  if (node.kind === DynSyntaxKind.PropertyAccessExpression) return node.name.text;
  if (node.kind === DynSyntaxKind.ElementAccessExpression && node.argumentExpression && isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function callPath(node: DynExpression): string | undefined {
  if (node.kind === DynSyntaxKind.Identifier) return node.text;
  if (node.kind !== DynSyntaxKind.PropertyAccessExpression) return undefined;
  const root = callPath(node.expression);
  return root ? `${root}.${node.name.text}` : undefined;
}

function textLiteral(node: DynExpression | undefined): string | undefined {
  if (node && isStringLiteralLike(node)) return node.text;
  return undefined;
}

export function compileDynamicWorkflow(source: string): CompiledDynamicWorkflow {
  const validLength = source.length >= 1 && source.length <= 32_000;
  const sourceFile = parseDynamicSource(validLength ? source : "");
  const diagnostics: DynamicDiagnostic[] = [];
  const sites: DynamicSite[] = [];
  const schemas = new Map<number, JsonSchema>();
  const at = (node: DynNode): { line: number; column: number } => {
    const pos = sourceFile.getLineAndCharacterOfPosition(node.start);
    return { line: pos.line + 1, column: pos.character + 1 };
  };
  const report = (node: DynNode, code: string, message: string): void => {
    diagnostics.push({ code, message, ...at(node) });
  };

  if (!validLength) {
    diagnostics.push({ code: "DYN_SOURCE_LENGTH", message: "Source must contain 1 to 32000 characters.", line: 1, column: 1 });
    return { source, sourceFile, diagnostics, sites, schemas };
  }
  if (sourceFile.parseDiagnostics.length) {
    for (const item of sourceFile.parseDiagnostics) {
      const pos = sourceFile.getLineAndCharacterOfPosition(item.start);
      diagnostics.push({
        code: `TS${item.code}`,
        message: item.message,
        line: pos.line + 1,
        column: pos.character + 1,
      });
    }
    return { source, sourceFile, diagnostics, sites, schemas };
  }

  const ordinal: Record<SiteKind, number> = { actor: 0, ask: 0, read: 0, report: 0, hole: 0, phase: 0, trajectory: 0 };
  const actorNames = new Set<string>();
  const actorBindings = new Set<string>();
  const arrowBindings = new Set<string>();
  const unwrapExpression = (expr: DynExpression): DynExpression => {
    let cur = expr;
    while (cur.kind === DynSyntaxKind.ParenthesizedExpression || cur.kind === DynSyntaxKind.AsExpression ||
           cur.kind === DynSyntaxKind.SatisfiesExpression || cur.kind === DynSyntaxKind.NonNullExpression) {
      cur = cur.expression;
    }
    return cur;
  };
  const recordSite = (call: DynCallExpression, kind: SiteKind, name?: string): void => {
    ordinal[kind] += 1;
    const pos = at(call);
    sites.push({ id: `${kind}#${ordinal[kind]}`, kind, start: call.start, ...pos, ...(name === undefined ? {} : { name }) });
    if (kind === "actor" && name !== undefined) {
      if (actorNames.has(name)) report(call, "DYN_DUPLICATE_ACTOR_NAME", `Actor name '${name}' is already used.`);
      actorNames.add(name);
    }
  };

  const checkStatement = (node: DynStatement, topLevel = false): void => {
    if (node.kind === DynSyntaxKind.VariableStatement) {
      if (node.modifiers?.length) report(node, "DYN_UNSUPPORTED_SYNTAX", "export and declare modifiers are not supported.");
      if ((node.declarationList.flags & (DynNodeFlags.Const | DynNodeFlags.Let)) === 0) {
        report(node, "DYN_UNSUPPORTED_SYNTAX", "Only const and let declarations are supported.");
      }
      for (const declaration of node.declarationList.declarations) {
        checkBindingPattern(declaration.name);
        if (declaration.type) checkTypeSyntax(declaration.type);
        if (declaration.initializer) {
          const unwrapped = unwrapExpression(declaration.initializer);
          if (declaration.name.kind === DynSyntaxKind.Identifier && unwrapped.kind === DynSyntaxKind.CallExpression && callPath(unwrapped.expression) === "agent") {
            actorBindings.add(declaration.name.text);
          }
          if (declaration.name.kind === DynSyntaxKind.Identifier && unwrapped.kind === DynSyntaxKind.ArrowFunction) {
            arrowBindings.add(declaration.name.text);
            checkExpression(declaration.initializer, true);
          } else {
            checkExpression(declaration.initializer);
          }
        } else if ((node.declarationList.flags & DynNodeFlags.Const) !== 0) {
          report(declaration, "DYN_UNSUPPORTED_SYNTAX", "const declarations need an initializer.");
        }
      }
      return;
    }
    if (node.kind === DynSyntaxKind.ExpressionStatement) { checkExpression(node.expression); return; }
    if (node.kind === DynSyntaxKind.ReturnStatement) { if (node.expression) checkExpression(node.expression); return; }
    if (node.kind === DynSyntaxKind.IfStatement) {
      checkExpression(node.expression); checkStatement(node.thenStatement);
      if (node.elseStatement) checkStatement(node.elseStatement);
      return;
    }
    if (node.kind === DynSyntaxKind.ForStatement) {
      if (node.initializer) checkForBinding(node.initializer);
      if (node.condition) checkExpression(node.condition);
      if (node.incrementor) checkExpression(node.incrementor);
      checkStatement(node.statement);
      return;
    }
    if (node.kind === DynSyntaxKind.ForOfStatement) {
      if (node.awaitModifier) report(node.awaitModifier, "DYN_UNSUPPORTED_SYNTAX", "for await is not supported.");
      checkForBinding(node.initializer); checkExpression(node.expression); checkStatement(node.statement); return;
    }
    if (node.kind === DynSyntaxKind.WhileStatement) { checkExpression(node.expression); checkStatement(node.statement); return; }
    if (node.kind === DynSyntaxKind.DoStatement) { checkStatement(node.statement); checkExpression(node.expression); return; }
    if (node.kind === DynSyntaxKind.SwitchStatement) {
      checkExpression(node.expression);
      for (const clause of node.caseBlock.clauses) {
        if (clause.kind === DynSyntaxKind.CaseClause) checkExpression(clause.expression);
        for (const clauseStatement of clause.statements) checkStatement(clauseStatement);
      }
      return;
    }
    if (node.kind === DynSyntaxKind.Block) { for (const statement of node.statements) checkStatement(statement); return; }
    if (node.kind === DynSyntaxKind.TryStatement) {
      checkStatement(node.tryBlock);
      if (node.catchClause) {
        const decl = node.catchClause.variableDeclaration;
        if (decl) {
          checkBindingPattern(decl.name);
          if (decl.type && decl.type.kind !== DynSyntaxKind.UnknownKeyword) checkTypeSyntax(decl.type);
        }
        checkStatement(node.catchClause.block);
      }
      if (node.finallyBlock) checkStatement(node.finallyBlock);
      return;
    }
    if (node.kind === DynSyntaxKind.BreakStatement || node.kind === DynSyntaxKind.ContinueStatement) {
      if (node.label) report(node, "DYN_UNSUPPORTED_SYNTAX", "Labeled break and continue are not supported.");
      return;
    }
    if (node.kind === DynSyntaxKind.EmptyStatement) return;
    if (node.kind === DynSyntaxKind.InterfaceDeclaration || node.kind === DynSyntaxKind.TypeAliasDeclaration) {
      if (!topLevel) report(node, "DYN_UNSUPPORTED_SYNTAX", "Type declarations are only supported at the top level.");
      if (node.modifiers?.length) report(node, "DYN_UNSUPPORTED_SYNTAX", "export and declare modifiers are not supported.");
      if (node.typeParameters?.length) report(node, "DYN_UNSUPPORTED_SYNTAX", "Generic type declarations are not supported.");
      return;
    }
    report(node, "DYN_UNSUPPORTED_SYNTAX", `Statement '${node.kind}' is not supported.`);
  };

  const checkForBinding = (node: DynForInitializer): void => {
    if (node.kind === DynSyntaxKind.VariableDeclarationList) {
      if ((node.flags & (DynNodeFlags.Const | DynNodeFlags.Let)) === 0) {
        report(node, "DYN_UNSUPPORTED_SYNTAX", "Only const and let loop declarations are supported.");
      }
      if (node.declarations.length !== 1) {
        report(node, "DYN_UNSUPPORTED_SYNTAX", "Loop declarations need exactly one binding.");
      }
      for (const declaration of node.declarations) {
        checkBindingPattern(declaration.name);
        if (declaration.type) checkTypeSyntax(declaration.type);
        if (declaration.initializer) checkExpression(declaration.initializer);
      }
    } else checkExpression(node);
  };

  /** Binding patterns for declarations, for..of targets and arrow parameters. */
  const checkBindingPattern = (node: DynBindingName): void => {
    if (node.kind === DynSyntaxKind.Identifier) return;
    if (node.kind !== DynSyntaxKind.ArrayBindingPattern && node.kind !== DynSyntaxKind.ObjectBindingPattern) {
      report(node, "DYN_UNSUPPORTED_SYNTAX", "Only identifiers and destructuring patterns can be bound.");
      return;
    }
    for (const element of node.elements) {
      if (element.kind !== DynSyntaxKind.BindingElement) { report(element, "DYN_UNSUPPORTED_SYNTAX", "Omitted bindings are not supported."); continue; }
      if (element.propertyName && element.propertyName.kind !== DynSyntaxKind.Identifier && !isStringLiteralLike(element.propertyName) && element.propertyName.kind !== DynSyntaxKind.NumericLiteral) {
        report(element.propertyName, "DYN_UNSUPPORTED_SYNTAX", "Pattern property names must be literal keys.");
      }
      checkBindingPattern(element.name);
      if (element.initializer) checkExpression(element.initializer);
    }
  };

  const checkTypeSyntax = (node: DynTypeNode): void => {
    const visit = (current: DynNode): void => {
      if (current.kind === DynSyntaxKind.AnyKeyword || current.kind === DynSyntaxKind.UnknownKeyword ||
          current.kind === DynSyntaxKind.FunctionType || current.kind === DynSyntaxKind.ConstructorType) {
        report(current, "DYN_UNSUPPORTED_TYPE", "any, unknown, and function types are not supported.");
      } else if (current.kind === DynSyntaxKind.TypeReference) {
        const text = nodeText((current as Extract<DynTypeNode, { kind: typeof DynSyntaxKind.TypeReference }>).typeName, sourceFile);
        if (text === "Date" || text === "Function") report(current, "DYN_UNSUPPORTED_TYPE", `${text} types are not supported.`);
      }
      forEachChild(current, visit);
    };
    visit(node);
  };

  const checkCall = (node: DynCallExpression): boolean => {
    const path = callPath(node.expression);
    const callee = unwrapExpression(node.expression);
    if (path === "agent") {
      if (node.arguments.length > 2) report(node, "DYN_UNSUPPORTED_CALL", "agent accepts at most name and persona arguments.");
      recordSite(node, "actor", textLiteral(node.arguments[0]));
      return false;
    }
    if (callee.kind === DynSyntaxKind.CallExpression && callPath(callee.expression) === "agent") {
      if (node.arguments.length !== 1) report(node, "DYN_UNSUPPORTED_CALL", "direct agent call accepts one instructions argument.");
      recordSite(node, "ask");
      return false;
    }
    if (callee.kind === DynSyntaxKind.Identifier && actorBindings.has(callee.text)) {
      if (node.arguments.length !== 1) report(node, "DYN_UNSUPPORTED_CALL", "actor call accepts one instructions argument.");
      recordSite(node, "ask");
      return false;
    }
    if (callee.kind === DynSyntaxKind.Identifier && arrowBindings.has(callee.text)) return false;
    if (path === "ask") {
      if (node.arguments.length < 1 || node.arguments.length > 2) report(node, "DYN_UNSUPPORTED_CALL", "ask accepts (actor, instructions) or (instructions, persona?).");
      recordSite(node, "ask");
      return false;
    }
    if (path?.endsWith(".ask") || (node.expression.kind === DynSyntaxKind.PropertyAccessExpression && node.expression.name.text === "ask")) {
      if (node.arguments.length !== 1) report(node, "DYN_UNSUPPORTED_CALL", "ask accepts one instructions argument.");
      recordSite(node, "ask");
      return false;
    }
    if (path === "parallel" || path === "pipeline") {
      if (node.arguments.length < 1 || node.arguments.length > 2) report(node, "DYN_UNSUPPORTED_CALL", `${path} accepts (items, fn) or (tasks).`);
      return true;
    }
    if (path === "trajectory") {
      if (node.arguments.length > 1) report(node, "DYN_UNSUPPORTED_CALL", "trajectory accepts at most one filter argument.");
      recordSite(node, "trajectory");
      return false;
    }
    if (path === "files.read" || path === "files.glob") { recordSite(node, "read"); return false; }
    if (path === "report") { recordSite(node, "report"); return false; }
    if (path === "hole") { recordSite(node, "hole", textLiteral(node.arguments[0])); return false; }
    if (path === "phase") { recordSite(node, "phase", textLiteral(node.arguments[0])); return false; }
    if (path === "log") return false;

    const member = propertyName(node.expression);
    const approvedMethod = member !== undefined && (ARRAY_METHODS.has(member) || STRING_METHODS.has(member));
    if (approvedMethod) return CALLBACK_ARRAY_METHODS.has(member);
    if (path && BUILTIN_CALLS.has(path)) return false;
    if (path && path.startsWith("Math.") && MATH_METHODS.has(path.slice("Math.".length))) return false;
    report(node, "DYN_UNSUPPORTED_CALL", `Call '${path ?? nodeText(node.expression, sourceFile)}' is not supported.`);
    return false;
  };

  const checkExpression = (node: DynExpression, arrowAllowed = false): void => {
    if (node.kind === DynSyntaxKind.Identifier) {
      if (FORBIDDEN_GLOBALS.has(node.text)) report(node, "DYN_FORBIDDEN_GLOBAL", `Ambient global '${node.text}' is not available.`);
      return;
    }
    if (node.kind === DynSyntaxKind.CallExpression) {
      const callArrowAllowed = checkCall(node);
      checkExpression(node.expression);
      const path = callPath(node.expression);
      for (const argument of node.arguments) {
        if (callArrowAllowed && (path === "parallel" || path === "pipeline") && argument.kind === DynSyntaxKind.ArrayLiteralExpression) {
          for (const element of argument.elements) checkExpression(element, true);
        } else {
          checkExpression(argument, callArrowAllowed);
        }
      }
      return;
    }
    if (node.kind === DynSyntaxKind.ArrowFunction) {
      if (!arrowAllowed) report(node, "DYN_UNSUPPORTED_SYNTAX", "Arrow functions are supported only as map/filter/parallel/pipeline callbacks or const/let helpers.");
      for (const parameter of node.parameters) {
        checkBindingPattern(parameter.name);
        if (parameter.type) checkTypeSyntax(parameter.type);
        if (parameter.dotDotDotToken) report(parameter, "DYN_UNSUPPORTED_SYNTAX", "Rest parameters are not supported.");
      }
      if (node.type) checkTypeSyntax(node.type);
      if (node.body.kind === DynSyntaxKind.Block) checkStatement(node.body); else checkExpression(node.body);
      return;
    }
    if (node.kind === DynSyntaxKind.PropertyAccessExpression) {
      if (FORBIDDEN_PROPERTIES.has(node.name.text)) report(node.name, "DYN_FORBIDDEN_PROPERTY", `Property '${node.name.text}' is forbidden.`);
      checkExpression(node.expression); return;
    }
    if (node.kind === DynSyntaxKind.ElementAccessExpression) {
      const property = propertyName(node);
      if (property && FORBIDDEN_PROPERTIES.has(property)) report(node, "DYN_FORBIDDEN_PROPERTY", `Property '${property}' is forbidden.`);
      checkExpression(node.expression); if (node.argumentExpression) checkExpression(node.argumentExpression); return;
    }
    if (node.kind === DynSyntaxKind.BinaryExpression) {
      if (node.operatorToken.kind === DynSyntaxKind.CommaToken) {
        checkExpression(node.left); checkExpression(node.right); return;
      }
      if (!isSupportedBinaryOperator(node.operatorToken.kind)) report(node.operatorToken, "DYN_UNSUPPORTED_SYNTAX", "This binary operator is not supported.");
      checkExpression(node.left); checkExpression(node.right); return;
    }
    if (node.kind === DynSyntaxKind.PrefixUnaryExpression) {
      if (!PREFIX_OPERATORS.has(node.operator)) report(node, "DYN_UNSUPPORTED_SYNTAX", "This unary operator is not supported.");
      checkExpression(node.operand); return;
    }
    if (node.kind === DynSyntaxKind.PostfixUnaryExpression) {
      if (node.operator !== DynSyntaxKind.PlusPlusToken && node.operator !== DynSyntaxKind.MinusMinusToken) report(node, "DYN_UNSUPPORTED_SYNTAX", "Only ++ and -- updates are supported.");
      checkExpression(node.operand); return;
    }
    if (node.kind === DynSyntaxKind.ConditionalExpression) { checkExpression(node.condition); checkExpression(node.whenTrue); checkExpression(node.whenFalse); return; }
    if (node.kind === DynSyntaxKind.AsExpression || node.kind === DynSyntaxKind.TypeAssertionExpression || node.kind === DynSyntaxKind.SatisfiesExpression) {
      checkTypeSyntax(node.type);
      checkExpression(node.expression); return;
    }
    if (node.kind === DynSyntaxKind.TypeOfExpression || node.kind === DynSyntaxKind.VoidExpression) { checkExpression(node.expression); return; }
    if (node.kind === DynSyntaxKind.SpreadElement) { checkExpression(node.expression); return; }
    if (node.kind === DynSyntaxKind.CommaListExpression) { for (const element of node.elements) checkExpression(element); return; }
    if (node.kind === DynSyntaxKind.ParenthesizedExpression || node.kind === DynSyntaxKind.AwaitExpression || node.kind === DynSyntaxKind.NonNullExpression) {
      checkExpression(node.expression); return;
    }
    if (node.kind === DynSyntaxKind.ArrayLiteralExpression) { for (const element of node.elements) checkExpression(element); return; }
    if (node.kind === DynSyntaxKind.ObjectLiteralExpression) {
      for (const property of node.properties) {
        if (property.kind === DynSyntaxKind.PropertyAssignment) {
          if (property.name.kind === DynSyntaxKind.ComputedPropertyName) report(property.name, "DYN_UNSUPPORTED_SYNTAX", "Computed object keys are not supported.");
          else if ((property.name.kind === DynSyntaxKind.Identifier || isStringLiteralLike(property.name)) && FORBIDDEN_PROPERTIES.has(property.name.text)) {
            report(property.name, "DYN_FORBIDDEN_PROPERTY", "Prototype-related object keys are forbidden.");
          }
          checkExpression(property.initializer);
        } else if (property.kind === DynSyntaxKind.ShorthandPropertyAssignment) {
          if (FORBIDDEN_PROPERTIES.has(property.name.text)) report(property.name, "DYN_FORBIDDEN_PROPERTY", `Property '${property.name.text}' is forbidden.`);
          checkExpression(property.name);
        } else if (property.kind === DynSyntaxKind.SpreadAssignment) {
          checkExpression(property.expression);
        } else report(property, "DYN_UNSUPPORTED_SYNTAX", "Object methods and accessors are not supported.");
      }
      return;
    }
    if (node.kind === DynSyntaxKind.TemplateExpression) { for (const span of node.templateSpans) checkExpression(span.expression); return; }
    if (node.kind === DynSyntaxKind.TaggedTemplateExpression) { report(node, "DYN_UNSUPPORTED_SYNTAX", "Tagged templates are not supported."); return; }
    if (isStringLiteralLike(node) || node.kind === DynSyntaxKind.NumericLiteral ||
        node.kind === DynSyntaxKind.TrueKeyword || node.kind === DynSyntaxKind.FalseKeyword || node.kind === DynSyntaxKind.NullKeyword) return;
    report(node, "DYN_UNSUPPORTED_SYNTAX", `Expression '${node.kind}' is not supported.`);
  };

  for (const statement of sourceFile.statements) checkStatement(statement, true);
  const askStarts = new Set(sites.filter((site) => site.kind === "ask").map((site) => site.start));
  const schemasResult = synthesizeDynamicSchemas(sourceFile, diagnostics, askStarts);
  for (const [start, schema] of schemasResult) schemas.set(start, schema);
  return { source, sourceFile, diagnostics, sites, schemas };
}
