/** Per-session `PluginHost` + `Context` environment factory and bundled tool catalog for `agent-service.ts`. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDict, pyJsonDumps, PyValueError } from "@xueness/contracts";
import { createToolEnv, type ToolDefinition, type ToolEnv } from "@xueness/engine-tools";
import { Context, PluginHost } from "@xueness/kernel";
import { automation, createAutomationTools } from "@xueness/plugin-automation";
import { browser, createBrowser } from "@xueness/plugin-browser";
import { contextLens } from "@xueness/plugin-context_lens";
import { desktop } from "@xueness/plugin-desktop";
import { files } from "@xueness/plugin-files";
import { createGitCheckpoints } from "@xueness/plugin-git";
import { createHooks, hooksBinding, type HooksBinding } from "@xueness/plugin-hooks";
import { createMcp, type McpRun, type McpRuntimeBinding } from "@xueness/plugin-mcp";
import { createMemory, memory } from "@xueness/plugin-memory";
import { createNativeOps, createNativeOpsBinding, nativeOps, type NativeOpsBinding } from "@xueness/plugin-native_ops";
import { createNetwork, network, type Net } from "@xueness/plugin-network";
import { createOffice, office } from "@xueness/plugin-office";
import { createOsCua, osCua, type DesktopControl } from "@xueness/plugin-os_cua";
import { createPlanning, planning, type PlanModePort } from "@xueness/plugin-planning";
import { chatProfiles, createProviderResultTools, ProfileStore, providers } from "@xueness/plugin-providers";
import { createRemote, remote } from "@xueness/plugin-remote";
import { createSessions, normalizeQuestions, QUESTION_SCHEMA } from "@xueness/plugin-sessions";
import type { RuntimeConfigPatch } from "@xueness/plugin-settings";
import { createShell, shell, type LiveShellTasks, type ShellRuntimeBinding } from "@xueness/plugin-shell";
import { BUNDLED_SKILLS_DIR, createSkills, skills } from "@xueness/plugin-skills";
import { createSubagents, subagents, subagentsBinding, type SubagentsBinding } from "@xueness/plugin-subagents";
import { createSwarm, swarm, type SwarmModelOption, type SwarmService } from "@xueness/plugin-swarm";
import { createTools } from "@xueness/plugin-tools";
import { createVision, vision } from "@xueness/plugin-vision";
import { createWorkflows, workflows, WorkflowStore, type DynamicWorkflowService, type WorkerLauncher } from "@xueness/plugin-workflows";
import type { ToolSearchProviderView } from "@xueness/providers";
import { modelInputOf, type AgentProvider } from "@xueness/agent";
import type { Session, SessionStore } from "@xueness/sessions";
import { initialPluginEnabledMap } from "./agent-pipeline.ts";
import { colab, createColabTools } from "./colab-tools.ts";
import { comfyui, createComfyuiTools } from "./comfyui-tools.ts";
import { createEnsembleTools, ensemble } from "./ensemble-tools.ts";
import { commandRuleIssue } from "./swarm-members.ts";
import { switchedOffTools } from "./switched-off.ts";
import { visionPorts, visionReady, type VisionBinding, type VisionResolver } from "./vision-host.ts";
import { answerWorkflowActor } from "./workflow-actors.ts";

export interface AgentEnvironment {
  kernel: Context;
  host: PluginHost;
  env: ToolEnv;
  artifacts: string;
  root: string;
  configs: string;
  reconcileInFlight: Promise<void> | null;
  reconcileDirty: boolean;
  current: { session: Session | null; planMode: PlanModePort | null; mcp: McpRun | null; provider: ToolSearchProviderView | null; request: Record<string, unknown> | null };
  hooks: HooksBinding;
  subagents: SubagentsBinding;
  shell: ShellRuntimeBinding;
  shellConfig: string;
  runtimeConfig: RuntimeConfigPatch;
  runtimeFingerprint: string;
  mcpRuntime: McpRuntimeBinding;
  nativeOps: NativeOpsBinding;
  vision: VisionBinding;
}

export interface AgentEnvironmentInput {
  session: Session;
  stateDir: string;
  store: SessionStore;
  enabled: (id: string) => boolean;
  desktopCuaEnabled: () => boolean;
  desktopControl?: DesktopControl;
  memoryAllowed: () => boolean;
  configurationFor: (root: string) => { config: RuntimeConfigPatch };
  allowModelRequests?: boolean;
  networkNet?: Net;
  workflowLauncher?: WorkerLauncher;
  dynamicWorkflows?: DynamicWorkflowService;
  swarms?: SwarmService | null;
  swarmModels?: () => readonly SwarmModelOption[];
  visionProvider?: VisionResolver;
  /** Where this conversation's background commands are reported. */
  shellTasks?: LiveShellTasks;
}

export function knownAgentTools(): string[] {
  return [files, shell, providers, planning, skills, subagents, office, browser, network, remote, workflows, automation, nativeOps, osCua, memory, swarm, colab, comfyui, ensemble, vision]
    .flatMap((entry) => isDict(entry.manifest) && Array.isArray(entry.manifest.tools)
      ? entry.manifest.tools.filter(isDict).map((tool) => String(tool.name))
      : []);
}

export async function createAgentEnvironment(input: AgentEnvironmentInput): Promise<AgentEnvironment> {
  const { session, stateDir, store, enabled, desktopCuaEnabled, memoryAllowed } = input;
  const sid = String(session.id);
  const root = String(session.root);
  const artifacts = mkdtempSync(join(tmpdir(), "xueness-tools-"));
  const kernel = Context.create({ roots: { workspace: [root], state: stateDir, temp: artifacts } });
  const runtimeConfig = input.configurationFor(root).config;
  const configs = runtimeConfig.plugins ?? {};
  const nativeOpsBinding = createNativeOpsBinding();
  const current = { session: session as Session | null, planMode: null as PlanModePort | null, mcp: null as McpRun | null, provider: null as ToolSearchProviderView | null, request: null as Record<string, unknown> | null };
  const hookBinding = hooksBinding();
  const subagentBinding = subagentsBinding();
  const shellBinding: ShellRuntimeBinding = {};
  const mcpRuntime: McpRuntimeBinding = {};
  const visionBinding: VisionBinding = { canRead: null };
  const workflowTools = createWorkflows({
    stateDir, enabled, dynamic: input.dynamicWorkflows, session: () => current.session,
    allowReal: () => input.allowModelRequests === true, allowRealHost: () => input.allowModelRequests === true,
    answerActor: (wid, nodeId, answer) => answerWorkflowActor(new WorkflowStore(stateDir), wid, nodeId, answer),
    ...(input.workflowLauncher ? { launcher: input.workflowLauncher } : {}),
  });
  const desktopCua = createOsCua({ stateDir, desktop: { enabled: desktopCuaEnabled, session: () => current.session, ...(input.desktopControl ? { control: input.desktopControl } : {}) } });
  const host = new PluginHost(kernel, [
    files, desktop, desktopCua,
    createShell(shellBinding, { stateDir, ...(input.shellTasks ? { live: input.shellTasks.of({ sessionId: sid }) } : {}) }),
    createProviderResultTools(() => current.session, {
      // F02.02: the search sees the live kernel catalog projected to identity and
      // exposure metadata (registered = enabled plugins), and the run's provider
      // resolves the local/native ToolSearch mode.
      catalog: () => kernel.tools.list<ToolDefinition>().map(({ name, description, alwaysLoad, shouldDefer }) => ({ name, description, alwaysLoad, shouldDefer })),
      provider: () => current.provider,
      switchedOff: () => switchedOffTools(enabled, current.request, { modelSees: !current.provider || modelInputOf(current.provider as AgentProvider).image, readerReady: visionReady(stateDir) }),
    }),
    createSessions({ store, stateDir }),
    contextLens,
    workflowTools,
    createAutomationTools({ stateDir }),
    createPlanning({
      session: () => current.session, enabled, planMode: () => current.planMode, questionsSchema: QUESTION_SCHEMA,
      normalizeQuestions(value) {
        if (!enabled("sessions")) throw new PyValueError("structured questions require the planning and sessions plugins");
        return normalizeQuestions(value);
      },
    }),
    createGitCheckpoints({ store, stateDir, enabled, session: () => current.session }),
    createMcp({ run: () => current.mcp, binding: mcpRuntime }),
    createSkills({ stateDir, root: () => current.session ? String(current.session.root) : null, bundled: BUNDLED_SKILLS_DIR }),
    createHooks(hookBinding),
    createSubagents(subagentBinding),
    createNativeOps(nativeOpsBinding),
    createOffice({ session: () => current.session }),
    createBrowser({ stateDir }),
    createNetwork({ stateDir, net: input.networkNet }),
    createRemote({ stateDir }),
    createColabTools({ stateDir, enabled, env: process.env }),
    createComfyuiTools({ stateDir, enabled, env: process.env }),
    createEnsembleTools({ stateDir, enabled, session, env: process.env }),
    createMemory({ stateDir }),
    createSwarm({
      service: () => input.swarms ?? null, commandIssue: commandRuleIssue, foldCase: process.platform === "win32",
      listModels: input.swarmModels ?? (() => chatProfiles(new ProfileStore(stateDir).list()).map((p) => ({
        providerId: String(p.id),
        model: typeof p.model === "string" && p.model ? p.model : null,
        name: typeof p.name === "string" ? p.name : String(p.id),
      }))),
      local: () => {
        const base = (current.provider as { base?: unknown } | null)?.base;
        return typeof base === "string" && /^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:|\/|$)/i.test(base);
      },
    }),
    createTools({ stateDir, session: () => current.session }),
    createVision(visionPorts({ stateDir, binding: visionBinding, ...(input.visionProvider ? { resolveProvider: input.visionProvider } : {}) })),
  ], {
    enabled: initialPluginEnabledMap({ enabled, desktopCuaEnabled, memoryAllowed, visionReady: () => visionReady(stateDir), remoteConnection: !!session.remote_connection }),
    config: configs,
  });
  try {
    await host.start();
    return {
      kernel, host, env: createToolEnv({ cwd: root, artifactsDir: artifacts, owner: sid }),
      artifacts, root, configs: pyJsonDumps(configs, { sortKeys: true }), reconcileInFlight: null, reconcileDirty: false, current,
      hooks: hookBinding, subagents: subagentBinding, shell: shellBinding,
      shellConfig: pyJsonDumps(configs.shell ?? {}, { sortKeys: true }), runtimeConfig,
      runtimeFingerprint: pyJsonDumps(runtimeConfig, { sortKeys: true }), mcpRuntime, nativeOps: nativeOpsBinding, vision: visionBinding,
    };
  } catch (error) {
    await Promise.allSettled([host.dispose(), kernel.dispose()]);
    try { rmSync(artifacts, { recursive: true, force: true }); } catch {}
    throw error;
  }
}
