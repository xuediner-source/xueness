/**
 * Unified agent plugin-reconcile list, capability collection, and declarative
 * stage-ordered extension pipeline shared across `supports()` and `createRunner()`.
 */
import {
  collectExtensionCapabilities,
  orderExtensions,
  promptContextExtension,
  toolContractExtension,
  toolMediaExtension,
  wireNamesIn,
  wireNamesOut,
  withExtensionStage,
  type AgentExtension,
  type AgentExtensionStage,
  type ExtensionCapabilitySource,
  type Row,
} from "@xueness/agent";
import type { ToolEnv } from "@xueness/engine-tools";
import type { Context } from "@xueness/kernel";
import type { PermissionSession } from "@xueness/permissions";
import { batchCallsExtension } from "@xueness/plugin-batch_calls";
import { contextLensExtension } from "@xueness/plugin-context_lens";
import { filesHistoryExtension, filesReadStateExtension, workspaceInstructionsExtension } from "@xueness/plugin-files";
import { hooksExtension, type HooksBinding } from "@xueness/plugin-hooks";
import { mcpRuntimeExtension, type McpRuntimeBinding } from "@xueness/plugin-mcp";
import { memoryExtension, memoryRootFromEnv } from "@xueness/plugin-memory";
import { nativeOpsExtension, type NativeOpsBinding } from "@xueness/plugin-native_ops";
import { networkActivityExtension } from "@xueness/plugin-network";
import { deliveryContentText } from "@xueness/plugin-office";
import { planningDeliveryExtension, planningGoalExtension } from "@xueness/plugin-planning";
import {
  auxiliaryModelAdmission,
  handoffModelJson,
  lightweightRuntimeExtension,
  providerActivityExtension,
  providerModelExecutionExtension,
  offeredToolsExtension,
  providerRequestShapingExtension,
  providerToolResultBudgetExtension,
  zcodeCompactionExtension,
} from "@xueness/plugin-providers";
import { remoteSessionExtension } from "@xueness/plugin-remote";
import {
  sessionsCompactPersistenceExtension,
  sessionsCompletionExtension,
  sessionsRuntimeEventsExtension,
  pendingDenials,
  queueRunExtension,
  sessionsStableBoundariesExtension,
  sessionsSteeringExtension,
  sessionsToolActivityExtension,
  sessionsTurnRuntimeExtension,
  sessionsWorkActivityExtension,
  subSessionsExtension,
  type ApprovalBuckets,
  type RunPolicy,
} from "@xueness/plugin-sessions";
import { replyLanguageExtension } from "@xueness/plugin-settings";
import { shellBackgroundExtension, type ShellRuntimeBinding } from "@xueness/plugin-shell";
import { BUNDLED_SKILLS_DIR, skillsExtension } from "@xueness/plugin-skills";
import { subagentsExtension, undelegatedTools, type SubagentsBinding, type TaskCoordinator } from "@xueness/plugin-subagents";
import { swarmParentExtension, type SwarmService } from "@xueness/plugin-swarm";
import { INSPECT_IMAGE, visionExtension } from "@xueness/plugin-vision";
import { dynamicWorkflowParentExtension, type DynamicWorkflowService } from "@xueness/plugin-workflows";
import type { Session } from "@xueness/sessions";
import type { ToolBridge } from "@xueness/tool-bridge";
import { approvalReplayExtension } from "./agent-approvals.ts";
import { judgeToolRegistry, toolJudgeFor, type ToolJudgeHostOptions } from "./tool-judge-host.ts";

/** Plugins kept in sync between initial host start (`environmentFor`) and `reconcile()`. (`mcp` is per-run only.) */
export const RECONCILED_AGENT_PLUGINS = [
  "providers", "files", "shell", "sessions", "context_lens", "workflows", "automation", "planning",
  "git", "skills", "hooks", "subagents", "office", "browser", "network", "remote", "native_ops",
  "desktop", "os_cua", "memory", "swarm", "tools", "colab", "comfyui", "ensemble", "vision",
] as const;

// "colab", "comfyui" and "ensemble" are effective only while enabled AND their downloaded packages are installed: `enabled`
// already requires the install (the manifests name `installPackage`), and the tool bridge checks it again on every call.

export type ReconciledAgentPluginId = (typeof RECONCILED_AGENT_PLUGINS)[number];

export interface PluginRuntimeGates {
  readonly enabled: (id: string) => boolean;
  readonly desktopCuaEnabled: () => boolean;
  readonly memoryAllowed: () => boolean;
  /** An image model is chosen; without one `inspect_image` would only take up room in every request. */
  readonly visionReady?: () => boolean;
  readonly remoteConnection: boolean;
}

export function pluginEffectiveForRun(id: ReconciledAgentPluginId, gates: PluginRuntimeGates): boolean {
  if (id === "os_cua") return gates.desktopCuaEnabled() && !gates.remoteConnection;
  if (id === "memory") return gates.enabled(id) && gates.memoryAllowed();
  if (id === "vision") return gates.enabled(id) && gates.visionReady?.() === true && !gates.remoteConnection;
  return gates.enabled(id);
}

export function initialPluginEnabledMap(gates: PluginRuntimeGates): Record<string, boolean> {
  const map: Record<string, boolean> = { mcp: false };
  for (const id of RECONCILED_AGENT_PLUGINS) map[id] = pluginEffectiveForRun(id, gates);
  return map;
}

const BASE_SUPPORTED_CAPABILITIES: readonly string[] = [
  "sessions.completion_policy",
  "sessions.approvals",
  "sessions.steering",
  "sessions.queue",
  "sessions.live_tool_activity",
  "sessions.turn_runtime",
  "sessions.history_hydration",
  "sessions.runtime_events",
  "sessions.stable_boundaries",
  "sessions.compact_persistence",
  "sessions.prompt_context",
  "providers.lightweight",
  "providers.semantic_compaction",
  "providers.activity",
  "providers.tool_result_budget",
  "providers.request_shaping",
  "providers.model_admission",
  "providers.model_debug",
  "files.workspace_instructions",
  "files.read_state_restore",
  "files.rewind_snapshots",
  "shell.background_notifications",
  "network.fetch_runtime",
  "planning.delivery",
  "planning.goal_driver",
  "remote.execution",
];

const PLUGIN_CAPABILITY_SOURCES: readonly ExtensionCapabilitySource[] = [
  { id: "mcp", capabilities: ["mcp.connections", "mcp.runtime_connections", "mcp.resource_subscriptions"] },
  { id: "settings", capabilities: ["settings.runtime_config"] },
  { id: "skills", capabilities: ["skills.context"] },
  { id: "hooks", capabilities: ["hooks.commands", "hooks.runtime_admission", "hooks.output_control"] },
  { id: "subagents", capabilities: ["subagents.tasks"] },
  { id: "memory", capabilities: ["memory.context"] },
  { id: "office", capabilities: ["office.delivery"] },
  { id: "batch_calls", capabilities: ["batch_calls.policy", "batch_calls.compaction"] },
  { id: "native_ops", capabilities: ["native_ops.files", "native_ops.discovery", "native_ops.documents"] },
  { id: "planning", capabilities: ["planning.guarded"] },
];

/** Single source of truth for capabilities supported by `supports()` and `createRunner()`. */
export function supportedAgentCapabilities(options: {
  enabled: (id: string) => boolean;
  mediaStore: boolean;
  subagentCoordination: boolean;
  extensions?: readonly ExtensionCapabilitySource[];
}): Set<string> {
  const sources: ExtensionCapabilitySource[] = [
    ...PLUGIN_CAPABILITY_SOURCES,
    ...(options.subagentCoordination ? [{ id: "subagents", capabilities: ["subagents.coordination"] }] : []),
    ...(options.extensions ?? []),
  ];
  const extra = options.mediaStore
    ? [...BASE_SUPPORTED_CAPABILITIES, "providers.media"]
    : BASE_SUPPORTED_CAPABILITIES;
  return collectExtensionCapabilities(sources, options.enabled, extra);
}

export interface RunExtensionsInput {
  stateDir: string;
  session: Session;
  policy: RunPolicy;
  enabled: (id: string) => boolean;
  kernel: Context;
  env: ToolEnv;
  mcpRuntime: McpRuntimeBinding;
  shellBinding: ShellRuntimeBinding;
  shell: "posix" | "powershell";
  shellInitConfigured: boolean;
  hooksBinding: HooksBinding;
  subagentsBinding: SubagentsBinding;
  coordinator: TaskCoordinator | null;
  nativeOpsBinding: NativeOpsBinding;
  permissions: PermissionSession;
  bridge: ToolBridge;
  approvals: ApprovalBuckets;
  visualizations: string | null;
  remoteBound: boolean;
  delegation: boolean;
  configEnv: NodeJS.ProcessEnv;
  memoryAllowed: () => boolean;
  auxAdmission: () => ReturnType<typeof auxiliaryModelAdmission>;
  appendQueued?: (session: Session, item: Row) => void | Promise<void>;
  preparedRemote?: (prepared: Row) => unknown | Promise<unknown>;
  judgeProvider?: ToolJudgeHostOptions["resolveProvider"];
  swarms?: SwarmService | null;
  dynamicWorkflows?: DynamicWorkflowService;
  viewExtensions: readonly AgentExtension[];
  productExtensions: readonly AgentExtension[];
  contextLensConfig: () => Record<string, unknown>;
  beforeModelRequest: () => Promise<void>;
}

function stageGroup(
  stage: AgentExtensionStage,
  extensions: readonly AgentExtension[],
  startOrder = 10,
  step = 10,
): AgentExtension[] {
  return extensions.map((extension, index) => withExtensionStage(extension, stage, startOrder + index * step));
}

/** Assemble and stably stage-order the extension pipeline for one agent run. */
export function buildRunExtensions(input: RunExtensionsInput): AgentExtension[] {
  const canRead = (path: string): boolean =>
    input.permissions.preview({ tool: "read", kind: "read", subject: path, subjectKind: "path" }).behavior === "allow";
  const toolOwner = (name: string): string | null => input.kernel.tools.ownerOf(name);

  const runtime = stageGroup("runtime", [
    sessionsRuntimeEventsExtension(),
    sessionsTurnRuntimeExtension(),
    sessionsWorkActivityExtension(),
    sessionsStableBoundariesExtension(),
    sessionsCompactPersistenceExtension(),
    mcpRuntimeExtension(input.mcpRuntime),
    filesReadStateExtension(input.env.tracker),
    filesHistoryExtension(),
    shellBackgroundExtension(input.shellBinding),
    networkActivityExtension(input.env),
    sessionsSteeringExtension(),
    sessionsCompletionExtension(),
    remoteSessionExtension(),
    planningDeliveryExtension((context) => ({
      enabled: context.enabled,
      canRead,
      officeText: deliveryContentText,
      hostRoots: input.visualizations ? [input.visualizations] : [],
    })),
    planningGoalExtension((provider, messages, config) =>
      handoffModelJson(provider, messages, { ...config, admission: input.auxAdmission() }),
    ),
    { id: "planning", capabilities: ["planning.guarded"] },
    replyLanguageExtension({ stateDir: input.stateDir }),
    // The Office plugin's extractor backs Office delivery checks above; declaring it keeps them on TS.
    { id: "office", capabilities: ["office.delivery"] },
    sessionsToolActivityExtension(toolOwner),
    queueRunExtension({
      request: input.policy.request,
      stateDir: input.stateDir,
      pendingApprovals: (s) => pendingDenials(s),
      appendQueued: input.appendQueued,
      preparedRemote: input.preparedRemote,
    }),
  ]);

  // Injected order (guidance, memory, skills, sub-sessions, hooks, viewExtensions) precedes lightweight view.
  const context = stageGroup("context", [
    workspaceInstructionsExtension((_context, path) => canRead(path)),
    memoryExtension({ stateDir: input.stateDir, memoryRoot: () => memoryRootFromEnv(input.configEnv), allowed: input.memoryAllowed }),
    skillsExtension({ stateDir: input.stateDir, bundled: BUNDLED_SKILLS_DIR, visualizations: () => input.visualizations }),
    subSessionsExtension({
      stateDir: input.stateDir,
      allowed: input.enabled("sessions") && !!(input.policy.request.allow_sub_sessions || input.policy.request.allowSubSessions) && !input.remoteBound,
    }),
    ...(input.remoteBound ? [] : [hooksExtension({
      stateDir: input.stateDir,
      binding: input.hooksBinding,
      legacy: !!(input.policy.request.allow_hooks || input.policy.request.allowHooks),
    })]),
    ...input.viewExtensions,
  ]);

  // Lightweight view precedes subagents/promptContext/toolContract/compaction/provider shaping.
  const view = stageGroup("view", [
    wireNamesIn(),
    lightweightRuntimeExtension({
      discoveredCatalog: () => input.kernel.tools.list().map((tool) => tool.name),
      toolPolicy: () => {
        const tools = input.kernel.tools.list();
        return {
          disallow: [...input.policy.permissionMode === "yolo" ? [] : input.policy.disallowed, ...input.delegation ? [] : undelegatedTools(input.session as unknown as Record<string, unknown>)],
          // A model that cannot see needs the way to ask about pictures in view, not behind a search.
          alwaysLoad: [...tools.filter((tool) => tool.alwaysLoad === true).map((tool) => tool.name), ...input.env.modelInput?.image === false && input.env.imageReader ? [INSPECT_IMAGE] : []],
          deferred: tools.filter((tool) => tool.shouldDefer === true).map((tool) => tool.name),
          readonlyDenied: tools.filter((tool) => tool.mutating || ["write", "edit", "exec", "mcp"].includes(tool.gate)).map((tool) => tool.name),
        };
      },
    }),
    // Expose `input.coordinator` immediately so `withExtensionStage` reads the active `capabilities` getter.
    subagentsExtension({
      stateDir: input.stateDir,
      allowed: input.delegation,
      binding: { get coordinator() { return input.subagentsBinding.coordinator ?? input.coordinator; } },
    }),
    promptContextExtension(),
    toolContractExtension({ shell: input.shell }),
    nativeOpsExtension(input.nativeOpsBinding),
    batchCallsExtension,
    zcodeCompactionExtension(),
    providerRequestShapingExtension(),
    // The main task never queues behind workflow traffic (observer semantics).
    providerModelExecutionExtension({ admissionScope: { foreground: true } }),
    providerActivityExtension(),
    { id: "mcp", capabilities: ["mcp.connections"] },
  ]);

  // Built-in post-view hooks precede unstaged `productExtensions` (which default to stage "post-view", order 0).
  const postView = stageGroup("post-view", [
    approvalReplayExtension(input.bridge, input.approvals, input.enabled, toolOwner),
    // After lightweight decoding and planning's own calls, so the judge sees the step's final calls.
    toolJudgeFor({
      stateDir: input.stateDir,
      ...judgeToolRegistry(input.kernel),
      scope: { foreground: true },
      shell: input.shell,
      root: String(input.session.root),
      tracker: input.env.tracker,
      shellInitConfigured: input.shellInitConfigured,
      ...input.judgeProvider ? { resolveProvider: input.judgeProvider } : {},
    }),
    visionExtension(() => input.env.imageReader === true),
    swarmParentExtension(() => input.swarms ?? null),
    dynamicWorkflowParentExtension(() => input.dynamicWorkflows),
  ], -40, 10);

  const finalize = stageGroup("finalize", [
    providerToolResultBudgetExtension(),
    contextLensExtension(input.contextLensConfig),
    { id: "sessions", beforeModelRequest: input.beforeModelRequest },
    toolMediaExtension(),
    wireNamesOut(),
    offeredToolsExtension(),
  ]);

  return orderExtensions([...runtime, ...context, ...view, ...postView, ...input.productExtensions, ...finalize]);
}
