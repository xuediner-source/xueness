import { DynSyntaxKind, type DynCallExpression, type DynNode } from "./dynamic-ast.ts";
import type { DynamicActorPersona, DynamicTrajectoryFilter } from "./dynamic-types.ts";
import {
  assertArrayLimit, assertStringLimit, awaitValue, box, fail, forbiddenKey, isMarker, MAX_ARRAY_LENGTH, MAX_STRING_LENGTH,
  observeValue, toSafeNumber, toSafeString, trackTask,
  type Box, type Environment, type EvaluationContext, type Marker,
} from "./dynamic-evaluate-internal.ts";
import { boundedReplaceAll, ordinary, sameValueZero, snapshotArray } from "./dynamic-evaluate-values.ts";

export type InvokeCallableFn = (
  ctx: EvaluationContext,
  node: DynCallExpression,
  callee: unknown,
  args: unknown[],
  env: Environment,
) => Promise<Box>;

export function nullProtoRecord(fields: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields)) {
    if (forbiddenKey(key)) continue;
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

export function sanitizeCaughtError(error: unknown): unknown {
  if (error === null || error === undefined || typeof error === "string" || typeof error === "number" || typeof error === "boolean") {
    return error;
  }
  const name = error instanceof Error && typeof error.name === "string" ? error.name : "Error";
  const message = error instanceof Error && typeof error.message === "string"
    ? error.message
    : typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : String(error);
  const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : undefined;
  return nullProtoRecord({ name, message, ...(code === undefined ? {} : { code }) });
}

export function objectCall(name: string, args: unknown[], node: DynCallExpression, ctx: EvaluationContext): unknown {
  if (args.length !== 1) return fail(node, ctx, `Object.${name}() accepts one plain object or array`);
  const target = ordinary(args[0]);
  if (target === null || typeof target !== "object" || isMarker(target) || ctx.actors.has(target)) {
    return fail(node, ctx, `Object.${name}() requires a plain object or array`);
  }
  const proto = Object.getPrototypeOf(target);
  const allowedProto = Array.isArray(target) ? (proto === null || proto === Array.prototype) : (proto === null || proto === Object.prototype);
  if (!allowedProto) return fail(node, ctx, `Object.${name}() requires a plain object or array`);
  const rawKeys = Object.keys(target);
  assertArrayLimit(rawKeys.length, ctx, node);
  const keys: string[] = [];
  const values: unknown[] = [];
  const entries: unknown[][] = [];
  for (const key of rawKeys) {
    if (forbiddenKey(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || !("value" in descriptor)) return fail(node, ctx, `Object.${name}() cannot read accessor properties`);
    keys.push(key);
    values.push(descriptor.value);
    entries.push([key, descriptor.value]);
  }
  if (name === "keys") return keys;
  if (name === "values") return values;
  if (name === "entries") return entries;
  return fail(node, ctx, `Object.${name}() is not allowed`);
}

export async function arrayCall(
  name: string,
  receiver: unknown,
  args: unknown[],
  node: DynCallExpression,
  ctx: EvaluationContext,
  env: Environment,
  invoke: InvokeCallableFn,
): Promise<Box> {
  if (!Array.isArray(receiver)) return fail(node, ctx, "array method receiver is invalid");
  const values = snapshotArray(receiver, ctx, node);
  if (name === "map" || name === "flatMap") {
    if (args.length !== 1 || !isSafeCallback(args[0])) return fail(node, ctx, `${name}() accepts one workflow callback`);
    const callback = args[0];
    const output: unknown[] = [];
    for (let index = 0; index < values.length; index += 1) {
      if (isAsyncArrow(callback)) {
        const call = invoke(ctx, node, callback, callbackValues(callback, values[index], index, values), env);
        const mapped = call.then((wrapped) => {
          if (wrapped.value && typeof wrapped.value === "object") {
            ctx.aliases.set(mapped, wrapped.value);
            if (ctx.observed.has(mapped)) observeValue(ctx, wrapped.value);
          }
          return wrapped.value;
        });
        trackTask(ctx, mapped, node);
        output.push(mapped);
      } else {
        const val = ordinary((await invoke(ctx, node, callback, callbackValues(callback, values[index], index, values), env)).value);
        if (name === "flatMap" && Array.isArray(val)) {
          const nested = snapshotArray(val, ctx, node);
          assertArrayLimit(output.length + nested.length, ctx, node);
          output.push(...nested);
        } else {
          assertArrayLimit(output.length + 1, ctx, node);
          output.push(val);
        }
      }
    }
    return box(output);
  }
  if (name === "filter" || name === "forEach") {
    if (args.length !== 1 || !isSafeCallback(args[0])) return fail(node, ctx, `${name}() accepts one workflow callback`);
    const callback = args[0];
    const output: unknown[] = [];
    for (let index = 0; index < values.length; index += 1) {
      const result = await invoke(ctx, node, callback, callbackValues(callback, values[index], index, values), env);
      const settled = await awaitValue(result.value, ctx, node);
      if (name === "filter" && settled) output.push(values[index]);
    }
    return box(name === "filter" ? output : undefined);
  }
  if (name === "some" || name === "every" || name === "find" || name === "findIndex") {
    if (args.length !== 1 || !isSafeCallback(args[0])) return fail(node, ctx, `${name}() accepts one workflow callback`);
    const callback = args[0];
    for (let index = 0; index < values.length; index += 1) {
      const result = await invoke(ctx, node, callback, callbackValues(callback, values[index], index, values), env);
      const truth = Boolean(await awaitValue(result.value, ctx, node));
      if (name === "some" && truth) return box(true);
      if (name === "every" && !truth) return box(false);
      if (name === "find" && truth) return box(values[index]);
      if (name === "findIndex" && truth) return box(index);
    }
    return box(name === "some" ? false : name === "every" ? true : name === "findIndex" ? -1 : undefined);
  }
  if (name === "reduce") {
    if (args.length < 1 || args.length > 2 || !isSafeCallback(args[0])) return fail(node, ctx, "reduce() accepts a callback and optional initial value");
    const callback = args[0];
    const hasInitial = args.length >= 2;
    if (!hasInitial && values.length === 0) return fail(node, ctx, "reduce() of empty array with no initial value");
    let acc = hasInitial ? ordinary(args[1]) : values[0];
    for (let index = hasInitial ? 0 : 1; index < values.length; index += 1) {
      const cbArgs = callback.kind === "bound" && callback.name.startsWith("Math.")
        ? [acc, values[index]]
        : callback.kind === "bound" && callback.name === "Array.isArray"
          ? [acc]
          : [acc, values[index], index, values];
      const result = await invoke(ctx, node, callback, cbArgs, env);
      acc = ordinary(await awaitValue(result.value, ctx, node));
    }
    return box(acc);
  }
  switch (name) {
    case "push": {
      const proto = Object.getPrototypeOf(receiver);
      if (proto !== null && proto !== Array.prototype) return fail(node, ctx, "only plain arrays can be mutated with push()");
      assertArrayLimit(receiver.length + args.length, ctx, node);
      for (const item of args) receiver.push(ordinary(item));
      return box(receiver.length);
    }
    case "flat": {
      const output: unknown[] = [];
      for (const value of values) {
        if (Array.isArray(value)) {
          const nested = snapshotArray(value, ctx, node);
          assertArrayLimit(output.length + nested.length, ctx, node);
          output.push(...nested);
        } else {
          assertArrayLimit(output.length + 1, ctx, node);
          output.push(value);
        }
      }
      return box(output);
    }
    case "join": {
      const sep = args[0] === undefined ? "," : toSafeString(args[0]);
      assertStringLimit(sep, ctx, node);
      let total = 0;
      const parts: string[] = [];
      for (let i = 0; i < values.length; i += 1) {
        const value = values[i];
        const part = value === null || value === undefined ? "" : toSafeString(value);
        total += part.length + (i > 0 ? sep.length : 0);
        if (total > MAX_STRING_LENGTH) return fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
        parts.push(part);
      }
      return box(parts.join(sep));
    }
    case "includes": return box(values.some((value) => sameValueZero(value, args[0])));
    case "indexOf": {
      let start = args[1] === undefined ? 0 : toInteger(args[1]);
      if (start < 0) start = Math.max(0, values.length + start);
      const needle = ordinary(args[0]);
      for (let index = start; index < values.length; index += 1) if (values[index] === needle) return box(index);
      return box(-1);
    }
    case "slice": return box(values.slice(toInteger(args[0]), args[1] === undefined ? undefined : toInteger(args[1])));
    case "concat": {
      const output = values.slice();
      for (const value of args) {
        if (Array.isArray(value)) {
          const nested = snapshotArray(value, ctx, node);
          assertArrayLimit(output.length + nested.length, ctx, node);
          output.push(...nested);
        } else {
          assertArrayLimit(output.length + 1, ctx, node);
          output.push(value);
        }
      }
      return box(output);
    }
    default: return fail(node, ctx, `array method '${name}' is not allowed`);
  }
}

export function stringCall(name: string, receiver: unknown, args: unknown[], node: DynCallExpression, ctx: EvaluationContext): unknown {
  if (typeof receiver !== "string") return fail(node, ctx, "string method receiver is invalid");
  switch (name) {
    case "trim": return receiver.trim();
    case "slice": return receiver.slice(toInteger(args[0]), args[1] === undefined ? undefined : toInteger(args[1]));
    case "substring": return receiver.substring(toInteger(args[0]), args[1] === undefined ? undefined : toInteger(args[1]));
    case "includes": return receiver.includes(toSafeString(args[0]), args[1] === undefined ? 0 : toInteger(args[1]));
    case "startsWith": return receiver.startsWith(toSafeString(args[0]), args[1] === undefined ? 0 : toInteger(args[1]));
    case "endsWith": return receiver.endsWith(toSafeString(args[0]), args[1] === undefined ? receiver.length : toInteger(args[1]));
    case "indexOf": return receiver.indexOf(toSafeString(args[0]), args[1] === undefined ? 0 : toInteger(args[1]));
    case "replace": {
      if (isMarker(args[0]) || isMarker(args[1])) return fail(node, ctx, "replace() arguments must be string values");
      const search = toSafeString(args[0]);
      const replacement = toSafeString(args[1]);
      if (receiver.length + replacement.length > MAX_STRING_LENGTH && receiver.includes(search)) {
        return fail(node, ctx, `string length limit exceeded (${MAX_STRING_LENGTH})`, "DYNAMIC_BUDGET");
      }
      return assertStringLimit(receiver.replace(search, () => replacement), ctx, node);
    }
    case "replaceAll": {
      if (isMarker(args[0]) || isMarker(args[1])) return fail(node, ctx, "replaceAll() arguments must be string values");
      const search = toSafeString(args[0]);
      const replacement = toSafeString(args[1]);
      return assertStringLimit(boundedReplaceAll(receiver, search, replacement, ctx, node), ctx, node);
    }
    case "toLowerCase": return assertStringLimit(receiver.toLowerCase(), ctx, node);
    case "toUpperCase": return assertStringLimit(receiver.toUpperCase(), ctx, node);
    case "split": {
      if (args[0] !== undefined && typeof args[0] !== "string") return fail(node, ctx, "split separator must be a string");
      if (args[0] === undefined) return [assertStringLimit(receiver, ctx, node)];
      const reqLimit = args[1] === undefined ? undefined : Math.max(0, toInteger(args[1]));
      const probeLimit = reqLimit === undefined ? MAX_ARRAY_LENGTH + 1 : Math.min(reqLimit, MAX_ARRAY_LENGTH + 1);
      const parts = receiver.split(args[0], probeLimit);
      assertArrayLimit(parts.length, ctx, node);
      return parts;
    }
    default: return fail(node, ctx, `string method '${name}' is not allowed`);
  }
}

export function mathCall(name: string, args: unknown[], node: DynCallExpression, ctx: EvaluationContext): number {
  const values = args.map((value) => toSafeNumber(value));
  switch (name) {
    case "min": return Math.min(...values);
    case "max": return Math.max(...values);
    case "round": return Math.round(values[0] ?? 0);
    case "floor": return Math.floor(values[0] ?? 0);
    case "ceil": return Math.ceil(values[0] ?? 0);
    case "abs": return Math.abs(values[0] ?? 0);
    default: return fail(node, ctx, `Math.${name}() is not allowed`);
  }
}

export function isSafeCallback(value: unknown): value is Marker {
  if (!isMarker(value)) return false;
  if (value.kind === "arrow") return true;
  return (value.kind === "intrinsic" && ["String", "Number", "Boolean"].includes(value.name)) ||
    (value.kind === "bound" && (value.name.startsWith("Math.") || value.name === "Array.isArray"));
}

export function isAsyncArrow(value: Marker): value is Extract<Marker, { kind: "arrow" }> {
  return value.kind === "arrow" && (value.node.modifiers?.some((modifier) => modifier.kind === DynSyntaxKind.AsyncKeyword) ?? false);
}

export function callbackValues(callback: Marker, value: unknown, index: number, array: unknown[]): unknown[] {
  if (callback.kind === "bound" && (callback.name.startsWith("Math.") || callback.name === "Array.isArray")) return [value];
  return [value, index, array];
}

export function jsonSafeValue(value: unknown, ctx: EvaluationContext, node: DynNode, active: WeakSet<object>): unknown {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof value === "bigint") return fail(node, ctx, "JSON.stringify cannot serialize bigint values");
  if (typeof value !== "object" || isMarker(value) || ctx.actors.has(value)) return fail(node, ctx, "JSON.stringify requires data values");
  if (active.has(value)) return fail(node, ctx, "JSON.stringify cannot serialize circular data");
  active.add(value);
  try {
    if (Array.isArray(value)) {
      const items = snapshotArray(value, ctx, node);
      const copy: unknown[] = [];
      for (const item of items) copy.push(jsonSafeValue(item, ctx, node, active) ?? null);
      Object.setPrototypeOf(copy, null);
      return copy;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return fail(node, ctx, "JSON.stringify cannot serialize custom objects");
    const copy = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value)) {
      if (forbiddenKey(key)) return fail(node, ctx, `JSON.stringify property '${key}' is blocked`);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) return fail(node, ctx, "JSON.stringify cannot serialize accessor properties");
      const item = jsonSafeValue(descriptor.value, ctx, node, active);
      if (item !== undefined) Object.defineProperty(copy, key, { value: item, enumerable: true, configurable: true, writable: true });
    }
    return copy;
  } finally { active.delete(value); }
}

export function trajectoryFilter(value: unknown, node: DynNode, ctx: EvaluationContext): DynamicTrajectoryFilter | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) || isMarker(value)) return fail(node, ctx, "trajectory filter must be an object");
  const filter: DynamicTrajectoryFilter = {};
  const raw = value as Record<string, unknown>;
  if (raw.last !== undefined) {
    if (typeof raw.last !== "number" || !Number.isInteger(raw.last) || raw.last < 1) return fail(node, ctx, "trajectory last must be a positive integer");
    filter.last = raw.last;
  }
  if (raw.minIndex !== undefined) {
    if (typeof raw.minIndex !== "number" || !Number.isInteger(raw.minIndex) || raw.minIndex < 0) return fail(node, ctx, "trajectory minIndex must be a non-negative integer");
    filter.minIndex = raw.minIndex;
  }
  if (raw.maxIndex !== undefined) {
    if (typeof raw.maxIndex !== "number" || !Number.isInteger(raw.maxIndex) || raw.maxIndex < 0) return fail(node, ctx, "trajectory maxIndex must be a non-negative integer");
    filter.maxIndex = raw.maxIndex;
  }
  if (raw.tools !== undefined) {
    const tools = snapshotArray(raw.tools, ctx, node);
    if (tools.some((item) => typeof item !== "string")) return fail(node, ctx, "trajectory tools must be strings");
    filter.tools = tools as string[];
  }
  if (raw.types !== undefined) {
    const types = snapshotArray(raw.types, ctx, node);
    if (types.some((item) => typeof item !== "string" || !["user", "assistant", "tool_call", "tool_result"].includes(item))) {
      return fail(node, ctx, "trajectory types must be user, assistant, tool_call, or tool_result");
    }
    filter.types = types as DynamicTrajectoryFilter["types"];
  }
  if (raw.status !== undefined) {
    if (raw.status !== "ok" && raw.status !== "error") return fail(node, ctx, "trajectory status must be 'ok' or 'error'");
    filter.status = raw.status;
  }
  return filter;
}

export function agentPersona(value: unknown, node: DynNode, ctx: EvaluationContext): string | DynamicActorPersona | undefined {
  if (value === undefined || typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value) || isMarker(value)) return fail(node, ctx, "agent persona must be a string or object");
  const persona: DynamicActorPersona = {};
  for (const key of ["system", "role", "model"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !("value" in descriptor)) return fail(node, ctx, `agent persona ${key} must be a data value`);
    const field = descriptor?.value;
    if (field !== undefined) {
      if (typeof field !== "string") return fail(node, ctx, `agent persona ${key} must be a string`);
      persona[key] = field;
    }
  }
  return persona;
}

export function toInteger(value: unknown): number {
  if (value === undefined) return 0;
  const number = toSafeNumber(value);
  if (Number.isNaN(number) || number === 0) return 0;
  return Math.trunc(number);
}
