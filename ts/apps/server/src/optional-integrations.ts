/** Wiring for the host's reviewed optional ports. No implementation is shipped here. */
import { createOptionalHttpPort, createOptionalSlot, loadOptionalModule, optionalInstalled, type HttpReply, type OptionalAgentTool, type OptionalHttpPort, type PluginSwitchBus } from "@xueness/kernel";
import type { AgentExtension, AgentProvider, ModelRequest } from "@xueness/agent";
import type { ChatProvider } from "@xueness/providers";
import { gatewayStates, GatewayUse, type ExternalProfiles } from "@xueness/plugin-providers";

// The plugins' code lives in the xueness-marketplace repository and arrives as a downloaded, pinned package.
// These are the entry points the host calls, written out here because the source is not in this repository.
type OptionalContext = { stateDir: string; enabled(id: string): boolean; env: NodeJS.ProcessEnv };
type AccountPlugin = { http: HttpPort; profiles: ExternalProfiles; close?(): void | Promise<void> };
/** The magpie package wraps the unmodified magpie program; its adapter owns the process and the account view. */
type MagpieModule = {
  createMagpie(options: { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }): AccountPlugin;
};
/**
 * The colab package talks to Google Colab directly (no Colab CLI); its models reach the host through loopback SSH
 * tunnels it owns. `createAgentTools` (Colab 2+) offers the agent tools that `optionalAgentTools` registers; it shares
 * one service per state directory with `createColab`. Absent in older packages.
 */
type ColabModule = {
  createColab(options: { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }): AccountPlugin;
  createAgentTools?(options: { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }): OptionalAgentTool[];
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

type Context = OptionalContext & { switchBus?: PluginSwitchBus };
type HttpPort = { routes: readonly string[]; owns(method: string, parts: readonly string[]): boolean; dispatch(method: string, parts: readonly string[], query: Record<string, string[]>, data: Record<string, unknown>): HttpReply | Promise<HttpReply>; close?(): void | Promise<void> };

const optionalContext = (o: Context): OptionalContext => ({ stateDir: o.stateDir, enabled: o.enabled, env: o.env });
const slotOptions = (o: Context) => ({ ...(o.switchBus ? { switchBus: o.switchBus } : {}), onError: () => undefined });

/** Routes the magpie package answers; documented here for the route catalog. */
export const MAGPIE_ROUTES = [
  "GET /api/magpie/status", "POST /api/magpie/start", "POST /api/magpie/stop", "POST /api/magpie/restart", "POST /api/magpie/settings",
  "GET /api/magpie/console", "GET /api/magpie/overview", "GET /api/magpie/providers", "GET /api/magpie/presets", "POST /api/magpie/providers",
  "POST /api/magpie/providers/:id/:action", "POST /api/magpie/providers/:id/keys", "DELETE /api/magpie/providers/:id/keys/:keyId",
  "GET /api/magpie/accounts", "POST /api/magpie/accounts/:id/:action", "GET /api/magpie/signin/agents", "POST /api/magpie/signin",
  "GET /api/magpie/signin/:id", "POST /api/magpie/signin/:id/cancel", "POST /api/magpie/signin/:id/callback", "GET /api/magpie/quotas",
  "GET /api/magpie/groups", "POST /api/magpie/groups", "POST /api/magpie/groups/:id", "DELETE /api/magpie/groups/:id",
  "GET /api/magpie/models", "GET /api/magpie/usage", "GET /api/magpie/flights",
] as const;

/** Routes the colab package answers; documented here for the route catalog. */
export const COLAB_ROUTES = [
  "GET /api/colab/status", "POST /api/colab/settings", "POST /api/colab/auth/start", "POST /api/colab/auth/submit",
  "POST /api/colab/auth/cancel", "POST /api/colab/logout", "GET /api/colab/sessions", "POST /api/colab/sessions",
  "DELETE /api/colab/sessions/:name", "GET /api/colab/presets", "POST /api/colab/deploy", "GET /api/colab/jobs/:id",
  "POST /api/colab/deployments/:id/reconnect", "POST /api/colab/deployments/:id/probe", "DELETE /api/colab/deployments/:id",
] as const;

const MONITOR_ROUTES = ["GET /api/model_monitor", "POST /api/model_monitor/clear"] as const;
// The Tavern package owns everything under /api/tavern; the list documents its families for the route catalog.
const TAVERN_ROUTES = ["GET /api/tavern", "POST /api/tavern/:kind", "POST /api/tavern/:kind/:id", "POST /api/tavern/:kind/:id/:action", "DELETE /api/tavern/:kind/:id"] as const;

/**
 * Account-backed models come from the downloadable magpie gateway (it replaced the Subscription Center and the
 * WorkBuddy pool, owner decision 2026-11-22) and from the downloadable Google Colab plugin (its deployments,
 * `subscriptionId: "colab"`, profile ids `colab.<deployment>`). Each slot drops its adapter, which stops the
 * magpie process or closes every Colab tunnel, as soon as that plugin is disabled or removed.
 */
export function createOptionalAccounts(o: Context) {
  const account = (id: "magpie" | "colab", create: (options: { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }) => AccountPlugin) => create({
    stateDir: o.stateDir,
    enabled: () => o.enabled(id),
    installed: () => optionalInstalled(o.stateDir, id),
    env: o.env,
  });
  const magpie = createOptionalSlot<MagpieModule, AccountPlugin>(o, "magpie", (mod) => account("magpie", mod.createMagpie), slotOptions(o));
  const colab = createOptionalSlot<ColabModule, AccountPlugin>(o, "colab", (mod) => account("colab", mod.createColab), slotOptions(o));
  const handlers = [
    createOptionalHttpPort("magpie", MAGPIE_ROUTES, () => magpie.get()),
    createOptionalHttpPort("colab", COLAB_ROUTES, () => colab.get()),
  ];
  // Everything that asks a model through a gateway gets its provider from `resolve` below.
  const use = new GatewayUse();
  const probe = (id: "magpie" | "colab", owner: () => AccountPlugin | null) => async (): Promise<Record<string, unknown> | null> => {
    const [status, body] = await owner()?.http.dispatch("GET", ["api", id, "status"], {}, {}) ?? [404, null];
    return status === 200 && typeof body === "object" ? body as Record<string, unknown> : null;
  };
  const owners = (): AccountPlugin[] => [magpie.get(), colab.get()].filter((owner): owner is AccountPlugin => owner !== null);
  const ownerOf = (record: Record<string, unknown>): AccountPlugin | null => record.subscriptionId === "colab" ? colab.get() : magpie.get();
  const profiles: ExternalProfiles = {
    list: () => owners().flatMap(owner => owner.profiles.list()),
    record: id => owners().map(owner => owner.profiles.record(id)).find(found => found !== null) ?? null,
    resolve: (record, selection) => {
      const owner = ownerOf(record);
      if (!owner) throw new Error("Optional provider plugin is unavailable");
      return use.watch(record.subscriptionId === "colab" ? "colab" : "magpie", owner.profiles.resolve(record, selection));
    },
    supplier: record => ownerOf(record)?.profiles.supplier(record) ?? null,
    async prepare(record) {
      const owner = ownerOf(record);
      if (!owner) throw new Error("Optional provider plugin is unavailable");
      if (owner.profiles.prepare) { await owner.profiles.prepare(record); return; }
      // Magpie 1.2 and older have no `prepare`; their start route waits until the gateway answers.
      if (record.subscriptionId !== "magpie") return;
      const [status, body] = await owner.http.dispatch("POST", ["api", "magpie", "start"], {}, {}) as [number, Record<string, unknown>];
      if (status !== 200) throw new Error(typeof body?.error === "string" ? body.error : "magpie did not start");
    },
  };
  const sync = async (): Promise<void> => { await Promise.all([magpie.sync(), colab.sync()]); };
  const watcher = o.switchBus ? null : setInterval(() => { void sync().catch(() => undefined); }, 5000);
  watcher?.unref();
  return {
    handlers, profiles, sync,
    /** Magpie as it is now, and what goes through it; nothing while it is off or not installed. */
    gateways: gatewayStates(use, { magpie: probe("magpie", () => magpie.get()) }),
    /** magpie and colab identify sessions themselves; nothing to bind. */
    bindSession(_provider: ChatProvider, _sid: string) {},
    async close(): Promise<void> { if (watcher) clearInterval(watcher); await Promise.all([magpie.close(), colab.close()]); },
  };
}

export function createOptionalMonitor(o: Context): OptionalHttpPort {
  const monitor = createOptionalSlot<MonitorModule, HttpPort>(
    o,
    "model_monitor",
    (mod) => mod.createModelMonitorHttp(optionalContext(o)),
    slotOptions(o),
  );
  return createOptionalHttpPort("model_monitor", MONITOR_ROUTES, () => monitor.get(), { close: () => monitor.close() });
}

export function createOptionalTavern(o: Context): OptionalHttpPort {
  const tavern = createOptionalSlot<TavernModule, HttpPort>(
    o,
    "tavern",
    (mod) => mod.createTavernHttp(optionalContext(o)),
    slotOptions(o),
  );
  return createOptionalHttpPort("tavern", TAVERN_ROUTES, () => tavern.get(), { close: () => tavern.close() });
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
