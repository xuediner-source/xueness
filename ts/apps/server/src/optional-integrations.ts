/** Wiring for the host's reviewed optional ports. No implementation is shipped here. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { loadOptionalModule, optionalInstalled, optionalInstalledArtifact } from "@xueness/kernel";
import type { AgentExtension, AgentProvider, ModelRequest } from "@xueness/agent";
import type { ChatProvider } from "@xueness/providers";
import type { ExternalProfiles } from "@xueness/plugin-providers";

// The plugins' code lives in the xueness-marketplace repository and arrives as a downloaded, pinned package.
// These are the entry points the host calls, written out here because the source is not in this repository.
type OptionalContext = { stateDir: string; enabled(id: string): boolean; env: NodeJS.ProcessEnv };
type AccountPlugin = { http: HttpPort; profiles: ExternalProfiles; close?(): void | Promise<void> };
/** The magpie package wraps the unmodified magpie program; its adapter owns the process and the account view. */
type MagpieModule = {
  createMagpie(options: { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }): AccountPlugin;
};
type MonitorModule = {
  createModelMonitorHttp(options: OptionalContext): HttpPort;
  observeProvider(provider: ChatProvider, options: { stateDir: string; sessionId: string; providerId: unknown; enabled(): boolean }): ChatProvider;
};
type TavernModule = {
  createTavernHttp(options: OptionalContext): HttpPort;
  /** Tavern 2+: rebuild a request for a session the Tavern started (roleplay mode). Absent in older packages. */
  prepareRoleplayRequest?(options: { stateDir: string }, session: Record<string, unknown>, request: ModelRequest, view: { lightweight: boolean }): ModelRequest;
  /** Tavern 2.1+: who speaks in a roleplay chat and its opening line, for the conversation view. Absent in older packages. */
  roleplayPresentation?(options: { stateDir: string }, session: Record<string, unknown>): unknown;
  /** Tavern 2.4+: after a reply, the next background update of the chat's story memory, or null. Absent in older packages. */
  roleplayMemoryJob?(options: { stateDir: string }, session: Record<string, unknown>): { prompt: Record<string, unknown>[]; maxOutputTokens: number; apply(text: string | null): boolean } | null;
};
/** A bounded, tool-free text request with a finished run's own model (`requestAuxiliaryText`); null on failure. */
export type BackgroundText = (provider: AgentProvider, prompt: Record<string, unknown>[], signal: AbortSignal, maxOutputTokens: number) => Promise<string | null>;

type Context = { stateDir: string; enabled(id: string): boolean; env: NodeJS.ProcessEnv };
type Reply = [number, unknown] | null;
type HttpPort = { routes: readonly string[]; owns(method: string, parts: readonly string[]): boolean; dispatch(method: string, parts: readonly string[], query: Record<string, string[]>, data: Record<string, unknown>): Reply | Promise<Reply> };

const shaCache = new Map<string, { sig: string; at: number; sha: string | null }>();
const SHA_CACHE_TTL_MS = 1000;
function fileSig(path: string): string {
  try { const s = lstatSync(path, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "err"; }
}
/** The installed package in use for a plugin (its SHA-256), or null while it is off or not installed. */
function installedSha(o: Context, id: string, bypassCache = false): string | null {
  if (!o.enabled(id)) return null;
  const base = join(o.stateDir, "optional-plugins");
  const sig = `${fileSig(join(base, id))}|${fileSig(join(base, id, "active.json"))}|${fileSig(join(base, "index.json"))}`;
  const key = `${o.stateDir}\0${id}`, now = Date.now(), cached = shaCache.get(key);
  if (!bypassCache && cached && cached.sig === sig && now - cached.at < SHA_CACHE_TTL_MS) return cached.sha;
  const sha = optionalInstalledArtifact(o.stateDir, id)?.sha256 ?? null;
  if (shaCache.size >= 128) shaCache.clear();
  shaCache.set(key, { sig, at: now, sha });
  return sha;
}

/** One instance per installed package: an update (another SHA-256) closes the old instance before starting the new code. */
function slot<T extends { close?(): void | Promise<void> }>(o: Context, id: string, create: () => T) {
  let instance: T | null = null, sha: string | null = null;
  let dropping: Promise<void> | null = null;
  const drop = async (): Promise<void> => {
    if (dropping) await dropping;
    const previous = instance; instance = null; sha = null;
    if (!previous) return;
    const task = Promise.resolve(previous.close?.()).catch(() => undefined).finally(() => { if (dropping === task) dropping = null; });
    dropping = task;
    await task;
  };
  return {
    get(): T | null {
      const current = installedSha(o, id);
      if (current !== sha && instance) void drop();
      if (!current || dropping) return null;
      if (!instance) { instance = create(); sha = current; }
      return instance;
    },
    async getAsync(): Promise<T | null> {
      const current = installedSha(o, id);
      if (current !== sha && instance) await drop();
      if (dropping) await dropping;
      const latest = installedSha(o, id);
      if (!latest) return null;
      if (!instance) { instance = create(); sha = latest; }
      return instance;
    },
    async sync() { if (installedSha(o, id, true) !== sha) await drop(); },
    drop,
  };
}

function httpPort(o: Context, id: string, routes: readonly string[], get: () => { http: HttpPort } | null | Promise<{ http: HttpPort } | null>): HttpPort {
  return {
    routes,
    owns: (_method, parts) => parts[0] === "api" && parts[1] === id,
    async dispatch(method, parts, query, data) {
      const implementation = await get();
      return implementation ? implementation.http.dispatch(method, parts, query, data)
        : [403, { error: `plugin disabled or dependency unavailable: ${id}`, plugin: id }];
    },
  };
}

/** Routes the magpie package answers; documented here for the route catalog. */
const MAGPIE_ROUTES = [
  "GET /api/magpie/status", "POST /api/magpie/start", "POST /api/magpie/stop", "POST /api/magpie/restart", "POST /api/magpie/settings",
  "GET /api/magpie/console", "GET /api/magpie/overview", "GET /api/magpie/providers", "GET /api/magpie/presets", "POST /api/magpie/providers",
  "POST /api/magpie/providers/:id/:action", "POST /api/magpie/providers/:id/keys", "DELETE /api/magpie/providers/:id/keys/:keyId",
  "GET /api/magpie/accounts", "POST /api/magpie/accounts/:id/:action", "GET /api/magpie/signin/agents", "POST /api/magpie/signin",
  "GET /api/magpie/signin/:id", "POST /api/magpie/signin/:id/cancel", "POST /api/magpie/signin/:id/callback", "GET /api/magpie/quotas",
  "GET /api/magpie/groups", "POST /api/magpie/groups", "POST /api/magpie/groups/:id", "DELETE /api/magpie/groups/:id",
  "GET /api/magpie/models", "GET /api/magpie/usage",
] as const;

/**
 * Account-backed models come from the downloadable magpie gateway (it replaced the Subscription Center and the
 * WorkBuddy pool, owner decision 2026-11-22). The slot drops the adapter, which stops the magpie process, as
 * soon as the plugin is disabled or removed.
 */
export function createOptionalAccounts(o: Context) {
  const magpie = slot(o, "magpie", () => (loadOptionalModule(o.stateDir, "magpie") as MagpieModule).createMagpie({
    stateDir: o.stateDir, enabled: () => o.enabled("magpie"), installed: () => optionalInstalled(o.stateDir, "magpie"), env: o.env,
  }));
  const handlers = [httpPort(o, "magpie", MAGPIE_ROUTES, magpie.getAsync)];
  const profiles: ExternalProfiles = {
    list: () => magpie.get()?.profiles.list() ?? [],
    record: id => magpie.get()?.profiles.record(id) ?? null,
    resolve: (record, selection) => {
      const owner = magpie.get();
      if (!owner) throw new Error("Optional provider plugin is unavailable");
      return owner.profiles.resolve(record, selection);
    },
    supplier: record => magpie.get()?.profiles.supplier(record) ?? null,
  };
  const watcher = setInterval(() => { void magpie.sync().catch(() => undefined); }, 5000); watcher.unref();
  return {
    handlers, profiles, sync: magpie.sync,
    /** magpie identifies sessions itself; nothing to bind. */
    bindSession(_provider: ChatProvider, _sid: string) {},
    async close(): Promise<void> { clearInterval(watcher); await magpie.drop(); },
  };
}

export function createOptionalMonitor(o: Context): HttpPort {
  let implementation: HttpPort | null = null, sha: string | null = null;
  return httpPort(o, "model_monitor", ["GET /api/model_monitor", "POST /api/model_monitor/clear"], () => {
    const current = installedSha(o, "model_monitor");
    if (!current) { implementation = null; return null; }
    if (!implementation || sha !== current) { implementation = (loadOptionalModule(o.stateDir, "model_monitor") as MonitorModule).createModelMonitorHttp(o); sha = current; }
    return { http: implementation };
  });
}

export function createOptionalTavern(o: Context): HttpPort {
  let implementation: HttpPort | null = null, sha: string | null = null;
  // The Tavern package owns everything under /api/tavern; the list documents its families for the route catalog.
  return httpPort(o, "tavern", ["GET /api/tavern", "POST /api/tavern/:kind", "POST /api/tavern/:kind/:id", "POST /api/tavern/:kind/:id/:action", "DELETE /api/tavern/:kind/:id"], () => {
    const current = installedSha(o, "tavern");
    if (!current) { implementation = null; return null; }
    // After an update the new package's code answers from the next request on.
    if (!implementation || sha !== current) { implementation = (loadOptionalModule(o.stateDir, "tavern") as TavernModule).createTavernHttp(o); sha = current; }
    return { http: implementation };
  });
}

/**
 * Roleplay mode: a session the Tavern started carries `plugin_refs.tavern` (its playthrough id). For those
 * sessions only, the downloaded Tavern package rebuilds each model request (character, persona, world
 * information, author's note). Every other session, and every session while Tavern is off or not
 * downloaded, is left untouched; the extension's id makes the driver skip it while the plugin is not effective.
 *
 * Two hooks, one per prompt path: in lightweight mode the request is rebuilt before the lightweight view is
 * built from it (the view then uses the roleplay system prompt and keeps its own history budget); otherwise
 * it is rebuilt after the standard prompt view, which would replace the system prompt.
 *
 * After a finished reply, `afterRun` lets the package keep the chat's story memory (Tavern 2.4+): the package
 * says what to ask, the host asks the chat's own model in the background (never on the reply's path), one
 * request at a time per chat, and hands the answer back. Without `text` (no real model calls) nothing is asked.
 */
export function createOptionalTavernRoleplay(o: Context & { text?: BackgroundText }): { beforeViews: AgentExtension; afterViews: AgentExtension; presentation(session: Record<string, unknown>): unknown; afterRun(session: Record<string, unknown>, provider: AgentProvider): void; close(): void } {
  const shutdown = new AbortController(), working = new Set<string>();
  const active = (): boolean => !shutdown.signal.aborted && o.enabled("tavern") && optionalInstalled(o.stateDir, "tavern");
  const afterRun = (session: Record<string, unknown>, provider: AgentProvider): void => {
    const refs = session.plugin_refs, sid = typeof session.id === "string" ? session.id : "";
    if (!o.text || !sid || working.has(sid) || !refs || typeof refs !== "object" || typeof (refs as Record<string, unknown>).tavern !== "string" || !active()) return;
    const module = loadOptionalModule(o.stateDir, "tavern") as TavernModule;
    if (typeof module.roleplayMemoryJob !== "function") return;
    working.add(sid);
    void (async () => {
      // A long chat whose memory was just switched on catches up a batch at a time.
      for (let round = 0; round < 8 && active(); round += 1) {
        const job = module.roleplayMemoryJob!({ stateDir: o.stateDir }, session);
        if (!job) break;
        const answer = await o.text!(provider, job.prompt, shutdown.signal, job.maxOutputTokens).catch(() => null);
        if (!active() || !job.apply(answer)) break;
      }
    })().catch(() => undefined).finally(() => working.delete(sid));
  };
  /** The conversation view's names, pictures and opening line for a Tavern session; null for every other session. */
  const presentation = (session: Record<string, unknown>): unknown => {
    const refs = session.plugin_refs;
    if (!refs || typeof refs !== "object" || typeof (refs as Record<string, unknown>).tavern !== "string") return null;
    if (!o.enabled("tavern") || !optionalInstalled(o.stateDir, "tavern")) return null;
    const module = loadOptionalModule(o.stateDir, "tavern") as TavernModule;
    return typeof module.roleplayPresentation === "function" ? module.roleplayPresentation({ stateDir: o.stateDir }, session) : null;
  };
  const hook = (lightweightPath: boolean): AgentExtension => ({
    id: "tavern",
    prepareRequest(context, request) {
      const refs = context.session.plugin_refs;
      if (!refs || typeof refs !== "object" || typeof (refs as Record<string, unknown>).tavern !== "string") return request;
      const lightweight = (context.session.runtime_profile ?? context.provider.runtimeProfile) === "lightweight";
      if (lightweight !== lightweightPath || !o.enabled("tavern") || !optionalInstalled(o.stateDir, "tavern")) return request;
      const module = loadOptionalModule(o.stateDir, "tavern") as TavernModule;
      if (typeof module.prepareRoleplayRequest !== "function") return request;
      if (!["manual", "generated"].includes(String(context.session.title_source ?? "")) && (!context.session.title || context.session.title === context.session.task)) {
        const shown = presentation(context.session as Record<string, unknown>) as { assistant?: { name?: unknown } } | null;
        if (shown && typeof shown.assistant?.name === "string" && shown.assistant.name.trim()) {
          context.session.title = shown.assistant.name.trim();
        }
      }
      return module.prepareRoleplayRequest({ stateDir: o.stateDir }, context.session as Record<string, unknown>, request, { lightweight });
    },
  });
  return { beforeViews: hook(true), afterViews: hook(false), presentation, afterRun, close: () => shutdown.abort() };
}

export function observeOptionalProvider(o: Context, provider: ChatProvider, sessionId: string, providerId: unknown): ChatProvider {
  if (!o.enabled("model_monitor") || !optionalInstalled(o.stateDir, "model_monitor")) return provider;
  const monitor = loadOptionalModule(o.stateDir, "model_monitor") as MonitorModule;
  return monitor.observeProvider(provider, { stateDir: o.stateDir, sessionId, providerId, enabled: () => o.enabled("model_monitor") });
}
