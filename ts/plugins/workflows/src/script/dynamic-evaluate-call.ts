import type { JsonSchema } from "@xueness/contracts";
import type { DynCallExpression, DynNode } from "./dynamic-ast.ts";
import {
  actorValue, assertStringLimit, awaitValue, box, fail, isMarker, isUncatchableError, MAX_CONCURRENT_PENDING, MAX_PARALLEL_CONCURRENCY,
  observeValue, siteFor, step, toSafeNumber, toSafeString, trackTask, type Box, type Environment, type EvaluationContext,
} from "./dynamic-evaluate-internal.ts";
import {
  agentPersona, arrayCall, callbackValues, isSafeCallback, jsonSafeValue, mathCall, nullProtoRecord,
  objectCall, sanitizeCaughtError, stringCall, trajectoryFilter,
} from "./dynamic-evaluate-builtins.ts";
import { invokeArrow } from "./dynamic-evaluate-statement.ts";
import { ordinary, sanitizeParsedJson, snapshotArray } from "./dynamic-evaluate-values.ts";

export async function invokeCallable(
  ctx: EvaluationContext,
  node: DynCallExpression,
  callee: unknown,
  args: unknown[],
  env: Environment,
): Promise<Box> {
  await step(ctx, node);
  const rawCallee = ordinary(callee);
  if (rawCallee !== null && typeof rawCallee === "object" && ctx.actors.has(rawCallee)) {
    if (args.length !== 1) return fail(node, ctx, "actor() accepts one instruction string");
    return ask(ctx, node, rawCallee, args[0]);
  }
  if (!isMarker(callee)) return fail(node, ctx, "only approved workflow and value methods can be called");
  if (callee.kind === "arrow") return invokeArrow(ctx, callee, args, node);
  if (callee.kind !== "intrinsic" && callee.kind !== "bound") return fail(node, ctx, "this value is not callable");
  if (callee.kind === "intrinsic") return callIntrinsic(ctx, node, callee.name, args, env);
  return callBound(ctx, node, callee, args, env);
}

function callIntrinsic(ctx: EvaluationContext, node: DynCallExpression, name: string, args: unknown[], env: Environment): Box {
  switch (name) {
    case "agent": {
      if (args.length > 2) return fail(node, ctx, "agent() accepts a name and optional persona");
      const objectFirst = args.length === 1 && args[0] !== undefined && typeof args[0] === "object";
      const givenName = objectFirst || args[0] === undefined ? undefined : expectString(args[0], node, ctx, "agent name");
      const persona = agentPersona(objectFirst ? args[0] : args[1], node, ctx);
      const actor = ctx.host.createActor(siteFor(ctx, node, "actor"), givenName, persona);
      ctx.actors.add(actor);
      return box(actor);
    }
    case "ask": {
      if (args.length < 1 || args.length > 2) return fail(node, ctx, "ask() accepts (actor, instructions) or (instructions, persona?)");
      const first = ordinary(args[0]);
      if (typeof first === "string") {
        const askSite = siteFor(ctx, node, "ask");
        const persona = agentPersona(args[1], node, ctx);
        const actor = ctx.host.createActor(`${askSite}:oneshot`, undefined, persona);
        ctx.actors.add(actor);
        return ask(ctx, node, actor, first);
      }
      if (args.length !== 2) return fail(node, ctx, "ask() accepts an actor and instructions");
      return ask(ctx, node, args[0], args[1]);
    }
    case "parallel": return runParallel(ctx, node, args, env);
    case "pipeline": return runPipeline(ctx, node, args, env);
    case "trajectory": {
      if (args.length > 1) return fail(node, ctx, "trajectory() accepts at most one filter object");
      const filter = trajectoryFilter(args[0], node, ctx);
      const siteId = siteFor(ctx, node, "trajectory");
      const promise = trackTask(ctx, ctx.host.trajectory ? ctx.host.trajectory(siteId, filter) : Promise.resolve([]), node);
      suppressUnobservedRejection(promise);
      return box(promise);
    }
    case "report": {
      if (args.length !== 1) return fail(node, ctx, "report() accepts one item");
      ctx.host.report(siteFor(ctx, node, "report"), args[0]);
      return box(undefined);
    }
    case "log": {
      if (args.length < 1) return fail(node, ctx, "log() accepts at least one message");
      ctx.host.log(args.map((item) => toSafeString(item)).join(" "));
      return box(undefined);
    }
    case "phase": {
      if (args.length !== 1) return fail(node, ctx, "phase() accepts one name");
      ctx.host.phase(expectString(args[0], node, ctx, "phase name"));
      return box(undefined);
    }
    case "hole": {
      if (args.length < 1 || args.length > 2) return fail(node, ctx, "hole() accepts a name and optional prompt");
      const prompt = args[1] === undefined ? undefined : expectString(args[1], node, ctx, "hole prompt");
      const promise = trackTask(ctx, ctx.host.hole(siteFor(ctx, node, "hole"), expectString(args[0], node, ctx, "hole name"), prompt), node);
      suppressUnobservedRejection(promise);
      return box(promise);
    }
    case "String": return box(args.length === 0 ? "" : toSafeString(args[0]));
    case "Number": return box(args.length === 0 ? 0 : toSafeNumber(args[0]));
    case "Boolean": return box(Boolean(args[0]));
    default: return fail(node, ctx, `call to '${name}' is not allowed`);
  }
}

function ask(ctx: EvaluationContext, node: DynCallExpression, actorValueRaw: unknown, instructions: unknown): Box {
  const actor = ordinary(actorValueRaw);
  actorValue(ctx, actor, node);
  const prompt = expectString(ordinary(instructions), node, ctx, "ask instructions");
  const schema = ctx.compiled.schemas.get(node.start) as JsonSchema | undefined;
  const promise = trackTask(ctx, ctx.host.ask(siteFor(ctx, node, "ask"), actor, prompt, schema), node);
  suppressUnobservedRejection(promise);
  return box(promise);
}

async function callBound(
  ctx: EvaluationContext,
  node: DynCallExpression,
  callee: Extract<import("./dynamic-evaluate-internal.ts").Marker, { kind: "bound" }>,
  args: unknown[],
  env: Environment,
): Promise<Box> {
  const name = callee.name;
  if (name === "actor.ask") {
    if (args.length !== 1) return fail(node, ctx, "actor.ask() accepts one instruction string");
    return ask(ctx, node, callee.receiver, args[0]);
  }
  if (name === "files.read" || name === "files.glob") {
    const op = name as "files.read" | "files.glob";
    const result = trackTask(ctx, ctx.host.read(siteFor(ctx, node, "read"), op, args), node);
    suppressUnobservedRejection(result);
    return box(result);
  }
  if (name === "Promise.all") {
    if (args.length !== 1 || !Array.isArray(args[0])) return fail(node, ctx, "Promise.all() accepts one array");
    const inputs = snapshotArray(args[0], ctx, node);
    if (inputs.length > MAX_CONCURRENT_PENDING) return fail(node, ctx, `Promise.all() input limit exceeded (${MAX_CONCURRENT_PENDING})`, "DYNAMIC_BUDGET");
    for (const item of inputs) observeValue(ctx, item);
    const result = trackTask(ctx, Promise.all(inputs.map((item) => awaitValue(item, ctx, node))).then((vals) => vals.map(ordinary)), node);
    suppressUnobservedRejection(result);
    return box(result);
  }
  if (name === "Promise.allSettled") {
    if (args.length !== 1 || !Array.isArray(args[0])) return fail(node, ctx, "Promise.allSettled() accepts one array");
    const inputs = snapshotArray(args[0], ctx, node);
    if (inputs.length > MAX_CONCURRENT_PENDING) return fail(node, ctx, `Promise.allSettled() input limit exceeded (${MAX_CONCURRENT_PENDING})`, "DYNAMIC_BUDGET");
    for (const item of inputs) observeValue(ctx, item);
    const result = trackTask(ctx, (async () => {
      const outcomes = await Promise.allSettled(inputs.map((item) => awaitValue(item, ctx, node)));
      const output: unknown[] = [];
      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") {
          output.push(nullProtoRecord({ status: "fulfilled", value: ordinary(outcome.value) }));
        } else {
          if (isUncatchableError(outcome.reason)) throw outcome.reason;
          output.push(nullProtoRecord({ status: "rejected", reason: sanitizeCaughtError(outcome.reason) }));
        }
      }
      return output;
    })(), node);
    suppressUnobservedRejection(result);
    return box(result);
  }
  if (name === "JSON.parse") {
    if (args.length !== 1 || typeof args[0] !== "string") return fail(node, ctx, "JSON.parse() accepts one string");
    assertStringLimit(args[0], ctx, node);
    return box(sanitizeParsedJson(JSON.parse(args[0]), ctx, node));
  }
  if (name === "JSON.stringify") {
    if (args.length > 1) return fail(node, ctx, "JSON.stringify() accepts one data value");
    const serialized = JSON.stringify(jsonSafeValue(args[0], ctx, node, new WeakSet()));
    return box(typeof serialized === "string" ? assertStringLimit(serialized, ctx, node) : serialized);
  }
  if (name === "Array.isArray") return box(Array.isArray(ordinary(args[0])));
  if (name.startsWith("Object.")) return box(objectCall(name.slice(7), args, node, ctx));
  if (name.startsWith("Math.")) return box(mathCall(name.slice(5), args, node, ctx));
  if (name.startsWith("array.")) return arrayCall(name.slice(6), callee.receiver, args, node, ctx, env, invokeCallable);
  if (name.startsWith("string.")) return box(stringCall(name.slice(7), callee.receiver, args, node, ctx));
  return fail(node, ctx, `call to '${name}' is not allowed`);
}

function expectString(value: unknown, node: DynNode, ctx: EvaluationContext, label: string): string {
  if (typeof value !== "string") return fail(node, ctx, `${label} must be a string`);
  return value;
}

async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(items.length, Math.max(1, limit));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

function runParallel(ctx: EvaluationContext, node: DynCallExpression, args: unknown[], env: Environment): Box {
  if (args.length === 1) {
    if (!Array.isArray(args[0])) return fail(node, ctx, "parallel() with one argument requires an array");
    const entries = snapshotArray(args[0], ctx, node);
    if (entries.length > MAX_CONCURRENT_PENDING) return fail(node, ctx, `parallel() task limit exceeded (${MAX_CONCURRENT_PENDING})`, "DYNAMIC_BUDGET");
    const promise = trackTask(ctx, (async () => {
      if (entries.length > 0 && entries.every(isSafeCallback)) {
        return mapBounded(entries, MAX_PARALLEL_CONCURRENCY, async (cb, idx) => {
          const res = await invokeCallable(ctx, node, cb, [idx], env);
          return ordinary(await awaitValue(res.value, ctx, node));
        });
      }
      return (await Promise.all(entries.map((entry) => awaitValue(entry, ctx, node)))).map(ordinary);
    })(), node);
    suppressUnobservedRejection(promise);
    return box(promise);
  }
  if (args.length !== 2 || !Array.isArray(args[0]) || !isSafeCallback(args[1])) {
    return fail(node, ctx, "parallel() accepts (items, callback) or (tasks)");
  }
  const items = snapshotArray(args[0], ctx, node);
  if (items.length > MAX_CONCURRENT_PENDING) return fail(node, ctx, `parallel() task limit exceeded (${MAX_CONCURRENT_PENDING})`, "DYNAMIC_BUDGET");
  const callback = args[1];
  const promise = trackTask(ctx, mapBounded(items, MAX_PARALLEL_CONCURRENCY, async (item, idx) => {
    const res = await invokeCallable(ctx, node, callback, callbackValues(callback, item, idx, items), env);
    return ordinary(await awaitValue(res.value, ctx, node));
  }), node);
  suppressUnobservedRejection(promise);
  return box(promise);
}

function runPipeline(ctx: EvaluationContext, node: DynCallExpression, args: unknown[], env: Environment): Box {
  if (args.length === 1) {
    if (!Array.isArray(args[0])) return fail(node, ctx, "pipeline() with one argument requires an array");
    const stages = snapshotArray(args[0], ctx, node);
    const promise = trackTask(ctx, (async () => {
      const results: unknown[] = [];
      let prev: unknown;
      for (let idx = 0; idx < stages.length; idx += 1) {
        const stage = stages[idx];
        const value = isSafeCallback(stage) ? (await invokeCallable(ctx, node, stage, [prev, idx], env)).value : stage;
        prev = ordinary(await awaitValue(value, ctx, node));
        results.push(prev);
      }
      return results;
    })(), node);
    suppressUnobservedRejection(promise);
    return box(promise);
  }
  if (args.length === 2 && Array.isArray(args[1]) && !isSafeCallback(args[1])) {
    const stages = snapshotArray(args[1], ctx, node);
    if (!stages.every(isSafeCallback)) return fail(node, ctx, "pipeline(initial, stages) requires callback functions");
    const promise = trackTask(ctx, (async () => {
      let acc = ordinary(await awaitValue(args[0], ctx, node));
      for (let idx = 0; idx < stages.length; idx += 1) {
        const res = await invokeCallable(ctx, node, stages[idx]!, [acc, idx], env);
        acc = ordinary(await awaitValue(res.value, ctx, node));
      }
      return acc;
    })(), node);
    suppressUnobservedRejection(promise);
    return box(promise);
  }
  if (args.length !== 2 || !Array.isArray(args[0]) || !isSafeCallback(args[1])) {
    return fail(node, ctx, "pipeline() accepts (items, callback), (initial, stages), or (stages)");
  }
  const items = snapshotArray(args[0], ctx, node);
  const callback = args[1];
  const promise = trackTask(ctx, (async () => {
    const out: unknown[] = [];
    for (let idx = 0; idx < items.length; idx += 1) {
      const res = await invokeCallable(ctx, node, callback, callbackValues(callback, items[idx], idx, items), env);
      out.push(ordinary(await awaitValue(res.value, ctx, node)));
    }
    return out;
  })(), node);
  suppressUnobservedRejection(promise);
  return box(promise);
}

function suppressUnobservedRejection(promise: Promise<unknown>): void { void promise.catch(() => undefined); }
