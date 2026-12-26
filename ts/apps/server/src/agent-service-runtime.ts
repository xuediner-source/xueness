/** State-dir config watcher, idle environment eviction, and visualization root helper for agent-service. */
import { lstatSync, mkdirSync, realpathSync, rmSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { visualizationDirectory } from "@xueness/plugin-skills";
import { OPTIONAL_IDS } from "@xueness/kernel";
import { isLink } from "@xueness/sessions";

export const ENV_IDLE_TTL_MS = 10 * 60 * 1000;
export const MAX_ENVIRONMENTS = 32;
export const RUNTIME_PLUGINS = [
  "providers", "files", "shell", "sessions", "context_lens", "workflows", "automation", "planning",
  "git", "mcp", "skills", "hooks", "subagents", "office", "browser", "network", "remote",
  "native_ops", "desktop", "os_cua", "memory", "swarm", "tools",
] as const;

export interface DisposableEnvironment {
  host: { dispose(): Promise<void> };
  kernel: { dispose(): Promise<void> };
  artifacts: string;
}

export async function disposeEnvironment(environment: DisposableEnvironment): Promise<void> {
  await Promise.allSettled([
    Promise.resolve().then(() => environment.host.dispose()),
    Promise.resolve().then(() => environment.kernel.dispose()),
  ]);
  try { rmSync(environment.artifacts, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
}

export function evictIdleEnvironments<T extends DisposableEnvironment>(
  environments: Map<string, { promise: Promise<T>; lastUsed: number }>,
  isBusy: (sid: string) => boolean,
  now = Date.now(),
): void {
  for (const [sid, entry] of [...environments]) {
    if (isBusy(sid)) continue;
    if (now - entry.lastUsed < ENV_IDLE_TTL_MS && environments.size <= MAX_ENVIRONMENTS) continue;
    environments.delete(sid);
    void entry.promise.then((environment) => disposeEnvironment(environment)).catch(() => {});
  }
}

export function stateConfigSignature(stateDir: string): string {
  return ["plugin-state.json", "settings.json", "runtime-config.json", "optional-plugins", "shell-config.json", ...OPTIONAL_IDS.map(id => join("optional-plugins", id, "active.json"))].map((name) => {
    try {
      const s = lstatSync(join(stateDir, name), { bigint: true });
      return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch { return "-"; }
  }).join("|");
}

export interface ConfigObserver {
  notify(force?: boolean): void;
  close(): void;
}

export function createConfigObserver(options: {
  stateDir: string;
  isClosed(): boolean;
  hasEnvironments(): boolean;
  onBeforeCheck(): void;
  onRefresh(): Promise<void>;
  onError(): void;
  onFallbackTick(): void;
}): ConfigObserver {
  let refreshInFlight: Promise<void> | null = null;
  let refreshDirty = false;
  let debounceTimer: NodeJS.Timeout | null = null;
  let lastSig = stateConfigSignature(options.stateDir);
  const notify = (force = false): void => {
    if (options.isClosed()) return;
    options.onBeforeCheck();
    const sig = stateConfigSignature(options.stateDir);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    if (!options.hasEnvironments()) return;
    if (refreshInFlight) { refreshDirty = true; return; }
    const run = (async () => {
      do {
        refreshDirty = false;
        await options.onRefresh();
      } while (refreshDirty && !options.isClosed());
    })().catch(() => { options.onError(); }).finally(() => { refreshInFlight = null; });
    refreshInFlight = run;
  };
  const schedule = (): void => {
    if (options.isClosed() || debounceTimer) return;
    debounceTimer = setTimeout(() => { debounceTimer = null; notify(false); }, 40);
    debounceTimer.unref();
  };
  let fsWatcher: FSWatcher | null = null;
  try {
    fsWatcher = watch(options.stateDir, { persistent: false }, (_event, filename) => {
      if (!filename || /plugin-state|settings|runtime-config|shell/i.test(String(filename))) schedule();
    });
    fsWatcher.on("error", () => {});
  } catch { fsWatcher = null; }
  const fallbackTimer = setInterval(() => {
    options.onFallbackTick();
    notify(false);
  }, 5000);
  fallbackTimer.unref();
  return {
    notify,
    close(): void {
      clearInterval(fallbackTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      try { fsWatcher?.close(); } catch { /* ignore watcher close errors */ }
    },
  };
}

/** Build the set of supported runtime capabilities for supports() and createRunner(). */
export function supportedCapabilitiesFor(options: {
  enabled(id: string): boolean;
  hasMediaStore: boolean;
  extra?: readonly string[];
}): Set<string> {
  const { enabled } = options;
  const set = new Set([
    "sessions.completion_policy", "sessions.approvals", "sessions.steering", "sessions.queue",
    "sessions.live_tool_activity", "providers.lightweight", "providers.semantic_compaction",
    "providers.activity", "files.workspace_instructions", "planning.delivery", "planning.goal_driver",
    "remote.execution", "sessions.turn_runtime", "sessions.history_hydration",
    "files.read_state_restore", "shell.background_notifications", "providers.tool_result_budget",
    "sessions.runtime_events", "sessions.stable_boundaries", "sessions.compact_persistence",
    "files.rewind_snapshots", "network.fetch_runtime", "providers.request_shaping",
    "providers.model_admission", "providers.model_debug",
    ...(options.extra ?? []),
  ]);
  if (options.hasMediaStore) set.add("providers.media");
  if (enabled("mcp")) for (const f of ["mcp.connections", "mcp.runtime_connections", "mcp.resource_subscriptions"]) set.add(f);
  if (enabled("settings")) set.add("settings.runtime_config");
  if (enabled("skills")) set.add("skills.context");
  if (enabled("hooks")) for (const f of ["hooks.commands", "hooks.runtime_admission", "hooks.output_control"]) set.add(f);
  if (enabled("subagents")) set.add("subagents.tasks");
  if (enabled("memory")) set.add("memory.context");
  if (enabled("office")) set.add("office.delivery");
  if (enabled("batch_calls")) for (const f of ["batch_calls.policy", "batch_calls.compaction"]) set.add(f);
  if (enabled("native_ops")) for (const f of ["native_ops.files", "native_ops.discovery", "native_ops.documents"]) set.add(f);
  if (enabled("planning")) set.add("planning.guarded");
  return set;
}

/** The real path of the session's visualization directory, created on demand; null when it is (under) a link or cannot be made. */
export function visualizationRoot(stateDir: string, sid: string): string | null {
  const visParent = join(stateDir, "visualizations"), directory = visualizationDirectory(stateDir, sid);
  try {
    if (isLink(stateDir) || isLink(visParent) || isLink(directory)) return null;
    mkdirSync(directory, { recursive: true });
    if (isLink(stateDir) || isLink(visParent) || isLink(directory)) return null;
    return realpathSync(directory);
  } catch { return null; }
}
