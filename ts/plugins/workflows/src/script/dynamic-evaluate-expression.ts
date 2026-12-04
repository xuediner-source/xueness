import {
  DynSyntaxKind,
  type DynBinaryExpression, type DynExpression, type DynNode, type DynPropertyName,
} from "./dynamic-ast.ts";
import { invokeCallable } from "./dynamic-evaluate-call.ts";
import {
  assertArrayLimit, assertStringLimit, DynamicEvaluationError, Environment, awaitValue as guardedAwaitValue, box, fail, intrinsic, isMarker,
  marker, MAX_STRING_LENGTH, namespace, step, toSafeString, type Box, type EvaluationContext,
} from "./dynamic-evaluate-internal.ts";
import { getProperty, ordinary, setProperty, shortCircuit, isOptionalChain, snapshotArray } from "./dynamic-evaluate-values.ts";

interface Reference { read(): unknown; write(value: unknown): void }

function isStringLiteralLike(node: DynNode): node is import("./dynamic-ast.ts").DynStringLiteral {
  return node.kind === DynSyntaxKind.StringLiteral || node.kind === DynSyntaxKind.NoSubstitutionTemplateLiteral;
}

function globalValue(name: string, ctx: EvaluationContext, node: DynNode): unknown {
  switch (name) {
    case "args": return ctx.args;
    case "undefined": return undefined;
    case "agent": case "ask": case "parallel": case "pipeline": case "trajectory": case "report": case "log": case "phase": case "hole": case "String": case "Number": case "Boolean":
      return intrinsic(name);
    case "files": return marker({ kind: "files" });
    case "JSON": case "Math": case "Promise": case "Object": case "Array": return namespace(name);
    default: return fail(node, ctx, `unknown identifier '${name}'`);
  }
}

export async function evalExpression(node: DynExpression, env: Environment, ctx: EvaluationContext): Promise<Box> {
  await step(ctx, node);
  if (node.kind === DynSyntaxKind.ParenthesizedExpression || node.kind === DynSyntaxKind.AsExpression ||
      node.kind === DynSyntaxKind.TypeAssertionExpression || node.kind === DynSyntaxKind.NonNullExpression ||
      node.kind === DynSyntaxKind.SatisfiesExpression) {
    return evalExpression(node.expression, env, ctx);
  }
  if (node.kind === DynSyntaxKind.Identifier) {
    const binding = env.get(node.text);
    return box(binding ? binding.value : globalValue(node.text, ctx, node));
  }
  if (isStringLiteralLike(node)) return box(node.text);
  if (node.kind === DynSyntaxKind.NumericLiteral) return box(Number(node.text.replaceAll("_", "")));
  if (node.kind === DynSyntaxKind.TrueKeyword) return box(true);
  if (node.kind === DynSyntaxKind.FalseKeyword) return box(false);
  if (node.kind === DynSyntaxKind.NullKeyword) return box(null);
  if (node.kind === DynSyntaxKind.ArrayLiteralExpression) {
    const values: unknown[] = [];
    for (const item of node.elements) {
      if (item.kind === DynSyntaxKind.OmittedExpression) {
        assertArrayLimit(values.length + 1, ctx, item);
        values.push(undefined);
      } else if (item.kind === DynSyntaxKind.SpreadElement) {
        const spread = iterableValues(ordinary((await evalExpression(item.expression, env, ctx)).value), item, ctx);
        assertArrayLimit(values.length + spread.length, ctx, item);
        values.push(...spread);
      } else {
        assertArrayLimit(values.length + 1, ctx, item);
        values.push(ordinary((await evalExpression(item, env, ctx)).value));
      }
    }
    return box(values);
  }
  if (node.kind === DynSyntaxKind.ObjectLiteralExpression) {
    const result = Object.create(null) as Record<string, unknown>;
    for (const property of node.properties) {
      if (property.kind === DynSyntaxKind.PropertyAssignment) {
        const key = propertyName(property.name, env, ctx);
        const value = ordinary((await evalExpression(property.initializer, env, ctx)).value);
        defineObjectProperty(result, key, value, ctx, property);
      } else if (property.kind === DynSyntaxKind.ShorthandPropertyAssignment) {
        const value = ordinary((await evalExpression(property.name, env, ctx)).value);
        defineObjectProperty(result, property.name.text, value, ctx, property);
      } else if (property.kind === DynSyntaxKind.SpreadAssignment) {
        const source = ordinary((await evalExpression(property.expression, env, ctx)).value);
        if (!source || typeof source !== "object" || isMarker(source)) fail(property, ctx, "object spread requires a data object");
        for (const key of Object.keys(source)) {
          if (key === "constructor" || key === "prototype" || key === "__proto__") fail(property, ctx, `property '${key}' is blocked`);
          const descriptor = Object.getOwnPropertyDescriptor(source, key);
          if (descriptor && "value" in descriptor) defineObjectProperty(result, key, descriptor.value, ctx, property);
          else fail(property, ctx, "object spread cannot copy accessor properties");
        }
      } else fail(property, ctx, "object methods and accessors are not supported");
    }
    return box(result);
  }
  if (node.kind === DynSyntaxKind.TemplateExpression) {
    let value = assertStringLimit(node.head.text, ctx, node);
    for (const span of node.templateSpans) {
      const part = safeTemplateString(ordinary((await evalExpression(span.expression, env, ctx)).value), node, ctx);
      if (value.length + part.length + span.literal.text.length > MAX_STRING_LENGTH) {
        fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
      }
      value += part;
      value += span.literal.text;
    }
    return box(value);
  }
  if (node.kind === DynSyntaxKind.PropertyAccessExpression) {
    const target = (await evalExpression(node.expression, env, ctx)).value;
    if (shortCircuit(target)) return box(target);
    const optional = node.questionDotToken !== undefined || isOptionalChain(node);
    return box(getProperty(target, node.name.text, optional, ctx, node));
  }
  if (node.kind === DynSyntaxKind.ElementAccessExpression) {
    const target = (await evalExpression(node.expression, env, ctx)).value;
    if (shortCircuit(target)) return box(target);
    const key = node.argumentExpression ? (await evalExpression(node.argumentExpression, env, ctx)).value : undefined;
    return box(getProperty(target, key, node.questionDotToken !== undefined || isOptionalChain(node), ctx, node));
  }
  if (node.kind === DynSyntaxKind.CallExpression) {
    const callee = (await evalExpression(node.expression, env, ctx)).value;
    if (shortCircuit(callee)) return box(callee);
    if ((callee === undefined || callee === null) && (node.questionDotToken !== undefined || isOptionalChain(node)) && isOptionalChain(node)) return box(undefined);
    const args: unknown[] = [];
    for (const arg of node.arguments) {
      if (arg.kind === DynSyntaxKind.SpreadElement) {
        const spread = iterableValues(ordinary((await evalExpression(arg.expression, env, ctx)).value), arg, ctx);
        assertArrayLimit(args.length + spread.length, ctx, arg);
        args.push(...spread);
      } else {
        assertArrayLimit(args.length + 1, ctx, arg);
        args.push(ordinary((await evalExpression(arg, env, ctx)).value));
      }
    }
    return invokeCallable(ctx, node, callee, args, env);
  }
  if (node.kind === DynSyntaxKind.AwaitExpression) {
    const value = ordinary((await evalExpression(node.expression, env, ctx)).value);
    return box(await waitForValue(value, ctx, node));
  }
  if (node.kind === DynSyntaxKind.ArrowFunction) return box(marker({ kind: "arrow", node, env }));
  if (node.kind === DynSyntaxKind.ConditionalExpression) {
    const condition = ordinary((await evalExpression(node.condition, env, ctx)).value);
    return truthy(condition) ? evalExpression(node.whenTrue, env, ctx) : evalExpression(node.whenFalse, env, ctx);
  }
  if (node.kind === DynSyntaxKind.BinaryExpression) {
    const kind = node.operatorToken.kind;
    if (isAssignment(kind)) return box(await assignExpression(node, env, ctx));
    const leftRaw = (await evalExpression(node.left, env, ctx)).value;
    const left = ordinary(leftRaw);
    if (kind === DynSyntaxKind.AmpersandAmpersandToken && !truthy(left)) return box(left);
    if (kind === DynSyntaxKind.BarBarToken && truthy(left)) return box(left);
    if (kind === DynSyntaxKind.QuestionQuestionToken && left !== null && left !== undefined) return box(left);
    const right = ordinary((await evalExpression(node.right, env, ctx)).value);
    return box(applyBinary(kind, left, right, node, ctx));
  }
  if (node.kind === DynSyntaxKind.PrefixUnaryExpression || node.kind === DynSyntaxKind.PostfixUnaryExpression) {
    if (node.operator === DynSyntaxKind.PlusPlusToken || node.operator === DynSyntaxKind.MinusMinusToken) {
      const ref = await reference(node.operand, env, ctx);
      const old = toNumber(ref.read(), node, ctx);
      const next = old + (node.operator === DynSyntaxKind.PlusPlusToken ? 1 : -1);
      ref.write(next);
      return box(node.kind === DynSyntaxKind.PostfixUnaryExpression ? old : next);
    }
    if (node.kind === DynSyntaxKind.PostfixUnaryExpression) return fail(node, ctx, "postfix operator is not supported");
    const value = ordinary((await evalExpression(node.operand, env, ctx)).value);
    switch (node.operator) {
      case DynSyntaxKind.ExclamationToken: return box(!truthy(value));
      case DynSyntaxKind.PlusToken: return box(toNumber(value, node, ctx));
      case DynSyntaxKind.MinusToken: return box(-toNumber(value, node, ctx));
      case DynSyntaxKind.TildeToken: return box(~toNumber(value, node, ctx));
      default: return fail(node, ctx, "unsupported unary operator");
    }
  }
  if (node.kind === DynSyntaxKind.TypeOfExpression) return box(typeofValue(ordinary((await evalExpression(node.expression, env, ctx)).value)));
  if (node.kind === DynSyntaxKind.VoidExpression) { await evalExpression(node.expression, env, ctx); return box(undefined); }
  if (node.kind === DynSyntaxKind.CommaListExpression) {
    let value: unknown;
    for (const item of node.elements) value = ordinary((await evalExpression(item, env, ctx)).value);
    return box(value);
  }
  return fail(node, ctx, `unsupported expression ${node.kind}`);
}

function propertyName(name: DynPropertyName, _env: Environment, ctx: EvaluationContext): string {
  if (name.kind === DynSyntaxKind.Identifier || isStringLiteralLike(name) || name.kind === DynSyntaxKind.NumericLiteral) return name.text;
  if (name.kind === DynSyntaxKind.ComputedPropertyName) {
    const source = name.expression;
    if (isStringLiteralLike(source) || source.kind === DynSyntaxKind.NumericLiteral) return source.text;
  }
  return fail(name, ctx, "object keys must be literal strings or numbers");
}

function defineObjectProperty(target: Record<string, unknown>, key: string, value: unknown, ctx: EvaluationContext, node: DynNode): void {
  if (key === "constructor" || key === "prototype" || key === "__proto__") fail(node, ctx, `property '${key}' is blocked`);
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function safeTemplateString(value: unknown, node: DynNode, ctx: EvaluationContext): string {
  try {
    return toSafeString(value);
  } catch (error) {
    if (error instanceof DynamicEvaluationError) throw error;
    return fail(node, ctx, "template value cannot be converted to a string safely");
  }
}

function iterableValues(value: unknown, node: DynNode, ctx: EvaluationContext): unknown[] {
  if (Array.isArray(value)) return snapshotArray(value, ctx, node);
  if (typeof value === "string") {
    assertArrayLimit(value.length, ctx, node);
    return Array.from(value);
  }
  return fail(node, ctx, "spread and for-of require an array or string");
}

function isAssignment(kind: DynSyntaxKind): boolean {
  return kind === DynSyntaxKind.EqualsToken || kind === DynSyntaxKind.PlusEqualsToken || kind === DynSyntaxKind.MinusEqualsToken ||
    kind === DynSyntaxKind.AsteriskEqualsToken || kind === DynSyntaxKind.SlashEqualsToken || kind === DynSyntaxKind.PercentEqualsToken ||
    kind === DynSyntaxKind.AsteriskAsteriskEqualsToken || kind === DynSyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === DynSyntaxKind.BarBarEqualsToken || kind === DynSyntaxKind.QuestionQuestionEqualsToken;
}

async function assignExpression(node: DynBinaryExpression, env: Environment, ctx: EvaluationContext): Promise<unknown> {
  const ref = await reference(node.left, env, ctx);
  const kind = node.operatorToken.kind;
  if (kind === DynSyntaxKind.AmpersandAmpersandEqualsToken && !truthy(ref.read())) return ordinary(ref.read());
  if (kind === DynSyntaxKind.BarBarEqualsToken && truthy(ref.read())) return ordinary(ref.read());
  if (kind === DynSyntaxKind.QuestionQuestionEqualsToken && ref.read() !== null && ref.read() !== undefined) return ordinary(ref.read());
  const right = ordinary((await evalExpression(node.right, env, ctx)).value);
  const value = kind === DynSyntaxKind.EqualsToken || isLogicalAssignment(kind)
    ? right
    : applyBinary(compoundBase(kind), ordinary(ref.read()), right, node, ctx);
  ref.write(value);
  return value;
}

function isLogicalAssignment(kind: DynSyntaxKind): boolean {
  return kind === DynSyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === DynSyntaxKind.BarBarEqualsToken || kind === DynSyntaxKind.QuestionQuestionEqualsToken;
}

function compoundBase(kind: DynSyntaxKind): DynSyntaxKind {
  switch (kind) {
    case DynSyntaxKind.PlusEqualsToken: return DynSyntaxKind.PlusToken;
    case DynSyntaxKind.MinusEqualsToken: return DynSyntaxKind.MinusToken;
    case DynSyntaxKind.AsteriskEqualsToken: return DynSyntaxKind.AsteriskToken;
    case DynSyntaxKind.SlashEqualsToken: return DynSyntaxKind.SlashToken;
    case DynSyntaxKind.PercentEqualsToken: return DynSyntaxKind.PercentToken;
    case DynSyntaxKind.AsteriskAsteriskEqualsToken: return DynSyntaxKind.AsteriskAsteriskToken;
    default: return kind;
  }
}

async function reference(node: DynExpression, env: Environment, ctx: EvaluationContext): Promise<Reference> {
  if (node.kind === DynSyntaxKind.Identifier) {
    const binding = env.get(node.text);
    if (!binding) fail(node, ctx, `cannot assign to undeclared identifier '${node.text}'`, "DYNAMIC_ASSIGNMENT");
    if (binding.constant) fail(node, ctx, `cannot assign to constant '${node.text}'`, "DYNAMIC_ASSIGNMENT");
    return { read: () => binding.value, write: (value) => { binding.value = value; } };
  }
  if (node.kind === DynSyntaxKind.PropertyAccessExpression) {
    const target = ordinary((await evalExpression(node.expression, env, ctx)).value);
    return { read: () => getProperty(target, node.name.text, false, ctx, node), write: (value) => setProperty(target, node.name.text, value, ctx, node) };
  }
  if (node.kind === DynSyntaxKind.ElementAccessExpression && node.argumentExpression) {
    const target = ordinary((await evalExpression(node.expression, env, ctx)).value);
    const key = ordinary((await evalExpression(node.argumentExpression, env, ctx)).value);
    return { read: () => getProperty(target, key, false, ctx, node), write: (value) => setProperty(target, key, value, ctx, node) };
  }
  return fail(node, ctx, "assignment target must be a variable, property, or array element");
}

function applyBinary(kind: DynSyntaxKind, left: unknown, right: unknown, node: DynNode, ctx: EvaluationContext): unknown {
  switch (kind) {
    case DynSyntaxKind.AmpersandAmpersandToken: return truthy(left) ? right : left;
    case DynSyntaxKind.BarBarToken: return truthy(left) ? left : right;
    case DynSyntaxKind.QuestionQuestionToken: return left === null || left === undefined ? right : left;
    case DynSyntaxKind.CommaToken: return right;
    case DynSyntaxKind.EqualsEqualsEqualsToken: return left === right;
    case DynSyntaxKind.ExclamationEqualsEqualsToken: return left !== right;
    case DynSyntaxKind.EqualsEqualsToken: return looseEqual(left, right);
    case DynSyntaxKind.ExclamationEqualsToken: return !looseEqual(left, right);
    case DynSyntaxKind.PlusToken:
      if (typeof left === "string" || typeof right === "string") {
        const l = safePrimitiveString(left, node, ctx);
        const r = safePrimitiveString(right, node, ctx);
        if (l.length + r.length > MAX_STRING_LENGTH) fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
        return l + r;
      }
      return toNumber(left, node, ctx) + toNumber(right, node, ctx);
    case DynSyntaxKind.MinusToken: return toNumber(left, node, ctx) - toNumber(right, node, ctx);
    case DynSyntaxKind.AsteriskToken: return toNumber(left, node, ctx) * toNumber(right, node, ctx);
    case DynSyntaxKind.SlashToken: return toNumber(left, node, ctx) / toNumber(right, node, ctx);
    case DynSyntaxKind.PercentToken: return toNumber(left, node, ctx) % toNumber(right, node, ctx);
    case DynSyntaxKind.AsteriskAsteriskToken: return toNumber(left, node, ctx) ** toNumber(right, node, ctx);
    case DynSyntaxKind.LessThanToken: return compare(left, right, node, ctx) < 0;
    case DynSyntaxKind.LessThanEqualsToken: return compare(left, right, node, ctx) <= 0;
    case DynSyntaxKind.GreaterThanToken: return compare(left, right, node, ctx) > 0;
    case DynSyntaxKind.GreaterThanEqualsToken: return compare(left, right, node, ctx) >= 0;
    case DynSyntaxKind.InKeyword:
      if (right === null || typeof right !== "object" || isMarker(right)) fail(node, ctx, "right side of 'in' must be a data object");
      return Object.hasOwn(right, safePrimitiveString(left, node, ctx));
    default: return fail(node, ctx, `unsupported binary operator ${kind}`);
  }
}

function safePrimitiveString(value: unknown, node: DynNode, ctx: EvaluationContext): string {
  if (value === null || value === undefined || ["string", "number", "boolean"].includes(typeof value)) return String(value);
  return fail(node, ctx, "operator cannot convert an object to a primitive safely");
}

function toNumber(value: unknown, node: DynNode, ctx: EvaluationContext): number {
  if (value === null) return 0;
  if (value === undefined) return Number.NaN;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") return Number(value);
  return fail(node, ctx, "operator cannot convert an object to a number safely");
}

function compare(left: unknown, right: unknown, node: DynNode, ctx: EvaluationContext): number {
  if (typeof left === "string" && typeof right === "string") return left < right ? -1 : left > right ? 1 : 0;
  return toNumber(left, node, ctx) < toNumber(right, node, ctx) ? -1 : toNumber(left, node, ctx) > toNumber(right, node, ctx) ? 1 : 0;
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (typeof a === "boolean") return looseEqual(Number(a), b);
  if (typeof b === "boolean") return looseEqual(a, Number(b));
  if (typeof a === "number" && typeof b === "string") return a === Number(b);
  if (typeof a === "string" && typeof b === "number") return Number(a) === b;
  return false;
}

function truthy(value: unknown): boolean { return Boolean(ordinary(value)); }
function typeofValue(value: unknown): string {
  if (value === null) return "object";
  if (isMarker(value) && (value.kind === "intrinsic" || value.kind === "bound" || value.kind === "arrow")) return "function";
  return typeof value;
}

async function waitForValue(value: unknown, ctx: EvaluationContext, node: DynNode): Promise<unknown> {
  return ordinary(await guardedAwaitValue(value, ctx, node));
}
