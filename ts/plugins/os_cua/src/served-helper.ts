/**
 * A long-lived platform helper: started on first use within a plugin context, it answers one JSON request per
 * stdin line with one JSON line, so its interop layer is prepared once instead of on every action. The rules
 * match `runHelper`: one action at a time, a deadline per request, cancellation or plugin disable ends the
 * process, and once input may have reached the desktop any failure means "outcome unknown". Any fault, and
 * a while without a request, end the process; the next request starts a fresh one. The process belongs to the
 * plugin's scope, so disabling the plugin ends it as well.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { Context } from "@xueness/kernel";
import { helperError, stopError, withHelperLock, type HelperProcess, type HelperRequest } from "./helper.ts";
import { MAX_PNG_BASE64 } from "./tools.ts";

const MAX_LINE = MAX_PNG_BASE64 + 4096;
const IDLE_MS = 5 * 60_000;
type Line = string | null;
interface Served { helper: HelperProcess; child: ChildProcess; buffer: string; lines: Line[]; waiters: ((line: Line) => void)[]; dead: boolean; idle?: NodeJS.Timeout }

const servers = new WeakMap<Context, Served>();

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
    try {
      const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      const killer = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(() => { try { killer.kill(); } catch { /* ignore */ } }, 3_000);
      timer.unref();
      killer.on("error", () => {
        clearTimeout(timer);
        try { child.kill(); } catch { /* ignore */ }
      });
      killer.once("exit", () => {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill(); } catch { /* ignore */ }
        }
      });
      killer.unref();
      return;
    } catch { /* fall through */ }
  }
  try { child.kill(); } catch { /* ignore */ }
}

function stop(server: Served): void {
  clearTimeout(server.idle);
  if (server.dead) return;
  server.dead = true;
  killTree(server.child);
  for (const waiter of server.waiters.splice(0)) waiter(null);
}

/** Immediately stop any running served helper process for this plugin context (e.g. kill switch). */
export function stopServedHelper(ctx: Context): void {
  const server = servers.get(ctx);
  if (server) {
    stop(server);
    servers.delete(ctx);
  }
}

function start(ctx: Context, helper: HelperProcess): Served {
  const child = ctx.spawn(helper.command, [...helper.args, ...(helper.serveArgs ?? [])], { env: helper.env, stdio: ["pipe", "pipe", "ignore"], killGraceMs: 100 });
  const server: Served = { helper, child, buffer: "", lines: [], waiters: [], dead: false };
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

function waitNext(server: Served, timeoutMs: number, enabled: () => boolean, pluginSignal: AbortSignal, signal?: AbortSignal): Promise<Line | "timeout" | "cancelled"> {
  if (signal?.aborted || pluginSignal.aborted || !enabled()) return Promise.resolve("cancelled");
  if (server.lines.length) return Promise.resolve(server.lines.shift()!);
  if (server.dead) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Line | "timeout" | "cancelled"): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener("abort", cancel);
      pluginSignal.removeEventListener("abort", cancel);
      const index = server.waiters.indexOf(onLine);
      if (index >= 0) server.waiters.splice(index, 1);
      resolve(value);
    };
    const onLine = (line: Line): void => finish(line);
    const cancel = (): void => finish("cancelled");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    timer.unref();
    const watch = setInterval(() => { if (!enabled()) cancel(); }, 100);
    watch.unref();
    signal?.addEventListener("abort", cancel, { once: true });
    pluginSignal.addEventListener("abort", cancel, { once: true });
    server.waiters.push(onLine);
  });
}

export async function runServedHelper<T>(ctx: Context, helper: HelperProcess, request: HelperRequest, enabled: () => boolean, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted || ctx.signal.aborted || !enabled()) throw helperError("cancelled", "OS Computer Use is stopped.");
  return withHelperLock(async () => {
    let server = servers.get(ctx);
    clearTimeout(server?.idle);
    if (server && !server.dead && server.helper !== helper) {
      stop(server);
      servers.delete(ctx);
      server = undefined;
    }
    if (!server || server.dead) {
      server = start(ctx, helper);
      servers.set(ctx, server);
      const ready = await waitNext(server, helper.startTimeoutMs ?? 30_000, enabled, ctx.signal, signal);
      if (ready === "cancelled") { stop(server); throw helperError("cancelled", "OS Computer Use was cancelled."); }
      if (ready !== '{"ready":true}') { stop(server); throw helperError("os_cua_unavailable", `Could not start the bundled ${helper.label} helper.`); }
    }
    if (signal?.aborted || ctx.signal.aborted || !enabled()) { stop(server); throw helperError("cancelled", "OS Computer Use was cancelled."); }
    const current = server;
    const replyPromise = waitNext(current, helper.timeoutMs, enabled, ctx.signal, signal);
    current.child.stdin?.write(JSON.stringify(request) + "\n", "utf8");
    const outcome = await replyPromise;
    if (outcome === "cancelled") { stop(current); throw stopError(request, "cancelled", "OS Computer Use was cancelled."); }
    if (outcome === "timeout") { stop(current); throw stopError(request, "os_cua_timeout", `The ${helper.label} helper timed out.`); }
    if (outcome === null) { stop(current); throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper stopped unexpectedly.`); }
    let reply: { ok?: unknown; value?: unknown; code?: unknown; message?: unknown };
    try { reply = JSON.parse(outcome); } catch { stop(current); throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper did not return a settled result.`); }
    current.idle = setTimeout(() => stop(current), helper.idleMs ?? IDLE_MS);
    current.idle.unref();
    if (reply.ok === true && reply.value !== undefined) return reply.value as T;
    if (reply.ok === false && typeof reply.code === "string" && /^os_cua_[a-z_]+$/.test(reply.code) && typeof reply.message === "string") throw helperError(reply.code, reply.message);
    stop(current);
    throw stopError(request, "os_cua_helper_failed", `The ${helper.label} helper did not return a settled result.`);
  });
}
