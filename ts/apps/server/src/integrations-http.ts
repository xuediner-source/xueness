/**
 * Integration owners: remote connections, the Telegram inbox and subscription
 * accounts. Besides their HTTP families this module hands the composer,
 * sessions and providers the readers they take from these plugins.
 */
import type { HttpReply, PluginSwitchBus } from "@xueness/kernel";
import { createBotsHttp } from "@xueness/plugin-bots";
import type { ComposerRemotePort } from "@xueness/plugin-sessions";
import type { ProfileStore } from "@xueness/plugin-providers";
import { connectionPhase, createRemoteHttp, preparedRemote, publicConnections, remoteConnection, SessionRemoteSummary } from "@xueness/plugin-remote";
import type { FileLockProvider, Session, SessionStore } from "@xueness/sessions";
import { createOptionalAccounts } from "./optional-integrations.ts";

type Row = Record<string, unknown>;

export interface IntegrationsOptions {
  stateDir: string;
  projectDir: string;
  enabled(id: string): boolean;
  store: SessionStore;
  locks: FileLockProvider;
  /** Subscription records join the saved provider profiles through this store. */
  providers: ProfileStore;
  createRoots(): readonly string[];
  env: NodeJS.ProcessEnv;
  switchBus?: PluginSwitchBus;
}

export function createIntegrations(o: IntegrationsOptions) {
  const { stateDir, enabled } = o;
  const remoteHttp = createRemoteHttp({ stateDir, enabled, projectDir: o.projectDir, locks: o.locks });
  const botsHttp = createBotsHttp({ stateDir, enabled, store: o.store, createRoots: o.createRoots, env: o.env, locks: o.locks });
  const optional = createOptionalAccounts(o);
  o.providers.external = optional.profiles;
  const handlers = [remoteHttp, botsHttp, ...optional.handlers];
  const composerRemote: ComposerRemotePort = { connections: () => publicConnections(stateDir), state: (id, digest) => connectionPhase(stateDir, id, digest) };
  return {
    routes: handlers.flatMap((handler) => handler.routes),
    owns: (method: string, parts: readonly string[]): boolean => handlers.some((handler) => handler.owns(method, parts)),
    async dispatch(method: string, parts: readonly string[], query: Record<string, string[]>, data: Record<string, unknown>): Promise<HttpReply> {
      for (const handler of handlers) if (handler.owns(method, parts)) return handler.dispatch(method, parts, query, data);
      return null;
    },
    composerRemote,
    preparedRemote: (prepared: Row) => preparedRemote(stateDir, prepared),
    checkRemote: (remote: Row) => remoteConnection(stateDir, remote.id, remote.digest),
    remoteSummary: (session: Session) => new SessionRemoteSummary(stateDir).for_session(session) as Row | null,
    bindSession: optional.bindSession,
    syncOptional: optional.sync,
    gateways: optional.gateways,
    close(): Promise<void> { remoteHttp.close(); return optional.close(); },
  };
}
