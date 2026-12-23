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
import { createToolJudgeHttp, readJudgeSettings, toolJudgeExtension, type JudgeSelection } from "@xueness/plugin-tool_judge";
import { isLink, type SessionStore } from "@xueness/sessions";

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

export function toolJudgeHttpFor(store: SessionStore, enabled: (id: string) => boolean) {
  return createToolJudgeHttp({ stateDir: store.directory, enabled, sessions: function* (cutoff) {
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
    selection: (settings) => options.override === "off" ? null : options.override && options.override !== "inherit" ? options.override : settings.profile,
    provider: (selection) => options.resolveProvider?.(selection) ?? resolveSavedProvider(new ProfileStore(options.stateDir), { providerId: selection.providerId, model: selection.model }) as unknown as AgentProvider,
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
