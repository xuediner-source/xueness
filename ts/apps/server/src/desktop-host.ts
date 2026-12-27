#!/usr/bin/env node
/**
 * Desktop mode (Python `bundled_plugins/desktop/host.py`): the backend Electron starts.
 *
 *   node apps/server/src/desktop-host.ts [--project-root DIR] --data DIR [--assets DIR]
 *
 * `desktop/src/backend.cjs` speaks JSON lines over stdio. This process serves
 * the UI and API on a loopback port behind the desktop token, prints `ready`
 * with that origin, and relays the folder dialog, the permission guide and
 * update actions to Electron through `DesktopBridge`. It stops on `shutdown`,
 * at EOF, or on SIGTERM / SIGINT / SIGHUP; closing the API stops the
 * terminals, workers and MCP servers it started (`release_owned_processes`).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isDict } from "@xueness/contracts";
import { updatePolicy } from "@xueness/plugin-updates";
import { isEntry } from "./entry.ts";
import { createFrontDoor, type FrontDoor } from "./front-door.ts";
import { routeFamilies } from "./manifests.ts";
import { createApplicationApi, type ApplicationApi, type DesktopBridgeLike } from "./application-api.ts";
import type { PhoneDoorHost } from "@xueness/plugin-phone_remote";
import { CliExit, Parser } from "./cli/argparse.ts";

/** The 32-byte hex token `backend.cjs` generates. */
const DESKTOP_TOKEN = /^[0-9a-f]{64}$/;
const MAX_LINE = 65536;
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
type Row = Record<string, unknown>;

/** `DesktopBridge`: the private parent pipe for window-owned dialogs; no renderer-supplied paths. */
export class DesktopBridge implements DesktopBridgeLike {
  readonly #output: Writable;
  readonly #pending = new Map<string, (message: Row) => void>();
  #closed = false;

  constructor(output: Writable) { this.#output = output; }

  send(message: Row): void { this.#output.write(JSON.stringify(message) + "\n"); }

  #ask(build: (id: string) => Row, timeoutSeconds: number, timedOut: string): Promise<Row> {
    if (this.#closed) return Promise.reject(new Error("desktop host disconnected"));
    const id = randomUUID().replaceAll("-", "");
    return new Promise<Row>((answer, fail) => {
      const timer = setTimeout(() => { this.#pending.delete(id); fail(new Error(timedOut)); }, timeoutSeconds * 1000);
      this.#pending.set(id, (reply) => { clearTimeout(timer); this.#pending.delete(id); answer(reply); });
      try { this.send(build(id)); } catch (error) { clearTimeout(timer); this.#pending.delete(id); fail(error); }
    });
  }

  /** `choose_directory`: the chosen path, or null when the dialog was cancelled. */
  async chooseDirectory(initialRoot: string | null): Promise<string | null> {
    const result = await this.#ask((id) => ({ type: "dialog", id, initialRoot }), 600, "desktop directory picker timed out");
    if (result.error) throw new Error("desktop directory picker failed");
    const value = result.path;
    if (value != null && (typeof value !== "string" || [...value].length > 4096)) throw new Error("invalid desktop directory selection");
    return value ?? null;
  }

  /** Fixed feature actions (`update`, `permissions`); the caller validates the reply. */
  request(message: Row, timeoutSeconds = 30): Promise<Row> {
    return this.#ask((id) => ({ ...message, id }), timeoutSeconds, "desktop request timed out");
  }

  receive(message: Row): void {
    const answer = typeof message.id === "string" ? this.#pending.get(message.id) : undefined;
    answer?.(message);
  }

  close(): void {
    this.#closed = true;
    for (const answer of [...this.#pending.values()]) answer({ error: "disconnected" });
  }
}

export interface DesktopHostOptions {
  /** `--data DIR [--assets DIR] [--project-root DIR]`, as `backend.cjs` passes them. */
  argv: readonly string[];
  projectRoot?: string;
  env?: NodeJS.ProcessEnv;
  input?: Readable;
  output?: Writable;
  /** Turn SIGTERM / SIGINT / SIGHUP into the same graceful stop as `shutdown`. */
  forwardSignals?: boolean;
  onListening?: (door: FrontDoor) => void;
}

const expand = (value: string): string => value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : value;

export async function runDesktopHost(options: DesktopHostOptions): Promise<number> {
  const parser = new Parser("xueness-desktop-host");
  parser.add("--data", { required: true }).add("--assets", { default: null }).add("--project-root", { default: null });
  let args: Row;
  try { args = parser.parse(options.argv); } catch (error) { if (error instanceof CliExit) return error.code; throw error; }
  const env = options.env ?? process.env;
  // Popped like host.py: no child process inherits the parent's secret.
  const token = env.XUENESS_DESKTOP_TOKEN ?? "";
  delete env.XUENESS_DESKTOP_TOKEN;
  if (!DESKTOP_TOKEN.test(token)) throw new Error("desktop parent authentication is missing");
  env.XUENESS_DESKTOP_OWNER_PID = String(process.pid);
  const data = resolve(expand(String(args.data)));
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const project = join(data, "workspace");
  mkdirSync(project, { recursive: true });
  const projectRoot = resolve(args.project_root != null ? String(args.project_root) : options.projectRoot ?? DEFAULT_ROOT);
  const assets = args.assets != null ? resolve(String(args.assets)) : join(projectRoot, "webapp", "dist");
  const bridge = new DesktopBridge(options.output ?? process.stdout);
  const stateDir = join(data, "state");
  // The phone remote's LAN door (phone_remote plugin): the same API and CSRF token behind the plugin's own
  // authorizer and certificate, answering the phone UI at `/`. It opens only when the plugin asks.
  const families = routeFamilies(projectRoot);
  let shared: ApplicationApi | null = null;
  const phoneDoor: PhoneDoorHost = {
    async open(config) {
      if (!shared) throw new Error("the desktop host is still starting");
      const door = createFrontDoor({ webappDir: assets, api: shared, families, authorize: config.authorize, tls: config.tls, rootFile: "mobile.html",
        describeBackend: () => ({ managed: true, mode: "phone" }) });
      // XUENESS_PHONE_DOOR_HOST=127.0.0.1 keeps a test instance off the network (and off the OS firewall prompt).
      const host = env.XUENESS_PHONE_DOOR_HOST === "127.0.0.1" ? "127.0.0.1" : "0.0.0.0";
      await new Promise<void>((ready, fail) => { door.once("error", fail); door.listen(config.port, host, () => { door.off("error", fail); ready(); }); });
      door.on("error", () => {});
      return {
        port: (door.address() as AddressInfo).port,
        close: () => new Promise<void>((done) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; done(); } };
          try { door.close(() => finish()); } catch { finish(); }
          door.closeAllConnections();
          const fallback = setTimeout(finish, 1000);
          fallback.unref();
        }),
      };
    },
  };
  const api = await createApplicationApi({ projectRoot, projectDir: project, stateDir, webRuns: join(data, "runs"),
    desktopToken: token, desktopBridge: bridge, phoneDoor, webappDir: assets, allowReal: (env.XUENESS_ALLOW_REAL ?? "1") === "1", env });
  shared = api;
  await api.syncPhoneRemote?.();
  const door = createFrontDoor({ webappDir: assets, desktopToken: token, families, api,
    describeBackend: () => ({ managed: true, mode: "desktop" }) });
  try {
    await new Promise<void>((ready, fail) => {
      const onError = (error: Error): void => { fail(error); };
      door.once("error", onError);
      door.listen(0, "127.0.0.1", () => { door.off("error", onError); ready(); });
    });
  } catch (error) {
    door.close();
    await api.close().catch(() => {});
    throw error;
  }
  const origin = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
  const previousEnvOrigin = env !== process.env ? env.XUENESS_BACKEND_ORIGIN : undefined;
  env.XUENESS_BACKEND_ORIGIN = origin;
  options.onListening?.(door);
  bridge.send({ type: "ready", url: origin, instance: randomBytes(16).toString("hex") });
  // Electron keeps updates off until told otherwise; plugin switches and the
  // auto-download setting change without a hook, so the policy is re-read.
  let sentPolicy = "";
  const syncPolicy = (): void => {
    try {
      const policy = JSON.stringify({ type: "update-policy", ...updatePolicy(stateDir, api.enabled) });
      if (policy !== sentPolicy) { bridge.send(JSON.parse(policy) as Row); sentPolicy = policy; }
    } catch { /* settings unreadable or the pipe closing: the next tick retries */ }
  };
  syncPolicy();
  const policyTimer = setInterval(syncPolicy, 1000);
  policyTimer.unref();
  await new Promise<void>((stopped) => {
    const lines = createInterface({ input: options.input ?? process.stdin, crlfDelay: Infinity });
    let done = false;
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    const stop = (): void => {
      if (done) return;
      done = true;
      if (options.forwardSignals) for (const signal of signals) process.off(signal, stop);
      lines.close();
      stopped();
    };
    lines.on("line", (line) => {
      if (line.length > MAX_LINE) return stop();
      let message: unknown;
      try { message = JSON.parse(line); } catch { return; }
      if (!isDict(message)) return;
      if (message.type === "shutdown") return stop();
      if (message.type === "computer-control-stop") { void api.stopComputerControl?.(message.sessionId).catch(() => {}); return; }
      if (message.type === "computer-control-answer") { api.answerComputerControl?.(message.sessionId, message.question, message.yes); return; }
      bridge.receive(message);
    });
    lines.once("close", stop);
    if (options.forwardSignals) for (const signal of signals) process.once(signal, stop);
  });
  clearInterval(policyTimer);
  bridge.close();
  door.closeAllConnections();
  await new Promise<void>((done) => door.close(() => done()));
  if (env !== process.env && env.XUENESS_BACKEND_ORIGIN === origin) {
    if (previousEnvOrigin === undefined) delete env.XUENESS_BACKEND_ORIGIN;
    else env.XUENESS_BACKEND_ORIGIN = previousEnvOrigin;
  }
  // Plugin cleanup may wait on unref'd timers; keep the loop alive until it is done.
  const hold = setInterval(() => {}, 1000);
  try { await api.close().catch(() => {}); } finally { clearInterval(hold); }
  return 0;
}

if (isEntry(import.meta.url)) {
  // Source checkouts may run this host on Electron's own Node. Children must
  // not inherit that switch, or Electron apps launched by tools start as Node;
  // workers that need it set it explicitly.
  delete process.env.ELECTRON_RUN_AS_NODE;
  runDesktopHost({ argv: process.argv.slice(2), forwardSignals: true }).then((code) => process.exit(code), (error: unknown) => {
    process.stderr.write(`desktop host: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
