/**
 * Reusable SHA-256-tracked hot-swap slots and HTTP port wrappers for downloaded
 * optional marketplace plugins.
 *
 * Every load still passes exclusively through `optionalInstalledArtifact` and
 * `loadOptionalModule`; a SHA-256 change closes the old instance and instantiates
 * the newly verified package on next use, while disable/uninstall drops it.
 */
import type { HttpData, HttpQuery, HttpReply } from "./http-router.ts";
import { loadOptionalModule, optionalInstalledArtifact, type OptionalArtifact, type OptionalId } from "./optional-packages.ts";
import type { PluginSwitchBus } from "./switch-bus.ts";

export interface OptionalSlotContext {
  readonly stateDir: string;
  enabled(id: string): boolean;
}

export interface OptionalClosable {
  close?(): void | Promise<void>;
}

export interface OptionalSlotOptions {
  /** Subscribe to plugin/optional changes so disabled or updated packages drop immediately. */
  readonly switchBus?: PluginSwitchBus;
  /** Receives errors thrown by background `drop()` calls triggered during hot-swap or switch events. */
  readonly onError?: (error: unknown) => void;
}

export interface OptionalSlot<T> {
  readonly id: string;
  /** Verified SHA-256 of the currently instantiated package, or null when inactive. */
  readonly sha256: string | null;
  /** Return the live instance for the current verified SHA-256, hot-swapping on update or dropping when disabled. */
  get(): T | null;
  /** Drop the active instance if disabled, uninstalled, or updated to another SHA-256. */
  sync(): Promise<void>;
  /** Unconditionally close and clear the active instance (slot remains usable on re-enable). */
  drop(): Promise<void>;
  /** Detach from any switch bus, close the active instance, and mark the slot closed. */
  close(): Promise<void>;
}

export interface OptionalHttpPort {
  readonly routes: readonly string[];
  owns(method: string, parts: readonly string[]): boolean;
  dispatch(
    method: string,
    parts: readonly string[],
    query: HttpQuery,
    data: HttpData,
  ): HttpReply | Promise<HttpReply>;
  close?(): void | Promise<void>;
}

export type OptionalHttpTarget = OptionalHttpPort | { readonly http: OptionalHttpPort };

export interface OptionalHttpPortOptions {
  /** Optional teardown hook exposed on the returned port (e.g. `() => slot.close()`). */
  readonly close?: () => void | Promise<void>;
}

function activeArtifact(context: OptionalSlotContext, id: string): OptionalArtifact | null {
  let enabled = false;
  try { enabled = context.enabled(id) === true; } catch { enabled = false; }
  return enabled ? optionalInstalledArtifact(context.stateDir, id) : null;
}

/** Active verified SHA-256 for an enabled, intact optional plugin, or null. */
export function optionalActiveSha(context: OptionalSlotContext, id: OptionalId | string): string | null {
  return activeArtifact(context, id)?.sha256 ?? null;
}

/**
 * Create a SHA-256-tracked hot-swap slot backed by `optionalInstalledArtifact` + `loadOptionalModule`.
 * When the installed SHA-256 changes, the previous instance is closed and the new verified module is loaded.
 */
export function createOptionalSlot<TModule, TInstance extends OptionalClosable>(
  context: OptionalSlotContext,
  id: OptionalId | string,
  create: (module: TModule, artifact: OptionalArtifact) => TInstance,
  options: OptionalSlotOptions = {},
): OptionalSlot<TInstance> {
  let instance: TInstance | null = null;
  let sha: string | null = null;
  let closed = false;
  const closing = new Set<Promise<void>>();
  const onError = options.onError ?? (() => {});

  const release = (): Promise<void> => {
    const previous = instance;
    instance = null;
    sha = null;
    if (!previous?.close) return Promise.resolve();
    const pending = Promise.resolve().then(() => previous.close!());
    const tracked = pending.then(
      () => { closing.delete(tracked); },
      () => { closing.delete(tracked); },
    );
    closing.add(tracked);
    return pending;
  };

  const drainClosing = async (): Promise<void> => {
    while (closing.size > 0) await Promise.all([...closing]);
  };

  const drop = async (): Promise<void> => {
    const currentClose = release();
    try {
      await currentClose;
    } finally {
      await drainClosing();
    }
  };

  const sync = async (): Promise<void> => {
    if (instance !== null && optionalActiveSha(context, id) !== sha) await drop();
    else await drainClosing();
  };

  const unsubscribe = options.switchBus?.subscribe(() => sync().catch(onError));

  return {
    id,
    get sha256(): string | null {
      return sha;
    },
    get(): TInstance | null {
      if (closed) return null;
      const artifact = activeArtifact(context, id);
      const current = artifact?.sha256 ?? null;
      if (current !== sha && instance !== null) void release().catch(onError);
      if (!artifact || !current) return null;
      if (instance === null) {
        const mod = loadOptionalModule(context.stateDir, id) as TModule;
        instance = create(mod, artifact);
        sha = current;
      }
      return instance;
    },
    sync,
    drop,
    async close(): Promise<void> {
      closed = true;
      unsubscribe?.();
      await drop();
    },
  };
}

/**
 * Wrap an optional plugin's HTTP port under `/api/<id>/*` with the standard 403 disabled reply
 * whenever the plugin is disabled or not installed.
 */
export function createOptionalHttpPort(
  id: string,
  routes: readonly string[],
  resolve: () => OptionalHttpTarget | null,
  options?: OptionalHttpPortOptions,
): OptionalHttpPort {
  const owns = (_method: string, parts: readonly string[]): boolean => parts[0] === "api" && parts[1] === id;
  return {
    routes,
    owns,
    dispatch(method, parts, query, data) {
      if (!owns(method, parts)) return null;
      const target = resolve();
      if (!target) return [403, { error: `plugin disabled or dependency unavailable: ${id}`, plugin: id }];
      const port = "http" in target ? target.http : target;
      return port.dispatch(method, parts, query, data);
    },
    ...(options?.close ? { close: options.close } : {}),
  };
}
