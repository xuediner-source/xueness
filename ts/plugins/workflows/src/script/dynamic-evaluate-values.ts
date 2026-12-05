import { DynNodeFlags, DynSyntaxKind, type DynNode } from "./dynamic-ast.ts";
import { ARRAY_METHODS, MATH_METHODS, STRING_METHODS } from "./dynamic-compile-allowlist.ts";
import {
  assertArrayLimit, assertStringLimit, DynamicEvaluationError, type EvaluationContext, fail, forbiddenKey, isMarker,
  marker, MAX_JSON_DEPTH, MAX_STRING_LENGTH, safeKey, sameValueZero,
} from "./dynamic-evaluate-internal.ts";

export const SHORT_CIRCUIT = marker({ kind: "short" });

export function ordinary(value: unknown): unknown {
  return isMarker(value) && value.kind === "short" ? undefined : value;
}

export function snapshotArray(value: unknown, ctx: EvaluationContext, node: DynNode): unknown[] {
  if (!Array.isArray(value)) return fail(node, ctx, "expected an array value");
  assertArrayLimit(value.length, ctx, node);
  const output: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (!descriptor) output.push(undefined);
    else if (!("value" in descriptor)) return fail(node, ctx, "array accessors are not available to scripts");
    else output.push(descriptor.value);
  }
  return output;
}

function numericIndex(key: string | number): number | null {
  if (typeof key === "number" && Number.isInteger(key) && key >= 0) return key;
  if (typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) return Number(key);
  return null;
}

function ownData(receiver: object, key: string | number, ctx: EvaluationContext, node: DynNode): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(receiver, key);
  if (!descriptor) return undefined;
  if (!("value" in descriptor)) {
    const line = ctx.compiled.sourceFile.getLineAndCharacterOfPosition(node.start).line + 1;
    throw new DynamicEvaluationError("DYNAMIC_PROPERTY", `${line}: accessor properties are not available to scripts`);
  }
  return descriptor.value;
}

export function getProperty(receiverValue: unknown, keyValue: unknown, optional: boolean, ctx: EvaluationContext, node: DynNode): unknown {
  if (isMarker(receiverValue) && receiverValue.kind === "short") return SHORT_CIRCUIT;
  const receiver = ordinary(receiverValue);
  if (receiver === null || receiver === undefined) {
    if (optional || ((node.flags ?? 0) & DynNodeFlags.OptionalChain) !== 0) return SHORT_CIRCUIT;
    throw new DynamicEvaluationError("DYNAMIC_PROPERTY", `cannot read a property from ${receiver}`);
  }
  const key = safeKey(ordinary(keyValue));
  if (forbiddenKey(key)) throw new DynamicEvaluationError("DYNAMIC_PROPERTY", `property '${String(key)}' is blocked`);

  if (isMarker(receiver)) {
    if (receiver.kind === "namespace") {
      const allowed = receiver.name === "JSON" ? new Set(["parse", "stringify"])
        : receiver.name === "Promise" ? new Set(["all", "allSettled"])
        : receiver.name === "Object" ? new Set(["keys", "values", "entries"])
        : receiver.name === "Array" ? new Set(["isArray"])
        : receiver.name === "Math" ? MATH_METHODS : new Set<string>();
      if (typeof key === "string" && allowed.has(key)) return marker({ kind: "bound", name: `${receiver.name}.${key}`, receiver: undefined });
      return undefined;
    }
    if (receiver.kind === "files" && (key === "read" || key === "glob")) return marker({ kind: "bound", name: `files.${key}`, receiver: undefined });
    throw new DynamicEvaluationError("DYNAMIC_PROPERTY", "properties on this value are not exposed");
  }

  if (typeof receiver === "object" && ctx.actors.has(receiver)) {
    const actor = receiver as import("./dynamic-types.ts").DynamicActor;
    if (key === "ask") return marker({ kind: "bound", name: "actor.ask", receiver });
    if (key === "name") return actor.name;
    if (key === "role") return actor.persona.role;
    if (key === "model") return actor.persona.model;
    throw new DynamicEvaluationError("DYNAMIC_PROPERTY", "agent handles expose only ask() and actor metadata");
  }

  if (Array.isArray(receiver)) {
    if (key === "length") return receiver.length;
    const index = numericIndex(key);
    if (index !== null) return ownData(receiver, index, ctx, node);
    if (typeof key === "string" && ARRAY_METHODS.has(key)) return marker({ kind: "bound", name: `array.${key}`, receiver });
    return ownData(receiver, key, ctx, node);
  }
  if (typeof receiver === "string") {
    if (key === "length") return receiver.length;
    const index = numericIndex(key);
    if (index !== null) return receiver[index];
    if (typeof key === "string" && STRING_METHODS.has(key)) return marker({ kind: "bound", name: `string.${key}`, receiver });
    return undefined;
  }
  if (typeof receiver === "object") return ownData(receiver, key, ctx, node);
  return undefined;
}

export function setProperty(receiverValue: unknown, keyValue: unknown, value: unknown, ctx: EvaluationContext, node: DynNode): void {
  const receiver = ordinary(receiverValue);
  if (receiver === null || typeof receiver !== "object" || isMarker(receiver)) throw new DynamicEvaluationError("DYNAMIC_ASSIGNMENT", "property assignment needs a script data object or array");
  if (ctx.actors.has(receiver)) throw new DynamicEvaluationError("DYNAMIC_ASSIGNMENT", "agent handles are opaque and cannot be changed");
  const key = safeKey(ordinary(keyValue));
  if (forbiddenKey(key)) throw new DynamicEvaluationError("DYNAMIC_PROPERTY", `property '${String(key)}' is blocked`);
  const proto = Object.getPrototypeOf(receiver);
  if (proto !== null && proto !== Object.prototype && proto !== Array.prototype) throw new DynamicEvaluationError("DYNAMIC_ASSIGNMENT", "only plain objects and arrays can be changed");
  if (Array.isArray(receiver)) {
    if (key === "length") throw new DynamicEvaluationError("DYNAMIC_ASSIGNMENT", "array length cannot be assigned directly");
    const index = numericIndex(key);
    if (index !== null) assertArrayLimit(index + 1, ctx, node);
  }
  const before = Object.getOwnPropertyDescriptor(receiver, key);
  if (before && (!before.writable || !("value" in before))) throw new DynamicEvaluationError("DYNAMIC_ASSIGNMENT", `property '${String(key)}' is not writable data`);
  Object.defineProperty(receiver, key, { value: ordinary(value), writable: true, enumerable: before?.enumerable ?? true, configurable: true });
}

export function shortCircuit(value: unknown): boolean { return isMarker(value) && value.kind === "short"; }
export function truthy(value: unknown): boolean { return Boolean(ordinary(value)); }
export { sameValueZero };

export function isOptionalChain(node: DynNode): boolean {
  if (((node.flags ?? 0) & DynNodeFlags.OptionalChain) !== 0) return true;
  if (node.kind === DynSyntaxKind.PropertyAccessExpression ||
      node.kind === DynSyntaxKind.ElementAccessExpression ||
      node.kind === DynSyntaxKind.CallExpression) {
    return (node as { questionDotToken?: unknown }).questionDotToken !== undefined;
  }
  return false;
}

export function boundedReplaceAll(input: string, search: string, replacement: string, ctx: EvaluationContext, node: DynNode): string {
  if (search === "") {
    const outLen = input.length + (input.length + 1) * replacement.length;
    if (outLen > MAX_STRING_LENGTH) return fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
    return input.replaceAll("", () => replacement);
  }
  const chunks: string[] = [];
  let cursor = 0;
  let total = 0;
  while (cursor <= input.length) {
    const idx = input.indexOf(search, cursor);
    if (idx === -1) {
      const tail = input.slice(cursor);
      total += tail.length;
      if (total > MAX_STRING_LENGTH) return fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
      chunks.push(tail);
      break;
    }
    const seg = input.slice(cursor, idx);
    total += seg.length + replacement.length;
    if (total > MAX_STRING_LENGTH) return fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
    chunks.push(seg, replacement);
    cursor = idx + search.length;
  }
  return chunks.join("");
}

export function sanitizeParsedJson(value: unknown, ctx: EvaluationContext, node: DynNode, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return fail(node, ctx, `JSON nesting depth limit exceeded (${MAX_JSON_DEPTH})`, "DYNAMIC_BUDGET");
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return assertStringLimit(value, ctx, node);
  if (Array.isArray(value)) {
    assertArrayLimit(value.length, ctx, node);
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) out[i] = sanitizeParsedJson(value[i], ctx, node, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    assertArrayLimit(keys.length, ctx, node);
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      if (forbiddenKey(key)) continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !("value" in desc)) continue;
      Object.defineProperty(out, key, {
        value: sanitizeParsedJson(desc.value, ctx, node, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return undefined;
}
