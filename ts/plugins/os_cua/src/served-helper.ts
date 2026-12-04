/**
 * A long-lived platform helper: started on first use within a plugin context, it answers one JSON request per
 * stdin line with one JSON line, so its interop layer is prepared once instead of on every action. The rules
 * match `runHelper`: one action at a time, a deadline per request, cancellation or plugin disable ends the
 * process, and once input may have reached the desktop any failure means "outcome unknown". Any fault, and
 * five idle minutes, end the process; the next request starts a fresh one. The process belongs to the
 * plugin's scope, so disabling the plugin ends it as well.
 */
import type { ChildProcess } from "node:child_process";
import type { Context } from "@xueness/kernel";
import { helperError, stopError, type HelperProcess, type HelperRequest } from "./helper.ts";
import { MAX_PNG_BASE64 } from "./tools.ts";

const MAX_LINE = MAX_PNG_BASE64 + 4096;
const IDLE_MS = 5 * 60_000;
type Line = string | null;
interface Served { child: ChildProcess; buffer: string; lines: Line[]; waiters: ((line: Line) => void)[]; dead: boolean; idle?: NodeJS.Timeout }

const servers = new WeakMap<Context, Served>();
let busy = false;

function stop(server: Served): void {
  clearTimeout(server.idle);
  if (server.dead) return;
  server.dead = true;
  server.child.kill();
  for (const waiter of server.waiters.splice(0)) waiter(null);
}

function start(ctx: Context, helper: HelperProcess): Served {
  const child = ctx.spawn(helper.command, [...helper.args, ...(helper.serveArgs ?? [])], { env: helper.env, stdio: ["pipe", "pipe", "ignore"], killGraceMs: 100 });
  const server: Served = { child, buffer: "", lines: [], waiters: [], dead: false };
  const push = (line: Line): void => { const waiter = server.waiters.shift(); if (waiter) waiter(line); else server.lines.push(line); };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    server.buffer += chunk;
    for (let at = server.buffer.indexOf("\n"); at >= 0; at = server.buffer.indexOf("\n")) {
      const line = server.buffer.slice(0, at).replace(/\r$/, "").replace(/^﻿/, "");
      server.buffer = server.buffer.slice(at + 1);
      if (line.trim()) push(line);
    }
    if (server.buffer.length > MAX_LINE) stop(server);
  });
  const ended = (): void => { if (server.dead) return; server.dead = true; clearTimeout(server.idle); for (const waiter of server.waiters.splice(0)) waiter(null); };
  child.once("exit", ended);
  child.once("error", ended);
  child.stdin?.on("error", ended);
  return server;
}

function next(server: Served, timeoutMs: number): Promise<Line | "timeout"> {
  if (server.lines.length) return Promise.resolve(server.lines.shift()!);
  if (server.dead) return Promise.resolve(null);
  return new Promise((done) => {
    const waiter = (line: Line): void => { clearTimeout(timer); done(line); };
    const timer = setTimeout(() => { const index = server.waiters.indexOf(waiter); if (index >= 0) server.waiters.splice(index, 1); done("timeout"); }, timeoutMs);
    server.waiters.push(waiter);
  });
}

export async function runServedHelper<T>(ctx: Context, helper: HelperProcess, request: HelperRequest, enabled: () => boolean, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted || ctx.signal.aborted || !enabled()) throw helperError("cancelled", "OS Computer Use is stopped.");
  if (busy) throw helperError("os_cua_busy", "Another OS Computer Use action is running. Observe the window before retrying.");
  busy = true;
  try {
    let server = servers.get(ctx);
    clearTimeout(server?.idle);
    if (!server || server.dead) {
      server = start(ctx, helper);
      servers.set(ctx, server);
      const ready = await next(server, helper.startTimeoutMs ?? 30_000);
      if (ready !== '{"ready":true}') { stop(server); throw helperError("os_cua_unavailable", `Could not start the bundled ${helper.label} helper.`); }
    }
    const current = server;
    const outcome = await new Promise<Line | "timeout" | "cancelled">((resolve) => {
      // Whichever comes first (the reply, the deadline, cancellation, plugin disable) settles it once.
      let settled = false;
      const finish = (value: Line | "timeout" | "cancelled"): void => {
        if (settled) return;
        settled = true;
        clearInterval(watch);
        signal?.removeEventListener("abort", cancel);
        ctx.signal.removeEventListener("abort", cancel);
        resolve(value);
      };
      const cancel = (): void => finish("cancelled");
      const watch = setInterval(() => { if (!enabled()) cancel(); }, 100);
      watch.unref();
      signal?.addEventListener("abort", cancel, { once: true });
      ctx.signal.addEventListener("abort", cancel, { once: true });
      next(current, helper.timeoutMs).then(finish, () => finish(null));
      current.child.stdin?.write(JSON.stringify(request) + "\n", "utf8");
    });
    if (outcome === "cancelled") { stop(current); throw stopError(request, "cancelled", "OS Computer Use was cancelled."); }
    if (outcome === "timeout") { stop(current); throw stopError(request, "os_cua_timeout", `The ${helper.label} helper timed out.`); }
    if (outcome === null) { stop(current); throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper stopped unexpectedly.`); }
    let reply: { ok?: unknown; value?: unknown; code?: unknown; message?: unknown };
    try { reply = JSON.parse(outcome); } catch { stop(current); throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper did not return a settled result.`); }
    current.idle = setTimeout(() => stop(current), IDLE_MS);
    current.idle.unref();
    if (reply.ok === true && reply.value !== undefined) return reply.value as T;
    if (reply.ok === false && typeof reply.code === "string" && /^os_cua_[a-z_]+$/.test(reply.code) && typeof reply.message === "string") throw helperError(reply.code, reply.message);
    stop(current);
    throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper did not return a settled result.`);
  } finally {
    busy = false;
  }
}
