/**
 * The browser plugin on TS: 24 gated browser tools over one persistent multi-tab
 * Playwright worker per state directory (`bridge.mjs`), plus live viewport
 * frames, interactive takeover, diagnostics, Chrome import, and runtime policy.
 * Disabling the plugin or closing the host stops the worker.
 */
import { definePlugin, type BundledPlugin, type Context } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };
import { browserTools } from "./tools.ts";
import { shutdown, workerFor, type StartOptions } from "./registry.ts";
import type { WorkerSpawn } from "./worker.ts";

export { formatFind, formatSnapshot, MAX_AFTER_ACTION_CHARS, MAX_SNAPSHOT_CHARS, MAX_SNAPSHOT_DEPTH, MAX_SNAPSHOT_NAME, MAX_SNAPSHOT_NODES, MAX_SNAPSHOT_SCAN } from "./snapshot.ts";
export { ACTIONS, CHANGES, MAX_SCREENSHOT_PNG, MUTATING, NOTICE as BROWSER_UNTRUSTED_NOTICE, WORKER_ACTION, b64Valid, browserSubject, browserTools, checkArguments, checkUploadPaths, modelText, schemaOf, shapeResult, toolDescription, workerCommand as browserWorkerCommand, type BrowserAction } from "./tools.ts";
export { DEFAULT_BROWSER_POLICY, normalizeBrowserPolicy, policyToEnv, readBrowserPolicy, writeBrowserPolicy, type BrowserRuntimePolicy } from "./policy.ts";
export { allowedBrowserUrlShape, isLocalhostName, publicHttpsShape } from "./url.ts";
export { BrowserWorker, BRIDGE, managedProfile, prepareProfile, reapChildProcessTree, workerCommand, workerEnvironment, MAX_REQUEST, MAX_RESPONSE, type BrowserDriver, type WorkerSpawn } from "./worker.ts";
export { createIabClient, iabConfigFromEnv, type IabClient, type IabConfig, type IabHttpResponse } from "./iab-client.ts";
export { IabBrowserWorker } from "./iab-worker.ts";
export { currentWorker, heldElsewhere, liveWorker, shutdown as shutdownBrowser, withBrowserLock, workerFor } from "./registry.ts";
export { createBrowserHttp, ownsBrowserRoute, type BrowserHttp, type BrowserHttpOptions, type BrowserReply } from "./http-api.ts";

export interface BrowserOptions extends StartOptions {
  stateDir: string;
  /** Tests replace the scoped spawn; production uses the plugin's own `ctx.spawn`. */
  spawn?: WorkerSpawn;
}

/** A worker scope per process tree: the scope's end kills the whole group. */
function scopedSpawn(ctx: Context): WorkerSpawn {
  return (file, args, options) => {
    const scope = ctx.fork("browser-worker");
    try {
      const child = scope.spawn(file, args, { ...options, stdio: ["pipe", "pipe", "ignore"], killGraceMs: 1000 });
      return { child, release: () => scope.dispose() };
    } catch (error) { void scope.dispose(); throw error; }
  };
}

export function createBrowser(options: BrowserOptions): BundledPlugin {
  return { manifest, plugin: definePlugin({ name: "browser", apply(ctx) {
    const spawn = options.spawn ?? scopedSpawn(ctx);
    for (const tool of browserTools({
      stateDir: options.stateDir,
      worker: (root) => workerFor(options.stateDir, root, spawn, options),
    })) ctx.tool(tool);
    // `activate`: disabling the feature stops the state directory's worker.
    ctx.effect(() => () => shutdown(options.stateDir));
  } }) };
}

export const browser = createBrowser({ stateDir: "." });

