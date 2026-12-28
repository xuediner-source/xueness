/**
 * Binds the tool_judge plugin's ports to the host: saved provider profiles,
 * the bounded JSON handoff under the model admission governor, the kernel's
 * gate kinds and the providers plugin's tool-outcome classification.
 *
 * The user's own runs judge under the foreground scope (never queued behind
 * workflow traffic); swarm members judge under their swarm's run scope, so a
 * local server's slots are shared fairly.
 */
import { readdirSync, statSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import type { AgentExtension, AgentProvider } from "@xueness/agent";
import type { FileStateTracker } from "@xueness/engine-tools";
import type { Context, ToolDescriptor } from "@xueness/kernel";
import { admissionWithScope, AVOIDABLE_GROUPS, handoffModelJson, outcomeCode, outcomeGroup, ProfileStore, providerAdmissionForState, resolveSavedProvider } from "@xueness/plugin-providers";
import { childJournalCounters } from "@xueness/plugin-sessions";
import { createToolJudgeHttp, isEndpoint, judgeDirectory, judgeTarget, readJudgeSettings, toolJudgeExtension, type JudgeSelection, type JudgeTarget } from "@xueness/plugin-tool_judge";
import { isLink, type SessionStore } from "@xueness/sessions";
import { askDecision, decisionTarget, endpointProvider, explained } from "./own-endpoint.ts";

export interface ToolJudgeHostOptions {
  stateDir: string;
  /** A registered tool's gate kind, by internal name. */
  gateOf(name: string): string | null;
  scope: { foreground: true } | { run: string };
  /** "off" runs only preflight; absent or "inherit" follows the settings. */
  override?: "inherit" | "off" | JudgeSelection;
  /** The host's own resolver, which also knows the models plugins supply; the saved profiles by default. */
  resolveProvider?(selection: JudgeSelection): AgentProvider;
  shell?: "posix" | "powershell";
  /** Workspace & environment bindings for deterministic model-free preflight checks. */
  root?: string;
  tracker?: FileStateTracker;
  schemaOf?(name: string): Record<string, unknown> | null;
  env?: NodeJS.ProcessEnv;
  shellInitConfigured?: boolean;
}

export function judgeToolRegistry(kernel: Context): Pick<ToolJudgeHostOptions, "gateOf" | "schemaOf"> {
  return {
    gateOf: (name) => kernel.tools.get(name)?.gate ?? null,
    schemaOf: (name) => kernel.tools.get<ToolDescriptor & { inputSchema?: Record<string, unknown> }>(name)?.inputSchema ?? null,
  };
}

/** The adapter for the user's choice: their own endpoint with its stored key, or a model Xueness knows. */
const judgeProviderOf = (stateDir: string, target: JudgeTarget, resolve?: ToolJudgeHostOptions["resolveProvider"]): AgentProvider => isEndpoint(target)
  ? endpointProvider(judgeDirectory(stateDir), target)
  : resolve?.(target) ?? resolveSavedProvider(new ProfileStore(stateDir), { providerId: target.providerId, model: target.model }) as unknown as AgentProvider;

const judgeDecision = (stateDir: string, target: JudgeTarget) => decisionTarget(new ProfileStore(stateDir), judgeDirectory(stateDir), target);

/** `test`: set where real model calls are allowed; the settings page then may try the chosen model once. */
export function toolJudgeHttpFor(store: SessionStore, enabled: (id: string) => boolean, test?: { resolveProvider?: ToolJudgeHostOptions["resolveProvider"] }) {
  return createToolJudgeHttp({ stateDir: store.directory, enabled,
    ...(test ? {
      ask: (target, messages, config) => explained(async () => (await handoffModelJson(judgeProviderOf(store.directory, target, test.resolveProvider), messages, config))[0]),
      decision: (target) => { const found = judgeDecision(store.directory, target), ask = found && askDecision(found); return ask && ((request, config) => explained(() => ask(request, config))); },
    } : {}),
    sessions: function* (cutoff) {
    if (isLink(store.directory)) return;
    let names: string[];
    try { names = readdirSync(store.directory); } catch { return; }
    for (const name of names) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      try {
        const mtime = statSync(join(store.directory, name)).mtimeMs / 1000;
        if (cutoff === null || mtime >= cutoff) yield { mtime, stats: store.readJournal(name.slice(0, -5)).tool_judge_stats };
      } catch { /* Skip unreadable sessions. */ }
    }
    for (const row of childJournalCounters(store.directory, "tool_judge_stats", cutoff)) yield { mtime: row.mtime, stats: row.tool_judge_stats };
  } });
}

export function toolJudgeFor(options: ToolJudgeHostOptions): AgentExtension {
  const shell = options.shell ?? (platform() === "win32" ? "powershell" : "posix");
  return toolJudgeExtension({
    settings: () => readJudgeSettings(options.stateDir),
    selection: (settings) => options.override === "off" ? null : options.override && options.override !== "inherit" ? options.override : judgeTarget(settings),
    provider: (selection) => judgeProviderOf(options.stateDir, selection, options.resolveProvider),
    decision: (selection) => { const found = judgeDecision(options.stateDir, selection), shared = providerAdmissionForState(options.stateDir); return found && askDecision(found, shared ? admissionWithScope(shared, options.scope) : undefined); },
    ask: (provider, messages, config) => {
      const shared = providerAdmissionForState(options.stateDir);
      return handoffModelJson(provider, messages, { ...config, admission: shared ? admissionWithScope(shared, options.scope) : undefined });
    },
    gateOf: options.gateOf,
    classify: (name, result) => {
      const code = outcomeCode(result, name);
      if (code === null) return { failed: false, avoidable: false };
      return { failed: true, avoidable: AVOIDABLE_GROUPS.has(outcomeGroup(name, code, result)) };
    },
    platform: () => `${platform()} (${shell === "powershell" ? "PowerShell 5.1: no && or ||; Unix flags like ls -la do not work" : "POSIX shell"})`,
    ...(options.root ? {
      preflight: {
        root: () => options.root!,
        tracker: options.tracker,
        schemaOf: options.schemaOf,
        shell,
        env: options.env,
        shellInitConfigured: options.shellInitConfigured,
      },
    } : {}),
  });
}
