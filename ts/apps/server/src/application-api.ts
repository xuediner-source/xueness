/** Assemble feature-owned APIs; the front door owns all transport guards. */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDict, pySlice } from "@xueness/contracts";
import { Context, createHttpRouter, createPluginSwitchBus, optionalAsset, type HttpRequestContext } from "@xueness/kernel";
import { createSettingsApi, createRuntimeConfigApi, declaredWorkspaceRoots, loadSettings as loadUserSettings, nativePickerCapability, PickerFailed, within } from "@xueness/plugin-settings";
import { auxiliaryModelAdmission, configurationError, createProvidersApi, declaredReasoningLevels, loadSettings, requestAuxiliaryText, savedService } from "@xueness/plugin-providers";
import { appendAcceptedQueuedTurn, closeSqliteSessionLibraries, createAttachmentsApi, createSessionRuntimeApi, createSessionsApi, createSessionsStore, createSessionRuntimeEventLog, createSessionStorageApi, createRunningActivityApi, recoverInterruptedSessions, validateSessionWorkspace, messageRevision, MediaArtifactStore, type ApprovalBuckets, type LifecycleOptions } from "@xueness/plugin-sessions";
import { createFilesHttp, createFileRewindApi, createFileBytesApi, listLevel, statWorkspaceReference } from "@xueness/plugin-files";
import { previewBytes } from "@xueness/plugin-office";
import { createMemoryHttp, createMemoryDreamApi, createOceanDreamApi, type MemoryDreamService } from "@xueness/plugin-memory";
import { createMemoryDreamDriver, createOceanDreamDriver } from './memory-dream-driver.ts';
import { createStallLog } from "@xueness/plugin-diagnostics";
import { isLink, isPyOSError, isPyValueError, NativeFileLocks, noticeSilence, PLACE_SILENT, placesAnswer, SessionStore, watchPlaces, type Session } from "@xueness/sessions";
import type { ApiDispatcher } from "./api-body.ts";
import { BUNDLED_INDEX_TOOLS } from "./api-router.ts";
import { effectivePlugins } from "./plugin-state.ts";
import { checkStateFiles } from "./state-check.ts";
import { createContextLensHttp, ownersFromManifests } from "@xueness/plugin-context_lens";
import { BUNDLED_TS_PLUGINS } from "./bundled-plugins.ts";
import { createAgentService, type AgentServiceOptions } from "./agent-service.ts";
import { applyPersistentRun, createPlanningApi, persistentSettings, publicGoal, stageGoal } from "@xueness/plugin-planning";
import { createGitApi } from "@xueness/plugin-git";
import { createHooksHttp } from "@xueness/plugin-hooks";
import { createSkillsHttp, skillPackageImporter } from "@xueness/plugin-skills";
import { rulePackImporter } from "@xueness/plugin-commands";
import { createAppsHttp, createElicitationHttp, createMcpOpsHttp, createMcpResourcesHttp, mcpPackageImporter } from "@xueness/plugin-mcp";
import { createSubagentTasksHttp, createSubagentsResourcesHttp, TaskRegistry } from "@xueness/plugin-subagents";
import { createShellSettingsApi, createShellTasksApi, LiveShellTasks } from "@xueness/plugin-shell";
import { createMcpRuntimeApi } from "@xueness/plugin-mcp";
import { legacyRuntimeConfig, validateAgentRuntimeConfig } from "./runtime-configuration.ts";
import { createNetworkHttp, fetchPage, nodeNet } from "@xueness/plugin-network";
import { toolJudgeHttpFor } from "./tool-judge-host.ts";
import { createVisionHttp } from "@xueness/plugin-vision";
import { visionTester } from "./vision-host.ts";
import { createSystemSpeech, createVoiceHttp } from "@xueness/plugin-voice";
import { createSwarmSessionApi, createSwarmSettingsHttp, memberSessionsDirectory, readSwarmSettings, swarmActivity, SwarmService } from "@xueness/plugin-swarm";
import { commandRuleIssue, createSwarmMemberRunner } from "./swarm-members.ts";
import { createExtensionsHttp, downloadIndex, textPackageStore } from "@xueness/plugin-extensions";
import { harnessImporter } from "@xueness/plugin-deepseek_harness";
import { createBrowserHandoff } from "./browser-handoff.ts";
import { currentWorker, shutdownBrowser } from "@xueness/plugin-browser";
import { createAuxText } from "./aux-text.ts";
import { createComposerFeatures } from "./composer-features.ts";
import { documentReader } from "./document-reader.ts";
import { isLoopbackAddress } from "./loopback-url.ts";
import { createHostServices } from "./host-services-http.ts";
import { createIntegrations } from "./integrations-http.ts";
import { createOptionalTavernRoleplay, observeOptionalProvider } from "./optional-integrations.ts";
import { createOptionalComfyui } from "./optional-comfyui.ts";
import { createOptionalEnsemble } from "./optional-ensemble.ts";
import { createOptionalGeodesic, GEODESIC_SESSION } from "./optional-geodesic.ts";
import { configuredModelIds, hostModels } from "./model-catalog.ts";
import { createWorkflowsAutomation } from "./workflows-http.ts";
import { createPluginManager } from "./plugin-manager-http.ts";
import { createComputerControl } from "./computer-control.ts";
import { DynamicServiceError, DynamicWorkflowService, createDynamicWorkflowApi, jobActivity, workflowActivity, WorkflowStore } from '@xueness/plugin-workflows';
import { createDynamicWorkflowDriver, readDynamicActorJournal } from './dynamic-workflow-driver.ts';
import { createPhoneRemote, type PhoneDoorHost } from "@xueness/plugin-phone_remote";

export interface ApplicationApiOptions {
  projectRoot: string;
  projectDir?: string;
  stateDir: string;
  webRuns: string;
  workspaceRoots?: readonly string[];
  /** Folders the person at this process named (the command line). Asked every time, never stored, unknown to the page. */
  ownFolders?: () => readonly string[];
  desktopToken?: string;
  /** Desktop host: Electron answers updates, the permission guide and the folder dialog over stdio. */
  desktopBridge?: DesktopBridgeLike;
  /** Desktop host: opens the phone remote's LAN door (phone_remote). */
  phoneDoor?: PhoneDoorHost;
  webappDir?: string;
  allowReal?: boolean;
  /** The Python backend's environment and working directory: declared roots resolve as it resolves them. */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** False when another process owns the cron and off-peak scheduler (the CLI). */
  scheduler?: boolean;
  /** Agent-service hooks for a terminal host: live events and its own approver. */
  agent?: Pick<AgentServiceOptions, "onEvent" | "approver" | "networkNet">;
}
export interface DesktopBridgeLike {
  request(message: Record<string, unknown>, timeoutSeconds: number): Promise<Record<string, unknown>>;
  chooseDirectory(initialRoot: string | null): Promise<string | null>;
}
export type AgentService = ReturnType<typeof createAgentService>;
export type ApplicationApi = ApiDispatcher & { close(): Promise<void>; syncPhoneRemote?(): Promise<void>; /** The desktop strip's stop button. */ stopComputerControl?(sessionId: unknown): Promise<boolean>; answerComputerControl?(sessionId: unknown, question: unknown, yes: unknown): boolean; agent: AgentService; store: SessionStore; enabled(id: string): boolean; dynamicWorkflows: DynamicWorkflowService; memoryDreams: MemoryDreamService; swarms: SwarmService };
const MAX_SWARM_ACTIVITY_CACHE = 256;
const SWARM_ACTIVITY_TTL_MS = 5 * 60 * 1000;
class NetworkPluginDisabledError extends Error {}
/** web.py desktop mode: the picker is offered while the desktop plugin is on, and opens Electron's dialog. */
function desktopPicker(bridge: DesktopBridgeLike, enabled: (id: string) => boolean): { chooser(initialRoot: string | null): Promise<string | null>; capability(): { available: boolean; platform: string } } {
  return {
    capability: () => ({ available: enabled("desktop"), platform: nativePickerCapability().platform }),
    async chooser(initialRoot) {
      try { return await bridge.chooseDirectory(initialRoot); } catch { throw new PickerFailed("native directory picker failed"); }
    },
  };
}

export async function createApplicationApi(options: ApplicationApiOptions): Promise<ApplicationApi> {
  // web.py `build_context`: one CSRF token per server process.
  const bridge = { csrfToken: randomBytes(32).toString("hex") };
  mkdirSync(options.stateDir, { recursive: true }); mkdirSync(options.webRuns, { recursive: true });
  const enabled = effectivePlugins(options.projectRoot, options.stateDir);
  const switchBus = createPluginSwitchBus();
  const env = options.env ?? process.env;
  const settingsApi = createSettingsApi({ stateDir: options.stateDir, projectDir: options.projectDir ?? options.projectRoot, webRuns: options.webRuns, enabled, listLevel,
    declaredRoots: declaredWorkspaceRoots(options.workspaceRoots ?? [], env.XUENESS_WORKSPACE_ROOTS ?? "", options.cwd ?? process.cwd()),
    maxEntries: Number.parseInt(env.XUENESS_BROWSE_MAX_ENTRIES ?? "", 10) || 1000, desktop: !!options.desktopToken,
    ...(options.desktopBridge ? desktopPicker(options.desktopBridge, enabled) : {}) });
  // `workspaces_api.allowed_roots`/`get_default_root`; a corrupt settings file still leaves the configured roots.
  const workspaces = settingsApi.workspaces;
  const stalls = createStallLog(options.stateDir, () => enabled("diagnostics"));
  const forgetPlaces = watchPlaces(() => workspaces.places());
  await placesAnswer(1500);
  const allowedRoots = (): string[] => {
    const own = options.ownFolders?.() ?? [];
    try { return [...workspaces.allowedRoots(), ...own]; } catch { return [...workspaces.allowedRoots(false), ...own]; }
  };
  const locks = new NativeFileLocks();
  const store = createSessionsStore(options.stateDir, { locks, enabled, env });
  await recoverInterruptedSessions(store, enabled);
  const providers = createProvidersApi({ stateDir: options.stateDir, enabled, allowReal: options.allowReal });
  checkStateFiles(options.stateDir, providers.store);
  const approvals: ApprovalBuckets = new Map();
  const running = new Set<string>(), activeContext = new Map<string, Record<string, unknown>>();
  const projectDir = options.projectDir ?? options.projectRoot, defaultRoot = (): string => workspaces.defaultRoot(allowedRoots());
  const browseRoots = [...workspaces.options.declaredRoots, projectDir, options.webRuns];
  const integrations = createIntegrations({ stateDir: options.stateDir, projectDir, enabled, store, locks, providers: providers.store, createRoots: () => browseRoots, env, switchBus });
  const { commands, composer } = createComposerFeatures({ projectRoot: options.projectRoot, projectDir, stateDir: options.stateDir, webRuns: options.webRuns, store, providers: providers.store,
    running, enabled, allowedRoots, offeredRoots: () => [...workspaces.offeredRoots(), ...options.ownFolders?.() ?? []], defaultRoot, allowReal: options.allowReal === true, env, remote: integrations.composerRemote, refineText: () => auxText,
    persistentMode: () => { const mode = persistentSettings(loadSettings(options.stateDir).agent); return mode.enabled && enabled("planning") ? { rounds: mode.maxRounds, minutes: mode.maxMinutes } : null; } });
  const consumePrepared = (token: string, root: string): Promise<Record<string, unknown>> => composer.consumePrepared(token, root);
  const expandCommands = composer.expandCommands;
  const media = new MediaArtifactStore(options.stateDir, locks);
  const applyGoal = (session: Session, text: string): void => { stageGoal(session, pySlice(text, 5000), { enabled, replace: true, source: "composer" }); };
  const applyPersistent = (session: Session, requested: unknown, queued = false): void => applyPersistentRun(session, requested, { settings: persistentSettings(loadSettings(options.stateDir).agent), enabled, queued });
  const taskRegistry = new TaskRegistry(), shellTasks = new LiveShellTasks();
  const listSwarmModels = () => hostModels(providers.store);
  const judgeProvider = (selection: { providerId: string; model: string | null }) => providers.resolve({ ...selection, reasoningEffort: null });
  const dynamicDriver = createDynamicWorkflowDriver({
    stateDir: options.stateDir, store, enabled, listModels: listSwarmModels,
    resolveProvider: (providerId, model) => providers.resolve({ providerId, model, reasoningEffort: null }),
  });
  const dynamicWorkflows = new DynamicWorkflowService({ stateDir: options.stateDir, enabled, driver: dynamicDriver, allowRealHost: () => options.allowReal === true,
    owner: async sid => {
      const session = await store.load(sid);
      try { await validateSessionWorkspace({ store, stateDir: options.stateDir, webRuns: options.webRuns, projectDir, enabled, allowedRoots }, session); }
      catch { throw new DynamicServiceError(403, 'workspace is not authorized'); }
      return session;
    }, answerActor: dynamicDriver.answer, actorJournal: (run, actor) => readDynamicActorJournal(options.stateDir, enabled, run, actor, locks) });
  const dynamicWorkflowApi = createDynamicWorkflowApi(dynamicWorkflows);
  if (options.scheduler !== false && enabled("workflows")) setImmediate(() => { try { dynamicWorkflows.recoverLost(); } catch { /* the page still offers it by hand */ } });
  const swarmActivityCache = new Map<string, { stamp: string; at: number; activity: string }>();
  const setSwarmActivity = (key: string, entry: { stamp: string; at: number; activity: string }): void => {
    swarmActivityCache.delete(key);
    while (swarmActivityCache.size >= MAX_SWARM_ACTIVITY_CACHE) {
      const oldest = swarmActivityCache.keys().next().value;
      if (oldest === undefined) break;
      swarmActivityCache.delete(oldest);
    }
    swarmActivityCache.set(key, entry);
  };
  // Swarm members run only where real model calls are allowed; a member without its own model uses its conversation's.
  const swarms: SwarmService = new SwarmService({ stateDir: options.stateDir, enabled, settings: () => readSwarmSettings(options.stateDir),
    foldCase: process.platform === "win32", commandIssue: commandRuleIssue,
    runner: options.allowReal === true ? createSwarmMemberRunner({ stateDir: options.stateDir, enabled, shellTasks, service: () => swarms, listModels: listSwarmModels, judgeProvider, resolveProvider: async (choice, parentId) => {
      const saved = ((await store.load(parentId)).model_selection ?? {}) as Record<string, unknown>;
      const text = (value: unknown): string | null => typeof value === "string" && value ? value : null;
      return agent.resolveProvider(choice ? { providerId: choice.providerId, model: choice.model, reasoningEffort: null } : { providerId: text(saved.provider_id), model: text(saved.model), reasoningEffort: text(saved.reasoning_effort) }, parentId) as never;
    } }) : null });
  swarms.recoverInterrupted();
  const workflowsAutomation = createWorkflowsAutomation({ profiles: providers.store, subscribe: sync => switchBus.subscribe(sync), projectRoot: options.projectRoot, projectDir, stateDir: options.stateDir, webRuns: options.webRuns, enabled, store, allowedRoots, allowReal: options.allowReal === true, env, ...(options.scheduler === false ? { scheduler: false } : {}) });
  // The Tavern's story memory asks the chat's own model in the background, only where real model calls are allowed.
  const tavernRoleplay = createOptionalTavernRoleplay({ stateDir: options.stateDir, enabled, env: process.env, ...options.allowReal === true ? {
    text: (provider, prompt, signal, maxOutputTokens) => requestAuxiliaryText(provider, prompt, signal, { admission: auxiliaryModelAdmission(options.stateDir), maxOutputTokens, timeoutMs: 180_000, maxChars: 40_000 }) } : {} });
  const computer = createComputerControl({ ...(options.desktopBridge ? { bridge: options.desktopBridge } : {}), waiting: (sid) => sid === GEODESIC_SESSION ? !!geodesic.working()?.question : agent.liveApprovals.waiting(sid).length > 0,
    question: (sid) => sid === GEODESIC_SESSION ? geodesic.working()?.question ?? null : null, step: (sid) => sid === GEODESIC_SESSION ? geodesic.working()?.step ?? null : null, answer: (_sid, id, yes) => geodesic.answer(id, yes), plugin: (sid) => sid === GEODESIC_SESSION ? "geodesic" : null,
    title: async (sid) => { if (sid === GEODESIC_SESSION) { const work = geodesic.working(); return work ? [work.by, work.title].filter(Boolean).join("：") : ""; } const session = await store.load(sid); return String(session.title || session.task || ""); },
    // The same stop as in the conversation; then what is under way is broken off at once.
    stop: async (sid) => { if (sid === GEODESIC_SESSION) { geodesic.stop(); return; } await sessions.dispatch("POST", ["api", "sessions", sid, "stop"], {}, {}); agent.cancel(sid); } });
  const agent = createAgentService({ ...options.agent, switchBus, desktopControl: computer.control, extensions: () => [tavernRoleplay.afterViews], viewExtensions: (_session, _policy, tools) => [tavernRoleplay.beforeViews, ensemble.extension(tools)], sessionRules: (session, tools) => ensemble.rules(session, tools), afterRun: (session, provider) => { ensemble.ran(session); tavernRoleplay.afterRun(session as Record<string, unknown>, provider); }, store, stateDir: options.stateDir, configEnv: env, enabled, approvals, mediaStore: media, desktopComputerUse: !!options.desktopToken && !!options.desktopBridge, allowModelRequests: options.allowReal, taskRegistry, shellTasks, workflowLauncher: workflowsAutomation.launcher, dynamicWorkflows, swarms, swarmModels: listSwarmModels, judgeProvider, visionProvider: judgeProvider, configuredModels: () => configuredModelIds(providers.store),
    preparedRemote: integrations.preparedRemote,
    appendQueued: async (session, item) => {
      await appendAcceptedQueuedTurn({ store, stateDir: options.stateDir, webRuns: options.webRuns, enabled, applyGoal, expandCommands }, session, item);
      if (session.persistent_mode === true) applyPersistent(session, true);
    },
    resolveProvider(selection, sid) {
      // Opaque conversation identity preserves subscription thread continuity.
      const provider = providers.resolve(selection);
      integrations.bindSession(provider, sid);
      return observeOptionalProvider({ stateDir: options.stateDir, enabled, env }, provider, sid, selection.providerId);
    } });
  const auxText = createAuxText({ stateDir: options.stateDir, allowReal: options.allowReal === true, resolveProvider: agent.resolveProvider });
  const comfyui = createOptionalComfyui({ stateDir: options.stateDir, enabled, env, switchBus, profiles: providers.store, ...options.allowReal === true ? { resolveProvider: agent.resolveProvider } : {} });
  // What the Mac's own speech recognition runs in; it ends with the server.
  const speech = Context.create({ name: "voice", onError: () => undefined });
  const geodesic = createOptionalGeodesic({ stateDir: options.stateDir, enabled, switchBus, profiles: providers.store, control: computer.control, ...options.desktopToken && options.desktopBridge ? { bridge: options.desktopBridge } : {}, ...options.allowReal === true ? { resolveProvider: agent.resolveProvider } : {} });
  const ensemble = createOptionalEnsemble({ stateDir: options.stateDir, webRuns: options.webRuns, enabled, switchBus, profiles: providers.store, store, allowReal: options.allowReal === true, running, sessions: (method, parts, data) => sessions.dispatch(method, parts, {}, data) as never, approvals: () => agent.liveApprovals.waiting(), cancel: (sid) => { agent.cancel(sid); },
    agentSettings: () => { const section = loadSettings(options.stateDir).agent; return isDict(section) ? section : {}; }, folders: () => workspaces.offeredRoots(), permitted: (path) => workspaces.resolveAllowed(path, true, allowedRoots()), screen: () => geodesic.screen(), ...options.allowReal === true ? { resolveProvider: agent.resolveProvider } : {} });
  /** A task is running in this folder or below it. */
  const busyRoot = (root: string): boolean => [...running].some((sid) => { try { const at = store.readJournal(sid).root; return typeof at === "string" && within(resolve(at), resolve(root)); } catch { return false; } });
  const lifecycle: LifecycleOptions = { store, stateDir: options.stateDir, enabled, allowReal: options.allowReal === true,
    approvals, liveApprovals: agent.liveApprovals, running, activeContext, resolveProvider: agent.resolveProvider, createRunner: agent.createRunner, compaction: agent.compaction, knownTools: agent.knownTools, tasks: (sid) => taskRegistry.list(sid),
    supports: (session, request) => agent.supports(session, request), goalView: publicGoal, presentation: (session) => tavernRoleplay.presentation(session as Record<string, unknown>) ?? ensemble.speaker(session), settings: () => loadSettings(options.stateDir), applyPersistent, runQueue: (session, _policy, run) => run(session), checkRemote: integrations.checkRemote };
  const attachmentOptions = { store, stateDir: options.stateDir, webRuns: options.webRuns, projectDir, enabled,
    allowedRoots, documentText: () => documentReader(enabled) };
  const attachments = createAttachmentsApi(attachmentOptions);
  const runtime = createSessionRuntimeApi({ store, stateDir: options.stateDir, enabled, running, activeContext, resolveProvider: agent.resolveProvider, activeProvider: agent.activeProvider, permissionControl: agent.permissionControl,
    levels: (selection) => declaredReasoningLevels(providers.store, selection.provider_id as string | null, selection.model as string | null), configurationError,
    ...options.allowReal === true ? { modelCompact: (session: Session, instructions: string | null, source: string) => agent.compactSession(session, instructions, source) } : {}, defaultApi: (method, data) => providers.dispatch(method, ["api", "providers", "default"], {}, data) });
  const sessions = createSessionsApi({ ...attachmentOptions,
    enabled, running, lifecycle, consumePrepared, preparedRemote: integrations.preparedRemote, checkRemote: integrations.checkRemote, indexRemoteSummary: integrations.remoteSummary,
    indexTools: () => BUNDLED_INDEX_TOOLS,
    rememberWorkspace: (root) => workspaces.remember(root), expandCommands,
    applyGoal,
    featureApis: [attachments, runtime, dynamicWorkflowApi,
      createRunningActivityApi({ enabled, sources: { subagents: () => taskRegistry.list(), swarms: swarmActivity(swarms), workflows: workflowActivity(dynamicWorkflows), commands: () => shellTasks.rows(), jobs: jobActivity(() => new WorkflowStore(options.stateDir)), gateways: integrations.gateways, control: computer.activity } }),
      createSwarmSessionApi({ service: swarms, enabled, listModels: listSwarmModels, owner: async sid => { const session = await store.load(sid); await validateSessionWorkspace(attachmentOptions, session); return session; },
        journal: async (record, member) => member.sessionId ? (((await createSessionsStore(memberSessionsDirectory(options.stateDir, record.id), { locks, enabled }).load(member.sessionId)).messages ?? []) as Record<string, unknown>[]).slice(-60).map(row => ({ role: row.role, content: typeof row.content === "string" ? row.content.slice(0, 2000) : "", tools: Array.isArray(row.tool_calls) ? row.tool_calls.map(call => String((call as { function?: { name?: unknown } }).function?.name ?? "")) : [] })) : [],
        activities: async (record) => {
          const mStore = createSessionsStore(memberSessionsDirectory(options.stateDir, record.id), { locks, enabled });
          const out: Record<string, { activity: string }> = {};
          const now = Date.now();
          for (const m of record.members) {
            if (!m.sessionId) continue;
            // The panel polls this. A member's transcript is read again only after it ran a turn, or every 2 s while it is running.
            const stamp = `${m.turns}:${m.lastActiveAt ?? ""}`, cached = swarmActivityCache.get(m.sessionId);
            if (cached && now - cached.at < SWARM_ACTIVITY_TTL_MS && cached.stamp === stamp && (m.state !== "active" || now - cached.at < 2000)) { if (cached.activity) out[m.name] = { activity: cached.activity }; continue; }
            setSwarmActivity(m.sessionId, { stamp, at: now, activity: "" });
            try {
              const rows = ((await mStore.load(m.sessionId)).messages ?? []) as Record<string, unknown>[];
              const last = [...rows].reverse().find((r) => r.role === "assistant");
              if (!last) continue;
              const calls = Array.isArray(last.tool_calls) ? last.tool_calls.map((c) => String((c as { function?: { name?: unknown } }).function?.name ?? "")).filter(Boolean) : [];
              const snippet = calls.length ? `Using ${calls.slice(-2).join(", ")}` : typeof last.content === "string" ? last.content.trim().slice(0, 140) : "";
              if (snippet) { out[m.name] = { activity: snippet }; setSwarmActivity(m.sessionId, { stamp, at: now, activity: snippet }); }
            } catch { /* ignore unreadable member session */ }
          }
          return out;
        } }),
      createContextLensHttp({ store, enabled, live: sid => activeContext.get(sid)?.active_session as Session ?? null, owners: ownersFromManifests(BUNDLED_TS_PLUGINS) }),
      createMcpRuntimeApi({ store, enabled, validateSession: session => validateSessionWorkspace(attachmentOptions, session), snapshot: sid => agent.mcpSnapshot(sid) }),
      createFileBytesApi({ store, stateDir: options.stateDir, enabled, validateSession: session => validateSessionWorkspace(attachmentOptions, session) }),
      createSessionStorageApi({ ...attachmentOptions, env }),
      createFileRewindApi({ store, stateDir: options.stateDir, enabled, revision: messageRevision, validateSession: session => validateSessionWorkspace(attachmentOptions, session), onApplied: (session, result) => { createSessionRuntimeEventLog(options.stateDir, String(session.id)).append({ type: 'FileRewound', payload: { messageId: result.messageId, paths: result.restored, operationIds: result.operationIds } }); } }),
      createPlanningApi({ store, enabled, running, interruptSession: agent.interruptSession }), createGitApi({ store, stateDir: options.stateDir, enabled, allowedRoots, validateSession: session => validateSessionWorkspace(attachmentOptions, session as Session), rememberWorkspace: (root) => workspaces.remember(root), worktreeDirectory: join(options.webRuns, "worktrees"), busy: busyRoot,
        ...auxText ? { draftText: (session, prompt, maxOutputTokens) => auxText(isDict(session.model_selection) ? session.model_selection : {}, String(session.id), prompt, maxOutputTokens) } : {} })], referenceStat: (root, path) => enabled("files") ? statWorkspaceReference(root, path) : null,
    defaultRoot, allowedRoots });
  // Tab open reads `workspaceRoots.map` on each request. A Proxy keeps grants
  // remembered after startup (Python `allowed_roots`) without snapshotting them.
  const browserRoots = new Proxy([] as string[], { get(_target, property) {
    const values = allowedRoots();
    if (property === Symbol.iterator) return values[Symbol.iterator].bind(values);
    const member = values[property as keyof string[]];
    return typeof member === "function" ? (member as (...args: never[]) => unknown).bind(values) : member;
  } });
  const browserHandoff = createBrowserHandoff({ stateDir: options.stateDir, enabled, running, desktop: !!options.desktopToken, projectDir, webRuns: options.webRuns, workspaceRoots: browserRoots });
  const sessionWorkspaceRoots = (): string[] => {
    if (isLink(store.directory)) return [];
    let names: string[];
    try { names = readdirSync(store.directory).filter((name) => /^[0-9a-f]{32}\.json$/.test(name)); }
    catch { return []; }
    const roots: string[] = [];
    for (const name of names) {
      try {
        const root = store.readJournal(name.slice(0, -5)).root;
        if (typeof root === "string") roots.push(root);
      } catch (error) { if (isPyOSError(error) || isPyValueError(error)) continue; throw error; }
    }
    return roots;
  };
  const fencedRoots = (): string[] => [options.webRuns, projectDir, ...allowedRoots()];
  const memoryHttp = createMemoryHttp({ stateDir: options.stateDir, enabled, projectDir, env, workspaceRoots: workspaces.options.declaredRoots, selectedRoots: () => workspaces.selectedRoots(), sessionRoots: sessionWorkspaceRoots });
  const dreamPorts = { stateDir: options.stateDir, enabled: (id: string) => enabled(id) && (id !== 'memory' || (loadUserSettings(options.stateDir).general as { memoryEnabled?: boolean } | undefined)?.memoryEnabled !== false), allowRealHost: options.allowReal === true, allowedRoots: fencedRoots, store,
    validateSession: (session: Parameters<typeof validateSessionWorkspace>[1]) => validateSessionWorkspace(attachmentOptions, session), resolveProvider: agent.resolveProvider };
  const memoryDreams = createMemoryDreamDriver({ ...dreamPorts, memoryHttp });
  const memoryDreamApi = createMemoryDreamApi(memoryDreams);
  const oceanDreams = createOceanDreamDriver(dreamPorts);
  const oceanDreamApi = createOceanDreamApi(oceanDreams, { allowedRoots: fencedRoots });
  const filesHttp = createFilesHttp({ enabled, allowedRoots, listRoots: browseRoots, createRoots: browseRoots, maxEntries: workspaces.options.maxEntries, officePreview: (data, suffix) => previewBytes(data, suffix),
    validateSession: session => validateSessionWorkspace(attachmentOptions, session as unknown as Session),
    loadSession: async (sid) => { const session = await store.load(sid); return typeof session.id === "string" && typeof session.root === "string" ? { id: session.id, root: session.root, remote_connection: session.remote_connection, permission_mode: session.permission_mode, mode: session.mode } : null; } });
  const hooksHttp = createHooksHttp({ stateDir: options.stateDir, webRuns: options.webRuns, projectDir, enabled, allowedRoots });
  const skillsHttp = createSkillsHttp({ stateDir: options.stateDir, webRuns: options.webRuns, projectDir, enabled, allowedRoots });
  const mcpResources = createMcpResourcesHttp({ stateDir: options.stateDir, enabled });
  const mcpOps = createMcpOpsHttp({ stateDir: options.stateDir, enabled, projectDir, webRuns: options.webRuns, allowedRoots });
  const elicitationHttp = createElicitationHttp({ stateDir: options.stateDir, enabled });
  const appsHttp = createAppsHttp({ stateDir: options.stateDir, enabled });
  const subagentResources = createSubagentsResourcesHttp({ stateDir: options.stateDir, enabled });
  const subagentTasks = createSubagentTasksHttp({ stateDir: options.stateDir, enabled, store, projectDir, webRuns: options.webRuns, allowedRoots, registry: taskRegistry,
    cancelEnabled: () => { const section = loadUserSettings(options.stateDir).agent; return section !== null && typeof section === "object" && !Array.isArray(section) && (section as { subagentCancelOneEnabled?: unknown }).subagentCancelOneEnabled === true; },
    authorize: () => null });
  const runtimeConfigApiForRequest = (includeLegacy = true) => createRuntimeConfigApi({ stateDir: options.stateDir, enabled, env, userDefaults: includeLegacy ? legacyRuntimeConfig(options.stateDir) : undefined, validate: validateAgentRuntimeConfig,
    resolveRoot: root => { try { return workspaces.resolveAllowed(root ?? defaultRoot(), true); } catch { throw new TypeError("workspace root not permitted"); } } });
  const runtimeConfigApi = runtimeConfigApiForRequest(false);
  const shellHttp = createShellSettingsApi({ stateDir: options.stateDir, enabled }), shellTasksHttp = createShellTasksApi({ tasks: shellTasks, enabled });
  const networkHttp = createNetworkHttp({ stateDir: options.stateDir, enabled, env });
  const swarmSettingsHttp = createSwarmSettingsHttp({ stateDir: options.stateDir, enabled });
  const toolJudgeHttp = toolJudgeHttpFor(store, enabled, options.allowReal === true ? { resolveProvider: judgeProvider } : undefined);
  const visionHttp = createVisionHttp({ stateDir: options.stateDir, enabled, ...(options.allowReal === true ? { ask: visionTester(options.stateDir, judgeProvider) } : {}) });
  const catalogNet = nodeNet();
  const extensionsHttp = createExtensionsHttp({ stateDir: options.stateDir, projectRoot: options.projectRoot, enabled, env, locks, importers: [skillPackageImporter({ stateDir: options.stateDir }), rulePackImporter({ store: textPackageStore(options.stateDir, "cursor-rules") }), mcpPackageImporter({ stateDir: options.stateDir }), harnessImporter({ stateDir: options.stateDir })], writeResource: (kind, data) => (kind === "skills" ? skillsHttp : kind === "hooks" ? hooksHttp : commands).dispatch("POST", ["api", "resources", kind], {}, data), optionalChanged: async () => { await switchBus.emit({ reason: "optional" }); await integrations.syncOptional(); }, downloadIndex, fetchUrl: async (url) => {
    if (!enabled("network")) throw new NetworkPluginDisabledError("plugin disabled or dependency unavailable: network");
    const page = await fetchPage(catalogNet, url);
    return { output: typeof page.output === "string" ? page.output : "", truncated: page.truncated === true };
  } });
  const hostServices = createHostServices({ stalls: stalls.list, schedulerStatus: workflowsAutomation.schedulerStatus, stateDir: options.stateDir, enabled, store, allowedRoots, resolveAllowed: (value) => workspaces.resolveAllowed(value), taskRegistry, sessionsRunning: () => running.size > 0, switchBus, ...(options.desktopBridge ? { desktopBridge: options.desktopBridge } : {}), ...(options.desktopToken ? { desktopToken: options.desktopToken } : {}), ...(options.webappDir ? { webappDir: options.webappDir } : {}) });
  const phoneRemote = createPhoneRemote({ stateDir: options.stateDir, enabled, ...(options.phoneDoor ? { door: options.phoneDoor } : {}) });
  const pluginManager = createPluginManager({
    projectRoot: options.projectRoot, stateDir: options.stateDir, locks, enabled,
    onChanged: async (remote, pluginId) => {
      await switchBus.emit({ reason: "toggle", remote, ...(pluginId ? { pluginId } : {}) });
      if (remote) { const t = setTimeout(() => { void phoneRemote.sync(); }, 20); t.unref(); }
      else await phoneRemote.sync();
    },
  });
  const onConfigMutation = (method: string): void => {
    if (method === "GET") return;
    agent.notifyConfigChanged();
    void integrations.syncOptional().catch(() => {});
  };
  let browserStopping = false;
  // React immediately to switch/optional events, and keep a 1s unref fallback poller for out-of-process state writes.
  switchBus.subscribe(() => {
    try {
      if (!enabled("browser") && !browserStopping && currentWorker(options.stateDir)) {
        browserStopping = true;
        void shutdownBrowser(options.stateDir).catch(() => {}).finally(() => { browserStopping = false; });
      }
      hostServices.sweep();
    } catch { /* plugin state unreadable: the next tick retries */ }
  });
  switchBus.startPolling({ intervalMs: 1000, unref: true });

  const router = createHttpRouter<HttpRequestContext>([
    {
      id: "settings", routes: settingsApi.routes, owns: settingsApi.owns, lossless: settingsApi.lossless,
      dispatch: async (m, p, q, d, req) => { const r = await settingsApi.dispatch(m, p, q, d, { loopback: isLoopbackAddress((req?.remoteAddress ?? "").split("%")[0]!) }); onConfigMutation(m); return r; },
    },
    phoneRemote, memoryDreamApi, oceanDreamApi,
    { id: "pluginManager", routes: pluginManager.routes, owns: pluginManager.owns, dispatch: async (m, p, q, d, req) => { const r = await pluginManager.dispatch(m, p, q, d, req); onConfigMutation(m); return r; } },
    { id: "browserHandoff", owns: browserHandoff.owns, dispatch: (m, p, q, d) => browserHandoff.dispatch(m, p, m === "GET" && Object.keys(q).length ? { ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v.at(-1) === "true" ? true : v.at(-1) === "false" ? false : v.at(-1)])), ...d } : d) },
    commands, composer, hooksHttp, skillsHttp, mcpResources, mcpOps, elicitationHttp,
    { id: "apps", routes: appsHttp.routes, owns: appsHttp.owns, dispatch: (m, p, q, d, req) => appsHttp.dispatch(m, p, q, d, req?.signal) },
    subagentResources, subagentTasks,
    {
      id: "runtimeConfig", routes: runtimeConfigApi.routes, owns: runtimeConfigApi.owns,
      dispatch: async (m, p, q, d) => { const r = await (enabled("settings") ? runtimeConfigApiForRequest() : runtimeConfigApi).dispatch(m, p, q, d); onConfigMutation(m); return r; },
    },
    { id: "shellTasks", ...shellTasksHttp }, { id: "shell", routes: shellHttp.routes, owns: shellHttp.owns, dispatch: async (m, p, q, d) => { const r = await shellHttp.dispatch(m, p, q, d); onConfigMutation(m); return r; } },
    networkHttp, swarmSettingsHttp, toolJudgeHttp, visionHttp, createVoiceHttp({ stateDir: options.stateDir, enabled, system: createSystemSpeech(speech), readsIn: () => loadSettings(options.stateDir).language, allowReal: options.allowReal === true, saved: (selection) => savedService(providers.store, selection, "transcription") }), memoryHttp, filesHttp,
    {
      id: "extensions", routes: extensionsHttp.routes, owns: extensionsHttp.owns, lossless: extensionsHttp.lossless,
      dispatch: async (m, p, q, d) => {
        try { const r = await extensionsHttp.dispatch(m, p, q, d); onConfigMutation(m); return r; }
        catch (error) { if (error instanceof NetworkPluginDisabledError) return [403, { error: error.message, plugin: "network" }]; throw error; }
      },
    },
    hostServices, integrations, comfyui, geodesic.http, ensemble.http, workflowsAutomation, providers, sessions,
  ]);
  let closing: Promise<void> | null = null;
  return {
    agent, store, enabled, dynamicWorkflows, memoryDreams, swarms,
    syncPhoneRemote: () => phoneRemote.sync(),
    stopComputerControl: (sessionId) => computer.stop(sessionId),
    answerComputerControl: (sessionId, question, yes) => computer.answer(sessionId, question, yes),
    asset: (name: string): Buffer | null => enabled("extensions") ? optionalAsset(options.stateDir, name, (id) => enabled(id)) : null,
    csrfToken: bridge.csrfToken,
    routes: router.routes,
    owns: (method, parts) => router.owns(method, parts),
    lossless: (method, parts) => router.lossless(method, parts),
    async dispatch(method, parts, query, data, request) {
      const ended = stalls.begin(method, parts, query);
      try {
        await placesAnswer();
        // "not permitted" would send people looking for a mistake of theirs.
        return await noticeSilence(() => router.dispatch(method, parts, query, data, request), (reply) => (reply?.[0] ?? 0) >= 400, [503, { error: PLACE_SILENT, code: "folder_silent" }]);
      } finally { ended(); }
    },
    close() {
      return closing ??= (async () => {
        switchBus.dispose();
        forgetPlaces(); stalls.close(); computer.close();
        await Promise.allSettled([
          Promise.resolve().then(() => phoneRemote.close()),
          Promise.resolve().then(() => tavernRoleplay.close()),
          Promise.resolve().then(() => swarms.close()),
          Promise.resolve().then(() => hostServices.close()),
          shutdownBrowser(options.stateDir),
          Promise.resolve().then(() => integrations.close()),
          Promise.resolve().then(() => comfyui.close?.()),
          Promise.resolve().then(() => geodesic.http.close?.()),
          Promise.resolve().then(() => speech.dispose()),
          Promise.resolve().then(() => ensemble.http.close?.()),
          Promise.resolve().then(() => memoryDreams.close()),
          Promise.resolve().then(() => oceanDreams.close()),
          Promise.resolve().then(() => dynamicWorkflows.close()),
          Promise.resolve().then(() => agent.dispose()),
          Promise.resolve().then(() => workflowsAutomation.close()),
        ]);
        await Promise.allSettled([
          Promise.resolve().then(() => closeSqliteSessionLibraries(options.stateDir)),
          Promise.resolve().then(() => locks.close()),
        ]);
      })();
    },
  };
}
