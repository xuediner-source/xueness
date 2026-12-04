import {
  DynNodeFlags, DynSyntaxKind,
  type DynArrayBindingPattern, type DynBindingElement, type DynBindingName, type DynNode,
  type DynObjectBindingPattern, type DynStatement,
} from "./dynamic-ast.ts";
import {
  assertArrayLimit, Environment, awaitValue, box, fail, forbiddenKey, isMarker, isUncatchableError, MAX_CALL_DEPTH, step, trackTask,
  type Box, type Completion, type EvaluationContext, type Marker,
} from "./dynamic-evaluate-internal.ts";
import { sanitizeCaughtError } from "./dynamic-evaluate-builtins.ts";
import { evalExpression } from "./dynamic-evaluate-expression.ts";
import { getProperty, ordinary, sameValueZero, snapshotArray, truthy } from "./dynamic-evaluate-values.ts";

export async function evaluateProgram(ctx: EvaluationContext): Promise<unknown> {
  if (ctx.compiled.diagnostics.length > 0) {
    const first = ctx.compiled.diagnostics[0]!;
    throw new Error(`workflow is not runnable: ${first.code}: ${first.message} (${first.line}:${first.column})`);
  }
  const completion = await executeStatements(ctx.compiled.sourceFile.statements, new Environment(), ctx);
  return completion?.kind === "return" ? awaitValue(completion.value, ctx, completion.node ?? ctx.compiled.sourceFile) : undefined;
}

export async function invokeArrow(ctx: EvaluationContext, arrow: Extract<Marker, { kind: "arrow" }>, args: unknown[], callNode: DynNode): Promise<Box> {
  const isAsync = arrow.node.modifiers?.some((modifier) => modifier.kind === DynSyntaxKind.AsyncKeyword) ?? false;
  if (isAsync) {
    const result = trackTask(ctx, executeArrow(arrow, args, ctx, callNode).then(async (value) => ordinary(await awaitRaw(value.value, ctx, callNode))), callNode);
    void result.catch(() => undefined);
    return box(result);
  }
  return box((await executeArrow(arrow, args, ctx, callNode)).value);
}

async function executeArrow(arrow: Extract<Marker, { kind: "arrow" }>, args: unknown[], ctx: EvaluationContext, callNode: DynNode): Promise<Box> {
  if (ctx.callDepth >= MAX_CALL_DEPTH) {
    fail(callNode, ctx, `maximum call stack depth exceeded (${MAX_CALL_DEPTH})`, "DYNAMIC_BUDGET");
  }
  ctx.callDepth += 1;
  try {
    const env = new Environment(arrow.env);
    for (let index = 0; index < arrow.node.parameters.length; index += 1) {
      const parameter = arrow.node.parameters[index]!;
      if (parameter.dotDotDotToken) fail(parameter, ctx, "rest parameters are not supported");
      let value = args[index];
      if (value === undefined && parameter.initializer) value = ordinary((await evalExpression(parameter.initializer, env, ctx)).value);
      await bindPattern(parameter.name, value, env, false, ctx);
    }
    if (arrow.node.body.kind === DynSyntaxKind.Block) {
      const completion = await executeStatement(arrow.node.body, env, ctx);
      return box(completion?.kind === "return" ? completion.value : undefined);
    }
    return await evalExpression(arrow.node.body, env, ctx);
  } finally {
    ctx.callDepth -= 1;
  }
}

async function executeStatements(statements: readonly DynStatement[], env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  for (const statement of statements) {
    const completion = await executeStatement(statement, env, ctx);
    if (completion) return completion;
  }
  return null;
}

async function executeStatement(statement: DynStatement, env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  await step(ctx, statement);
  if (statement.kind === DynSyntaxKind.EmptyStatement || statement.kind === DynSyntaxKind.TypeAliasDeclaration || statement.kind === DynSyntaxKind.InterfaceDeclaration) return null;
  if (statement.kind === DynSyntaxKind.Block) return executeStatements(statement.statements, new Environment(env), ctx);
  if (statement.kind === DynSyntaxKind.VariableStatement) {
    const constant = (statement.declarationList.flags & DynNodeFlags.Const) !== 0;
    for (const declaration of statement.declarationList.declarations) {
      const value = declaration.initializer ? ordinary((await evalExpression(declaration.initializer, env, ctx)).value) : undefined;
      await bindPattern(declaration.name, value, env, constant, ctx);
    }
    return null;
  }
  if (statement.kind === DynSyntaxKind.ExpressionStatement) { await evalExpression(statement.expression, env, ctx); return null; }
  if (statement.kind === DynSyntaxKind.IfStatement) {
    const condition = ordinary((await evalExpression(statement.expression, env, ctx)).value);
    if (truthy(condition)) return executeStatement(statement.thenStatement, env, ctx);
    return statement.elseStatement ? executeStatement(statement.elseStatement, env, ctx) : null;
  }
  if (statement.kind === DynSyntaxKind.ReturnStatement) {
    const value = statement.expression ? ordinary((await evalExpression(statement.expression, env, ctx)).value) : undefined;
    return { kind: "return", value, node: statement };
  }
  if (statement.kind === DynSyntaxKind.BreakStatement) return { kind: "break" };
  if (statement.kind === DynSyntaxKind.ContinueStatement) return { kind: "continue" };
  if (statement.kind === DynSyntaxKind.ForStatement) return executeFor(statement, env, ctx);
  if (statement.kind === DynSyntaxKind.ForOfStatement) return executeForOf(statement, env, ctx);
  if (statement.kind === DynSyntaxKind.WhileStatement) return executeWhile(statement, env, ctx);
  if (statement.kind === DynSyntaxKind.DoStatement) return executeDoWhile(statement, env, ctx);
  if (statement.kind === DynSyntaxKind.SwitchStatement) return executeSwitch(statement, env, ctx);
  if (statement.kind === DynSyntaxKind.TryStatement) return executeTry(statement, env, ctx);
  return fail(statement, ctx, `unsupported statement ${statement.kind}`);
}

async function executeFor(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.ForStatement }>, outer: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  const env = new Environment(outer);
  if (node.initializer) {
    if (node.initializer.kind === DynSyntaxKind.VariableDeclarationList) {
      const constant = (node.initializer.flags & DynNodeFlags.Const) !== 0;
      for (const declaration of node.initializer.declarations) {
        const value = declaration.initializer ? ordinary((await evalExpression(declaration.initializer, env, ctx)).value) : undefined;
        await bindPattern(declaration.name, value, env, constant, ctx);
      }
    } else await evalExpression(node.initializer, env, ctx);
  }
  while (node.condition === undefined || truthy(ordinary((await evalExpression(node.condition, env, ctx)).value))) {
    await step(ctx, node);
    const completion = await executeStatement(node.statement, env, ctx);
    if (completion?.kind === "return") return completion;
    if (completion?.kind === "break") return null;
    if (node.incrementor) await evalExpression(node.incrementor, env, ctx);
  }
  return null;
}

async function executeForOf(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.ForOfStatement }>, outer: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  if (node.awaitModifier) return fail(node, ctx, "for-await is not supported");
  const iterable = ordinary((await evalExpression(node.expression, outer, ctx)).value);
  let values: unknown[] | null = null;
  if (Array.isArray(iterable)) values = snapshotArray(iterable, ctx, node);
  else if (typeof iterable === "string") {
    assertArrayLimit(iterable.length, ctx, node);
    values = Array.from(iterable);
  }
  if (!values) return fail(node.expression, ctx, "for-of requires an array or string");
  const isList = node.initializer.kind === DynSyntaxKind.VariableDeclarationList;
  const declaration = isList ? node.initializer.declarations[0] : undefined;
  if (isList && node.initializer.declarations.length !== 1) {
    return fail(node.initializer, ctx, "for-of initializer must declare one binding");
  }
  if (!isList && node.initializer.kind !== DynSyntaxKind.Identifier) return fail(node.initializer, ctx, "for-of target must be a simple name");
  const constant = isList && (node.initializer.flags & DynNodeFlags.Const) !== 0;
  const reused = node.initializer.kind === DynSyntaxKind.Identifier ? outer.get(node.initializer.text) : undefined;
  if (node.initializer.kind === DynSyntaxKind.Identifier && !reused) return fail(node.initializer, ctx, `unknown for-of variable '${node.initializer.text}'`);
  for (const value of values) {
    await step(ctx, node);
    const env = new Environment(outer);
    if (declaration) await bindPattern(declaration.name, value, env, constant, ctx);
    else if (node.initializer.kind === DynSyntaxKind.Identifier) {
      if (reused!.constant) return fail(node.initializer, ctx, `cannot assign to constant '${node.initializer.text}'`);
      reused!.value = value;
    }
    const completion = await executeStatement(node.statement, env, ctx);
    if (completion?.kind === "return") return completion;
    if (completion?.kind === "break") break;
  }
  return null;
}

async function executeWhile(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.WhileStatement }>, env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  while (truthy(ordinary((await evalExpression(node.expression, env, ctx)).value))) {
    await step(ctx, node);
    const completion = await executeStatement(node.statement, env, ctx);
    if (completion?.kind === "return") return completion;
    if (completion?.kind === "break") return null;
  }
  return null;
}

async function awaitRaw(value: unknown, ctx: EvaluationContext, node: DynNode): Promise<unknown> {
  return awaitValue(value, ctx, node);
}

/** Binds a declaration, for..of or arrow-parameter pattern; defaults are evaluated in the current environment. */
async function bindPattern(pattern: DynBindingName, value: unknown, env: Environment, constant: boolean, ctx: EvaluationContext): Promise<void> {
  if (pattern.kind === DynSyntaxKind.Identifier) { env.define(pattern.text, value, constant); return; }
  if (pattern.kind === DynSyntaxKind.ArrayBindingPattern) return bindArrayPattern(pattern, value, env, constant, ctx);
  if (pattern.kind === DynSyntaxKind.ObjectBindingPattern) return bindObjectPattern(pattern, value, env, constant, ctx);
  fail(pattern, ctx, "only identifiers and destructuring patterns can be bound");
}

async function bindArrayPattern(pattern: DynArrayBindingPattern, value: unknown, env: Environment, constant: boolean, ctx: EvaluationContext): Promise<void> {
  const items = Array.isArray(value) ? snapshotArray(value, ctx, pattern) : fail(pattern, ctx, "array destructuring requires an array");
  let cursor = 0;
  for (const element of pattern.elements) {
    if (element.kind !== DynSyntaxKind.BindingElement) { cursor += 1; continue; }
    if (element.propertyName) fail(element, ctx, "array binding elements cannot rename properties");
    if (element.dotDotDotToken) {
      if (element.name.kind !== DynSyntaxKind.Identifier) fail(element, ctx, "rest elements need a simple name");
      env.define(element.name.text, items.slice(cursor), constant);
      cursor = items.length;
      continue;
    }
    const item = items[cursor];
    cursor += 1;
    await bindBindingElement(element, item, env, constant, ctx);
  }
}

async function bindObjectPattern(pattern: DynObjectBindingPattern, value: unknown, env: Environment, constant: boolean, ctx: EvaluationContext): Promise<void> {
  if (!value || typeof value !== "object" || isMarker(value)) fail(pattern, ctx, "object destructuring requires a data object");
  const bound = new Set<string>();
  for (const element of pattern.elements) {
    if (element.kind !== DynSyntaxKind.BindingElement) fail(element, ctx, "object patterns cannot contain omitted elements");
    if (element.dotDotDotToken) {
      if (element.name.kind !== DynSyntaxKind.Identifier) fail(element, ctx, "rest elements need a simple name");
      const rest = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(value)) {
        if (bound.has(key) || forbiddenKey(key)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor && "value" in descriptor) rest[key] = descriptor.value;
      }
      env.define(element.name.text, rest, constant);
      continue;
    }
    const prop = element.propertyName;
    const key = prop
      ? (prop.kind === DynSyntaxKind.Identifier || prop.kind === DynSyntaxKind.StringLiteral || prop.kind === DynSyntaxKind.NoSubstitutionTemplateLiteral || prop.kind === DynSyntaxKind.NumericLiteral
        ? prop.text
        : fail(prop, ctx, "pattern keys must be literal names"))
      : element.name.kind === DynSyntaxKind.Identifier ? element.name.text : fail(element, ctx, "shorthand bindings need a simple name");
    bound.add(key);
    await bindBindingElement(element, ordinary(getProperty(value, key, false, ctx, element)), env, constant, ctx);
  }
}

async function bindBindingElement(element: DynBindingElement, value: unknown, env: Environment, constant: boolean, ctx: EvaluationContext): Promise<void> {
  const effective = value === undefined && element.initializer
    ? ordinary((await evalExpression(element.initializer, env, ctx)).value)
    : value;
  await bindPattern(element.name, effective, env, constant, ctx);
}

async function executeDoWhile(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.DoStatement }>, env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  while (true) {
    await step(ctx, node);
    const completion = await executeStatement(node.statement, env, ctx);
    if (completion?.kind === "return") return completion;
    if (completion?.kind === "break") return null;
    if (!truthy(ordinary((await evalExpression(node.expression, env, ctx)).value))) return null;
  }
}

async function executeSwitch(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.SwitchStatement }>, env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  const subject = ordinary((await evalExpression(node.expression, env, ctx)).value);
  const clauses = node.caseBlock.clauses;
  let start = -1;
  for (let index = 0; index < clauses.length; index += 1) {
    const clause = clauses[index]!;
    if (clause.kind !== DynSyntaxKind.CaseClause) continue;
    if (sameValueZero(ordinary((await evalExpression(clause.expression, env, ctx)).value), subject)) { start = index; break; }
  }
  if (start === -1) start = clauses.findIndex((clause) => clause.kind === DynSyntaxKind.DefaultClause);
  if (start === -1) return null;
  const scope = new Environment(env);
  for (let index = start; index < clauses.length; index += 1) {
    const completion = await executeStatements(clauses[index]!.statements, scope, ctx);
    if (!completion) continue;
    if (completion.kind === "break") return null;
    return completion;
  }
  return null;
}

async function executeTry(node: Extract<DynStatement, { kind: typeof DynSyntaxKind.TryStatement }>, env: Environment, ctx: EvaluationContext): Promise<Completion | null> {
  let completion: Completion | null = null;
  let pendingError: unknown;
  let hasError = false;
  let uncatchable = false;

  try {
    completion = await executeStatement(node.tryBlock, env, ctx);
  } catch (error) {
    if (isUncatchableError(error)) {
      hasError = true;
      pendingError = error;
      uncatchable = true;
    } else if (node.catchClause) {
      const catchEnv = new Environment(env);
      try {
        if (node.catchClause.variableDeclaration) {
          await bindPattern(node.catchClause.variableDeclaration.name, sanitizeCaughtError(error), catchEnv, false, ctx);
        }
        await step(ctx, node.catchClause);
        completion = await executeStatements(node.catchClause.block.statements, catchEnv, ctx);
      } catch (catchError) {
        hasError = true;
        pendingError = catchError;
        uncatchable = isUncatchableError(catchError);
      }
    } else {
      hasError = true;
      pendingError = error;
    }
  }

  if (node.finallyBlock) {
    if (uncatchable) {
      try {
        await executeStatement(node.finallyBlock, env, ctx);
      } catch {
        // Never allow finally to mask a hold, abort, or cancellation.
      }
      throw pendingError;
    }
    const finallyCompletion = await executeStatement(node.finallyBlock, env, ctx);
    if (finallyCompletion) return finallyCompletion;
  }

  if (hasError) throw pendingError;
  return completion;
}
