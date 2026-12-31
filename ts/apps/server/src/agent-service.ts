/** State-bound production assembly for the shared agent, plugins and web lifecycle. */
import { rmSync } from "node:fs";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { isDict, pyJsonDumps } from "@xueness/contracts";
import { AgentRunner, UnsupportedAgentConfiguration, kernelAgentHooks, modelInputOf, type AgentEvent, type AgentExtension, type AgentProvider, type Row, type RunOptions } from "@xueness/agent";
import type { PluginSwitchBus } from "@xueness/kernel";
import { PermissionSession } from "@xueness/permissions";
import { resetAppsState, resetElicitationState, type McpRun } from "@xueness/plugin-mcp";
import type { Net } from "@xueness/plugin-network";
import { OS_CUA_TOOL_NAMES, type DesktopControl } from "@xueness/plugin-os_cua";
import { guardedPermission } from "@xueness/plugin-planning";
import { auxiliaryModelAdmission, loadSettings, ProfileStore, requestConversationTitle, resolveSavedProvider, titleProviderSupported } from "@xueness/plugin-providers";
import { remoteLocalTools } from "@xueness/plugin-remote";
import { attachmentKinds, describeUnseen, unseenAttachments } from "./unseen-attachments.ts";
import { documentReader } from "./document-reader.ts";
import { visionAllowRules, visionPlanTools, visionReady, type VisionResolver } from "./vision-host.ts";
import { bindMediaPrompt, captureShutdownApprovals, createAutoTitleWorker, loadProjectPermissionRules, recordApproval, restoreShutdownApprovals, stopInterrupts, switchableProvider, type ApprovalBuckets, type MediaArtifactStore, type PermissionControl, type RunPolicy, type RuntimeSelection, type SwitchableAgentProvider } from "@xueness/plugin-sessions";
import type { RuntimeConfigPatch } from "@xueness/plugin-settings";
import type { LiveShellTasks } from "@xueness/plugin-shell";
import { TaskCoordinator, type TaskRegistry } from "@xueness/plugin-subagents";
import type { SwarmModelOption, SwarmService } from "@xueness/plugin-swarm";
import type { DynamicWorkflowService, WorkerLauncher } from "@xueness/plugin-workflows";
import { foldHostPath, isLink, type Session, type SessionStore } from "@xueness/sessions";
import { ApprovalWaits, ToolBridge, type Approver } from "@xueness/tool-bridge";
import { manualModelCompact } from "./agent-compact.ts";
import { configuredModelIds } from "./model-catalog.ts";
import { createAgentEnvironment, knownAgentTools, type AgentEnvironment } from "./agent-environment.ts";
import { configuredAgentFeatures } from "./agent-features.ts";
import { buildRunExtensions, pluginEffectiveForRun, RECONCILED_AGENT_PLUGINS, supportedAgentCapabilities } from "./agent-pipeline.ts";
import { createConfigObserver, evictIdleEnvironments, visualizationRoot } from "./agent-service-runtime.ts";
import { backgroundChildRunner, childRunner } from "./agent-subagents.ts";
import { loadMcpServers, pluginGrants } from "./mcp-servers.ts";
import { planModePort } from "./plan-mode-port.ts";
import { loadAgentRuntimeConfig } from "./runtime-configuration.ts";
import type { ToolJudgeHostOptions } from "./tool-judge-host.ts";

/** A registered tool, for a plugin that decides what its own conversations may use. */
export interface SessionToolRow { name: string; owner: string; gate: string }

export interface AgentServiceOptions {
  store: SessionStore;
  stateDir: string;
  enabled(id: string): boolean;
  approvals?: ApprovalBuckets;
  /** Approvals waiting in process; the sessions HTTP API answers them. */
  liveApprovals?: ApprovalWaits;
  /** Deny an unanswered approval after this many ms; off by default, as in ZCode (permissionTimeoutMs). */
  approvalTimeoutMs?: number;
  mediaStore?: MediaArtifactStore;
  /** Set by the managed desktop transport, never by chat request data. */
  desktopComputerUse?: boolean;
  /** Told while a run reads or works this computer. */
  desktopControl?: DesktopControl;
  settings?: () => Row;
  /** Host transport port; production defaults to pinned native HTTPS. */
  networkNet?: Net;
  configEnv?: NodeJS.ProcessEnv;
  pluginConfig?: () => Record<string, Record<string, unknown>>;
  resolveProvider?: (selection: RuntimeSelection, sid: string) => AgentProvider;
  /** The tool-call judge's model. It is not the conversation's, so it is resolved without the conversation's observers. */
  judgeProvider?: ToolJudgeHostOptions["resolveProvider"];
  /** Resolves the image model the vision plugin's settings name (plugin-supplied models included). */
  visionProvider?: VisionResolver;
  /** The background commands of all conversations; one that still has some running keeps its environment. */
  shellTasks?: LiveShellTasks;
  /** Shared with session task HTTP so list/cancel see this process's foreground children. */
  taskRegistry?: TaskRegistry;
  extensions?: (session: Session, policy: RunPolicy) => readonly AgentExtension[];
  /** Background work after a run that advanced (as auto-titles): the finished session and the run's own model. */
  afterRun?: (session: Session, provider: AgentProvider) => void;
  /** Product hooks that shape a request before the lightweight view is built from it (they may set its system prompt). */
  viewExtensions?: (session: Session, policy: RunPolicy, tools: () => readonly SessionToolRow[]) => readonly AgentExtension[];
  /** What a plugin that owns this conversation (`plugin_refs`) lets it use without asking, only after asking, or not at all. */
  sessionRules?: (session: Session, tools: readonly SessionToolRow[]) => { allow: string[]; ask: string[]; disallow: string[] } | null;
  requiredCapabilities?: (session: Session, request: Row) => readonly string[];
  onEvent?: (sessionId: string, event: AgentEvent) => unknown;
  /** Replaces the in-process approval wait (the CLI answers on the terminal). */
  approver?: (sessionId: string, session: Session, stopped: () => boolean) => Approver;
  appendQueued?: (session: Session, item: Row) => void | Promise<void>;
  preparedRemote?: (prepared: Row) => unknown | Promise<unknown>;
  allowModelRequests?: boolean;
  /** Starts the detached owner of a run the workflow tools launch. */
  workflowLauncher?: WorkerLauncher;
  dynamicWorkflows?: DynamicWorkflowService;
  /** The process's swarm runtime; absent, swarm tools answer that it is unavailable. */
  swarms?: SwarmService | null;
  swarmModels?: () => readonly SwarmModelOption[];
  /** Every configured model id, plugin-supplied ones included (`model-catalog.ts`); saved profiles only by default. */
  configuredModels?: () => readonly string[];
  /** Host-owned reactive switch bus; when omitted (standalone CLI/tests), falls back to a 1s unref timer. */
  switchBus?: PluginSwitchBus;
}
export function createAgentService(options: AgentServiceOptions) {
  const environments = new Map<string, { promise: Promise<AgentEnvironment>; lastUsed: number }>();
  const active = new Map<string, AgentRunner>();
  const switchers = new Map<string, SwitchableAgentProvider>();
  const permissionControls = new Map<string, PermissionControl>();
  const activeRuns = new Set<Promise<Session>>();
  const liveSessions = new Map<string, Session>(), pendingSessions = new Map<string, Promise<Session>>();
  const shutdown = new AbortController(), compactions = new Map<string, AbortController>();
  const approvals = options.approvals ?? new Map();
  const liveApprovals = options.liveApprovals ?? new ApprovalWaits();
  const settings = options.settings ?? (() => loadSettings(options.stateDir));
  const enabled = (id: string): boolean => { try { return options.enabled(id) === true; } catch { return false; } };
  // Auxiliary model calls (titles, goal verification) join the state directory's
  // governor under the foreground scope: counted and feeding feedback, never
  // queued behind workflow runs (C-MDL-05).
  const auxAdmission = () => auxiliaryModelAdmission(options.stateDir);
  const titles = createAutoTitleWorker({ store: options.store, enabled, settings, allowModelRequests: options.allowModelRequests === true, acceptProvider: titleProviderSupported,
    request: (provider, prompt, signal) => requestConversationTitle(provider, prompt, signal, { admission: auxAdmission() }) });
  let closed = false;
  const desktopCuaEnabled = () => options.desktopComputerUse === true && !closed && enabled("desktop") && enabled("os_cua");
  /** Settings → 记忆 can switch memory off without disabling the plugin; its tools follow that switch too. */
  const memoryAllowed = (): boolean => { const general = settings().general; return !isDict(general) || general.memoryEnabled !== false; };
  const configurationFor = (root: string) => loadAgentRuntimeConfig({ stateDir: options.stateDir, root, enabled, env: options.configEnv, pluginConfig: options.pluginConfig?.() });
  const evictIdle = (now = Date.now()): void => evictIdleEnvironments(environments, (sid) => active.has(sid) || pendingSessions.has(sid) || options.shellTasks?.runs(sid) === true, now);
  const reconcile = async (environment: AgentEnvironment): Promise<void> => {
    if (environment.reconcileInFlight) { environment.reconcileDirty = true; await environment.reconcileInFlight; return; }
    const run = (async () => {
      do {
        environment.reconcileDirty = false;
        const runtimeConfig = configurationFor(environment.root).config;
        const configs = runtimeConfig.plugins ?? {};
        const serialized = pyJsonDumps(configs, { sortKeys: true });
        const shellConfig = pyJsonDumps(configs.shell ?? {}, { sortKeys: true });
        const runtimeFingerprint = pyJsonDumps(runtimeConfig, { sortKeys: true });
        if (runtimeFingerprint !== environment.runtimeFingerprint && environment.current.session) active.get(String(environment.current.session.id))?.cancel(String(environment.current.session.id));
        if (environment.current.session?.permission_mode === 'guarded' && !enabled('planning')) active.get(String(environment.current.session.id))?.cancel(String(environment.current.session.id));
        const gates = { enabled, desktopCuaEnabled, memoryAllowed, visionReady: () => visionReady(options.stateDir), remoteConnection: !!environment.current.session?.remote_connection };
        for (const id of RECONCILED_AGENT_PLUGINS) {
          const current = environment.host.status(id);
          const effective = pluginEffectiveForRun(id, gates);
          if (effective && !current.enabled) await environment.host.enable(id);
          if (!effective && current.enabled) await environment.host.disable(id);
          if (serialized !== environment.configs && configs[id]) await environment.host.configure(id, configs[id]!);
        }
        const mcpStatus = environment.host.status("mcp");
        const mcpEffective = enabled("mcp") && environment.current.mcp !== null;
        if (mcpEffective && !mcpStatus.enabled) await environment.host.enable("mcp");
        if (!mcpEffective && mcpStatus.enabled) {
          const activeSid = environment.current.session ? String(environment.current.session.id) : null;
          if (activeSid) { resetElicitationState(options.stateDir, activeSid); resetAppsState(options.stateDir, activeSid); }
          environment.current.mcp = null;
          await environment.host.disable("mcp");
        }
        if (serialized !== environment.configs && configs.mcp) await environment.host.configure("mcp", configs.mcp);
        environment.configs = serialized; environment.shellConfig = shellConfig; environment.runtimeConfig = runtimeConfig; environment.runtimeFingerprint = runtimeFingerprint;
      } while (environment.reconcileDirty && !closed);
    })().finally(() => { environment.reconcileInFlight = null; });
    environment.reconcileInFlight = run;
    await run;
  };
  const environmentFor = (session: Session): Promise<AgentEnvironment> => {
    const sid = String(session.id), now = Date.now(), existing = environments.get(sid);
    if (existing) { existing.lastUsed = now; environments.delete(sid); environments.set(sid, existing); return existing.promise; }
    const created = createAgentEnvironment({
      session, stateDir: options.stateDir, store: options.store, enabled, desktopCuaEnabled, desktopControl: options.desktopControl, memoryAllowed,
      configurationFor, allowModelRequests: options.allowModelRequests, networkNet: options.networkNet,
      workflowLauncher: options.workflowLauncher, dynamicWorkflows: options.dynamicWorkflows,
      swarms: options.swarms, swarmModels: options.swarmModels, visionProvider: options.visionProvider, shellTasks: options.shellTasks,
    });
    const entry = { promise: created, lastUsed: now };
    environments.set(sid, entry);
    created.catch(() => { if (environments.get(sid) === entry) environments.delete(sid); });
    evictIdle(now);
    return created;
  };
  /** The servers this run connects: the mcp plugin is enabled for the run only, like Python's per-run activation. */
  const mcpRunFor = (session: Session, request: Row, runtimeConfig: RuntimeConfigPatch): McpRun | null => {
    if (!enabled("mcp") || !(request.allow_mcp || request.allowMcp) || session.remote_connection) return null;
    const loaded = loadMcpServers(options.stateDir, pluginGrants(request), runtimeConfig.mcp?.servers ?? {}, String(session.root));
    const audience = { id: session.id, mode: session.mode, permission_mode: session.permission_mode, read_only: session.read_only, parent: session.parent };
    return loaded.native && loaded.servers.length ? { servers: loaded.servers.map((server) => ({ ...server, _state_dir: options.stateDir, _elicitation_session: audience })), cwd: String(session.root) } : null;
  };
  const required = (session: Session, request: Row, provider?: AgentProvider): string[] => configuredAgentFeatures(session, request, { stateDir: options.stateDir, enabled, settings: settings(), provider, extra: options.requiredCapabilities?.(session, request) });
  /** ZCode in-process approval: the call waits; nobody can answer without sessions, so it defers. */
  const liveApprover = (sid: string, session: Session, stopped: () => boolean) => liveApprovals.approver(sid, {
    available: () => !closed && enabled("sessions"), stopped, timeoutMs: options.approvalTimeoutMs,
    onAnswer(approval, answer) {
      if (answer.behavior === "allow") { recordApproval(session, "granted", approval.kind, approval.callId, approval.subject); recordApproval(session, "consumed", approval.kind, approval.callId, approval.subject); }
      else if (answer.behavior === "deny") recordApproval(session, "denied", approval.kind, approval.callId, approval.subject);
    },
  });
  const resolveProvider = options.resolveProvider ?? ((selection: RuntimeSelection) => resolveSavedProvider(new ProfileStore(options.stateDir), selection));
  const service = {
    approvals,
    liveApprovals,
    resolveProvider,
    knownTools: knownAgentTools,
    async mcpSnapshot(sid: string) { const pending = environments.get(sid); if (!pending) return null; const environment = await pending.promise; return environment.mcpRuntime.current ? { active: true, ...environment.mcpRuntime.current.snapshot() } : null; },
    activeProvider(sid: string): SwitchableAgentProvider | null { return switchers.get(sid) ?? null; },
    permissionControl(sid: string): PermissionControl | null { return permissionControls.get(sid) ?? null; },
    /** Read-only routing decision before the lifecycle mutates model selection. */
    supports(session: Session, request: Row): boolean {
      const policy: RunPolicy = { mode: request.mode === "plan" ? "plan" : "build", permissionMode: "build", disallowed: [], selection: {}, request };
      const supported = supportedAgentCapabilities({
        enabled,
        mediaStore: !!options.mediaStore,
        subagentCoordination: !session.remote_connection,
        extensions: options.extensions?.(session, policy),
      });
      if (!options.mediaStore && (Array.isArray(session.messages) ? session.messages : []).some((row) => isDict(row) && row._media_refs)) return false;
      return required(session, request).every((capability) => supported.has(capability));
    },
    createRunner(session: Session, provider: AgentProvider, policy: RunPolicy): Pick<AgentRunner, "run" | "cancel"> {
      let pendingCancel = false;
      return {
        cancel(sid: string) { pendingCancel = true; liveApprovals.forgetSession(sid); return active.get(sid)?.cancel(sid) ?? true; },
        async run(value: Session, runOptions: RunOptions = {}) {
          if (closed) throw new Error("agent service is closed");
          const sid = String(value.id); const environment = await environmentFor(value);
          if (environment.root !== value.root) throw new Error("session workspace changed; restart the agent service");
          await reconcile(environment);
          if (active.has(sid)) throw Object.assign(new Error("session is already running"), { name: "BlockingIOError" });
          environment.current.session = value; environment.current.request = policy.request as Row;
          environment.env.currentSession = () => environment.current.session;
          const draftDirectory = join(options.stateDir, "plan-drafts");
          if (isLink(options.stateDir) || isLink(draftDirectory)) throw new Error("plan draft directory must not be a link or reparse point");
          const draft = resolve(draftDirectory, sid + ".md");
          // A session bound to a saved SSH target never runs local tools (`REMOTE_LOCAL_TOOL_NAMES`).
          const remoteBound = !!value.remote_connection;
          // ZCode Gen UI: the session's visualization directory, writable without approval, outside every workspace.
          const visualizations = !remoteBound && enabled("skills") ? visualizationRoot(options.stateDir, sid) : null;
          const appliedShellConfig = JSON.parse(environment.shellConfig) as Record<string, unknown>;
          const shell = environment.shell.dialect === "posix" ? "posix" : "powershell";
          const shellInitConfigured = !!(appliedShellConfig.captureInit || appliedShellConfig.startupScript);
          const executionShell = { shell, readOnlyCommands: shell === "posix" && !shellInitConfigured } as const;
          if (policy.permissionMode === 'guarded' && !enabled('planning')) throw new UnsupportedAgentConfiguration(['planning.guarded']);
          const toolRows = (): SessionToolRow[] => environment.kernel.tools.list().map((tool) => ({ name: tool.name, owner: environment.kernel.tools.ownerOf(tool.name) ?? "", gate: tool.gate }));
          const own = options.sessionRules?.(value, toolRows()) ?? null;
          if (own) policy.disallowed = [...new Set([...policy.disallowed, ...own.disallow])];
          const permissions = new PermissionSession({ mode: policy.permissionMode === "yolo" ? "yolo" : policy.mode === "plan" ? "plan" : policy.permissionMode,
            guarded: request => { if (!enabled('planning')) throw new UnsupportedAgentConfiguration(['planning.guarded']); return guardedPermission(request, environment.shell.dialect === 'posix' ? 'posix' : environment.shell.dialect === 'cmd' ? 'cmd' : 'powershell'); },
            allow: [...own?.allow ?? [], ...enabled("sessions") ? loadProjectPermissionRules(options.stateDir, String(value.root)) : [], ...enabled("vision") ? visionAllowRules(options.stateDir) : []],
            // A swarm plan is approved once and explicitly; it can never become a remembered rule.
            alwaysAsk: [...options.desktopComputerUse ? OS_CUA_TOOL_NAMES : [], "swarm_start", ...own?.ask ?? []],
            disallow: [...policy.disallowed, ...remoteBound ? remoteLocalTools(environment.kernel.tools.list().map((tool) => tool.name)) : []], ...executionShell, planTools: enabled("vision") ? visionPlanTools : [],
            planDraft: policy.mode !== "plan" ? {
              path: draft, matches: (subject) => isAbsolute(subject) && foldHostPath(normalize(subject)) === foldHostPath(normalize(draft)),
              denial: (kind) => `${kind} denied：当前是计划模式（Plan mode），只允许读取与搜索；请先写出计划并保存到本会话的计划草稿文件 ${draft}（此模式下唯一可写路径）。需要改动工作区或执行命令时，请让操作员切换到 build/edit/yolo 权限模式。 / Plan mode is read-only: write the plan to this session's draft file ${draft} — the only writable path in this mode — and ask the operator to switch to build, edit or full access before changing workspace files or running commands.`,
            } : null, hostWritable: visualizations ? [visualizations] : [] });
          environment.current.planMode = planModePort(value, permissions, policy.permissionMode);
          environment.vision.canRead = (display) => permissions.preview({ tool: "read", kind: "read", subject: display, subjectKind: "path" }).behavior === "allow";
          permissionControls.set(sid, { session: value,
            setMode(mode) { policy.permissionMode = mode; permissions.setMode(mode === "yolo" ? "yolo" : policy.mode === "plan" ? "plan" : mode); environment.current.planMode = planModePort(value, permissions, mode); },
            reconsider() {
              let resumed = 0;
              for (const ask of liveApprovals.waiting(sid)) {
                const owner = environment.kernel.tools.ownerOf(ask.tool);
                if (owner && enabled(owner) && permissions.preview({ tool: ask.tool, kind: ask.kind, subject: ask.subject, subjectKind: ["read", "write", "edit"].includes(ask.kind) ? "path" : ask.kind === "exec" ? "command" : "text" }).behavior === "allow") {
                  if (liveApprovals.answer(sid, ask.callId, "approve").status === "answered") resumed++;
                }
              }
              return resumed;
            } });
          const bridge = new ToolBridge({ kernel: environment.kernel, permissions, env: environment.env, approver: (options.approver ?? liveApprover)(sid, value, () => pendingCancel || !!runOptions.shouldStop?.()) });
          const runtimeProvider = switchableProvider(provider, value);
          environment.current.provider = runtimeProvider;
          Object.defineProperty(environment.env, "modelInput", { configurable: true, enumerable: true, get: () => modelInputOf(runtimeProvider) });
          Object.defineProperty(environment.env, "imageReader", { configurable: true, enumerable: true, get: () => !remoteBound && enabled("vision") && visionReady(options.stateDir) });
          const productExtensions = options.extensions?.(value, policy) ?? [];
          const delegation = enabled("subagents") && !!(policy.request.allow_subagents || policy.request.allowSubagents) && !value.remote_connection;
          // Background delegation: the coordinator owns task ids, the turn records and
          // completion, and only a bound one lets the run advertise `subagents.coordination`.
          // It is created whenever subagents are enabled: a session that already holds
          // uncollected rows must be able to collect them even without a new dispatch.
          const coordinator = enabled("subagents") && !value.remote_connection ? new TaskCoordinator(value as unknown as Row, options.taskRegistry) : null;
          coordinator?.configure({ shouldStop: () => pendingCancel || !!runOptions.shouldStop?.() || closed, enabled: () => enabled("subagents") });
          const supportedCapabilities = supportedAgentCapabilities({
            enabled,
            mediaStore: !!options.mediaStore,
            subagentCoordination: coordinator !== null,
            extensions: productExtensions,
          });
          const requiredFeatures = (): string[] => required(value, policy.request, runtimeProvider);
          const extensions = buildRunExtensions({
            stateDir: options.stateDir, session: value, policy, enabled, kernel: environment.kernel, env: environment.env,
            mcpRuntime: environment.mcpRuntime, shellBinding: environment.shell, shell, shellInitConfigured,
            hooksBinding: environment.hooks, subagentsBinding: environment.subagents, coordinator, nativeOpsBinding: environment.nativeOps,
            permissions, bridge, approvals, visualizations, remoteBound, delegation, configEnv: options.configEnv ?? process.env,
            memoryAllowed, auxAdmission, appendQueued: options.appendQueued, preparedRemote: options.preparedRemote, judgeProvider: options.judgeProvider,
            swarms: options.swarms, dynamicWorkflows: options.dynamicWorkflows,
            viewExtensions: options.viewExtensions?.(value, policy, toolRows) ?? [], productExtensions,
            contextLensConfig: () => (JSON.parse(environment.configs).context_lens ?? {}),
            async beforeModelRequest() {
              await reconcile(environment);
              if (policy.permissionMode === "guarded" && !enabled("planning")) throw new UnsupportedAgentConfiguration(["planning.guarded"]);
              const missing = requiredFeatures().filter((feature) => !supportedCapabilities.has(feature));
              if (missing.length) throw new UnsupportedAgentConfiguration(missing);
            },
          });
          const hooks = kernelAgentHooks(environment.kernel, { enabled, extensions,
            requiredCapabilities: requiredFeatures,
            showReasoning: () => { const general = settings().general; return !isDict(general) || (general.messageStreamShowReasoning ?? true) === true; },
            propagateCancellation: () => stopInterrupts(settings().general) });
          const runner = new AgentRunner({ root: String(value.root), store: options.store, stateDir: options.stateDir, provider: runtimeProvider, toolBridge: bridge, hooks, hostSignal: shutdown.signal,
            bindPrompt: options.mediaStore ? async (context, messages) => {
              const kinds = attachmentKinds(context.provider), reach = { stateDir: options.stateDir, sid, reader: environment.env.imageReader === true, documentText: documentReader(enabled) };
              const bound = await bindMediaPrompt(options.mediaStore!, context.session, messages, enabled, kinds.has("image") ? undefined : (attachments) => unseenAttachments(reach, attachments));
              await describeUnseen(bound.messages, kinds, reach);
              return bound;
            } : undefined,
            onEvent: (event) => options.onEvent?.(sid, event) });
          active.set(sid, runner);
          liveSessions.set(sid, value);
          // F08.01 model ceiling: the model of every configured profile; a host with none (env-configured) sets no ceiling.
          const configured = options.configuredModels?.() ?? configuredModelIds(new ProfileStore(options.stateDir));
          const childHost = delegation ? { kernel: environment.kernel, env: environment.env, stateDir: options.stateDir, enabled, parent: value, provider, disallowed: policy.disallowed, executionShell, shellInitConfigured,
            resolveProvider, modelCeiling: configured.length ? configured : null, stopped: () => pendingCancel || !!runOptions.shouldStop?.() || closed, hostSignal: shutdown.signal, registry: options.taskRegistry, nativeOps: environment.nativeOps, contextLensConfig: () => (JSON.parse(environment.configs).context_lens ?? {}) } : null;
          const background = childHost ? backgroundChildRunner(childHost) : null;
          environment.subagents.run = childHost ? childRunner(childHost) : null;
          environment.subagents.background = background;
          environment.subagents.coordinator = coordinator;
          // The coordinator runs the child under its own task id and writes the
          // parent's task_runs row; resume re-enters the same executor.
          coordinator?.bindExecutor(background ? (taskId, stopped, args) => background(taskId, stopped, args ?? {}) : () => ({ ok: false, error: "subagents are unavailable in this run" }), options.stateDir);
          switchers.set(sid, runtimeProvider);
          value.mode = policy.mode;
          const stop = runOptions.shouldStop;
          const beforeSteps = Number(value.steps ?? 0); let completed = false;
          const mcpRun = mcpRunFor(value, policy.request, environment.runtimeConfig);
          if (mcpRun) { environment.current.mcp = mcpRun; await environment.host.enable("mcp").catch(() => {}); }
          const pending = runner.run(value, { ...runOptions, shouldStop: () => pendingCancel || !!stop?.() }); activeRuns.add(pending);
          pendingSessions.set(sid, pending);
          try { const out = await pending; completed = true; return out; }
          finally { activeRuns.delete(pending); options.desktopControl?.end(sid);
            const envEntry = environments.get(sid); if (envEntry) envEntry.lastUsed = Date.now();
            if (mcpRun) { resetElicitationState(options.stateDir, sid); resetAppsState(options.stateDir, sid); await environment.host.disable("mcp").catch(() => {}); environment.current.mcp = null; }
            if (active.get(sid) === runner) {
              // Children outlive no turn: the coordinator's stop predicate is
              // already true here, and closing it releases every worker slot.
              if (coordinator) await coordinator.close().catch(() => {});
              active.delete(sid); permissionControls.delete(sid); liveSessions.delete(sid); pendingSessions.delete(sid); switchers.delete(sid); environment.current.session = null; environment.current.request = null; environment.current.planMode = null;
              environment.subagents.run = null; environment.subagents.background = null; environment.subagents.coordinator = null;
              if (completed && Number(value.steps ?? 0) > beforeSteps) { titles.schedule(value, runtimeProvider.boundProvider()); try { options.afterRun?.(value, runtimeProvider.boundProvider()); } catch { /* background work never fails a run */ } }
            } }
        },
      };
    },
    /** ZCode manual compaction with the session's model; null keeps the deterministic route. */
    async compactSession(session: Session, instructions: string | null, source = "http"): Promise<Row | null> {
      const sid = String(session.id), control = new AbortController();
      if (closed || active.has(sid)) return null;
      compactions.set(sid, control);
      try {
        return await manualModelCompact({ store: options.store, stateDir: options.stateDir, enabled, resolveProvider, signal: AbortSignal.any([shutdown.signal, control.signal]), onEvent: options.onEvent,
          async kernelFor(value) { const environment = await environmentFor(value); if (environment.root !== value.root) throw new Error("session workspace changed; restart the agent service"); await reconcile(environment); return environment.kernel; } }, session, instructions, source);
      } catch (error) {
        if (!control.signal.aborted) throw error;
        return { ok: true, session: sid, manual: true, source, compacted: false, reason: "stopped" };
      } finally { compactions.delete(sid); }
    },
    compaction: { active: (sid: string): boolean => compactions.has(sid), cancel(sid: string): void { compactions.get(sid)?.abort(); } },
    cancel(sid: string): boolean { return active.get(sid)?.cancel(sid) ?? false; },
    /** Apply the feature-owned state transition to the live object before aborting its model/tools. */
    async interruptSession(sid: string, mutate: (session: Session) => void): Promise<boolean> {
      const session = liveSessions.get(sid), runner = active.get(sid), pending = pendingSessions.get(sid);
      if (!session || !runner || !pending) return false;
      mutate(session); runner.cancel(sid); liveApprovals.forgetSession(sid);
      try { await pending; } finally { await options.store.save(session); }
      return true;
    },
    notifyConfigChanged(): void { observer.notify(true); },
    async refresh(): Promise<void> {
      const entries = [...environments.values()];
      await Promise.allSettled(entries.map(async (entry) => { const env = await entry.promise; await reconcile(env); }));
    },
    async dispose(): Promise<void> {
      closed = true;
      unsubscribeSwitch?.();
      unsubscribeSwitch = null;
      observer.close();
      const deferred = captureShutdownApprovals(liveApprovals.waiting(), liveSessions);
      liveApprovals.defer();
      shutdown.abort();
      for (const [sid, runner] of active) runner.cancel(sid);
      const settled = await Promise.allSettled([...environments.values()].map((entry) => entry.promise));
      const current = settled.filter((item): item is PromiseFulfilledResult<AgentEnvironment> => item.status === "fulfilled").map((item) => item.value);
      await Promise.allSettled([Promise.resolve().then(() => titles.close()), ...current.map((environment) => environment.host.dispose())]);
      await Promise.allSettled([...activeRuns]);
      await Promise.allSettled([Promise.resolve().then(() => restoreShutdownApprovals(options.store, deferred))]);
      await Promise.allSettled(current.map(async (environment) => {
        try { await environment.kernel.dispose(); } finally { try { rmSync(environment.artifacts, { recursive: true, force: true }); } catch {} }
      }));
      environments.clear();
    },
  };
  const observer = createConfigObserver({
    stateDir: options.stateDir, isClosed: () => closed, hasEnvironments: () => environments.size > 0,
    onBeforeCheck: () => { if (!enabled("sessions")) liveApprovals.defer(); },
    onRefresh: () => service.refresh(), onError: () => { for (const [sid, runner] of active) runner.cancel(sid); },
    onFallbackTick: () => evictIdle(),
  });
  let unsubscribeSwitch: (() => void) | null = options.switchBus
    ? options.switchBus.subscribe(({ reason }) => { observer.notify(reason !== "poll"); })
    : null;
  return service;
}
