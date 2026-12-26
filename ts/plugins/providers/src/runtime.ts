/** Providers-owned lightweight behavior plugged into the shared agent driver. */
import { isDict } from "@xueness/contracts";
import { wireName, type AgentContext, type AgentExtension, type ModelRequest, type Row } from "@xueness/agent";
import { finishReason, incompleteReason, normalizeNative } from "@xueness/providers";
import { observeUsage, providerKey, runtimeOptions, type RuntimeProvider } from "./runtime-budget.ts";
import { measurePrefixReuse } from "./runtime-prefix.ts";
import { promptView } from "./runtime-prompt.ts";
import { decodeTextResponse, partialAnswer, runtimeToolName, streamAnswerText, textMessages } from "./runtime-protocol.ts";
import { selectRuntimeTools, touchRuntimeTool, type RuntimeToolPolicy } from "./runtime-tools.ts";
import { flushDiscoveredToolsAnnouncement, hydrateDiscoveredTools, noteCallableTools, refuseHiddenTool, toldAboutTool } from "./tool-search.ts";

export * from "./runtime-budget.ts";
export * from "./runtime-prompt.ts";
export * from "./runtime-protocol.ts";
export * from "./runtime-tools.ts";
export * from "./runtime-window.ts";
export * from "./runtime-prefix.ts";

export interface LightweightRuntimeOptions {
  toolPolicy?: (context: AgentContext) => RuntimeToolPolicy;
  /** Live kernel tool names for C-TOOL-05 discovery-window hydration. */
  discoveredCatalog?: () => readonly string[];
}
export function lightweightRuntimeExtension(config: LightweightRuntimeOptions = {}): AgentExtension {
  const active = (context: AgentContext): boolean => (context.session.runtime_profile ?? context.provider.runtimeProfile) === "lightweight";
  const attempts = new WeakMap<Row, { overflow: boolean; tools: Row[]; catalog?: Row[]; fixed?: ReadonlySet<string>; late?: ReadonlySet<string>; extraAttempt?: boolean }>();
  const build = (context: AgentContext, request: ModelRequest, shrink = 1): ModelRequest => {
    const provider = context.provider as RuntimeProvider;
    const policy = config.toolPolicy?.(context) ?? {};
    const [catalog, tools] = selectRuntimeTools(request.tools, context.session, provider, policy);
    // F02.01: the registry catalog (kernel.tools, including `shouldDefer` tools) stays intact for
    // discovery (F02.02); this request-side catalog carries only what the schema source exposed,
    // and the selected view below is the lightweight exposure decision. Search and call admission
    // read the same catalog, so what the model is told about and what runs cannot drift apart.
    noteCallableTools(context.session, catalog.map((tool) => { const name = runtimeToolName(tool); return [name, provider.toolCalling === "json" ? name : wireName(name)] as const; }));
    const historyWindow = isDict(context.session.runtime_history_window) ? { ...context.session.runtime_history_window } : {};
    const [messages, stats, listed] = promptView(request.messages, tools, provider, { maxChars: context.options.maxChars,
      maxTokens: context.options.maxTokens, shrink, systemPrompt: request.systemPrompt, repair: request.repair, hostInstructions: request.hostInstructions,
      calibration: context.session.runtime_budget_calibration, historyWindow, injected: request.injected });
    context.session.runtime_history_window = historyWindow;
    const state = attempts.get(context.session) ?? { overflow: false, tools: [] }; state.tools = tools; state.catalog = catalog; state.late = new Set(tools.filter((schema) => !listed.includes(schema)).map(runtimeToolName)); state.fixed = new Set([...policy.alwaysLoad ?? [], ...policy.deferred ?? []]); attempts.set(context.session, state);
    // Measured on what is sent: JSON tool mode sends plain text messages and no `tools` field.
    const outgoing = provider.toolCalling === "json" ? textMessages(messages) : messages;
    const prefix = measurePrefixReuse(context.session.runtime_prefix_trace, providerKey(provider), outgoing, provider.toolCalling === "json" ? [] : listed);
    context.session.runtime_prefix_trace = prefix.trace;
    context.session.runtime_budget = { ...stats, ...prefix.stats };
    // A JSON call names any selected tool; a native call reaches a late one through the envelope or its admission.
    return { ...request, messages: outgoing, tools: provider.toolCalling === "json" ? tools : listed };
  };
  return {
    id: "providers", capabilities: ["providers.lightweight"], preserveJournal: active,
    beforeRun(context) {
      // C-TOOL-05: revalidate the persisted discovery window against the live catalog and
      // flush the one-time hidden announcement before the runtime toolset is assembled.
      const discoveredCatalog = config.discoveredCatalog?.() ?? [];
      if (discoveredCatalog.length) hydrateDiscoveredTools(context.session, discoveredCatalog);
      flushDiscoveredToolsAnnouncement(context.session);
      if (!active(context)) return;
      const provider = context.provider as RuntimeProvider;
      const options = runtimeOptions(provider);
      context.session.runtime_profile = "lightweight"; context.session.lightweight_options = { ...options };
      context.options.maxSteps = Math.min(context.options.maxSteps ?? options.stepLimit as number, options.stepLimit as number);
      attempts.set(context.session, { overflow: false, tools: [] });
      return options.wallTimeSeconds ? { deadlineSeconds: options.wallTimeSeconds as number } : undefined;
    },
    prepareRequest(context, request) {
      if (!active(context)) return request;
      const state = attempts.get(context.session); if (state) state.extraAttempt = false;
      const options = runtimeOptions(context.provider as RuntimeProvider);
      return build(context, request, context.session.runtime_context_recovery === true ? options.overflowRetryRatio as number : 1);
    },
    retryRequest(context, request, error) {
      if (!active(context)) return null;
      const options = runtimeOptions(context.provider as RuntimeProvider);
      const state = attempts.get(context.session);
      if (!options.overflowRetry || state?.overflow || !(error && typeof error === "object" && "contextOverflow" in error && error.contextOverflow === true)) return null;
      if (state) { state.overflow = true; state.extraAttempt = true; }
      const retried = build(context, { ...request, messages: context.session.messages as Row[] }, options.overflowRetryRatio as number);
      (context.session.runtime_budget as Row).overflowRetry = true;
      return retried;
    },
    streamText(context, accumulated) { return active(context) && context.provider.toolCalling === "json" ? streamAnswerText(accumulated) : accumulated; },
    afterModelResponse(context, response) {
      if (!active(context)) return response;
      const state = attempts.get(context.session);
      if (state?.extraAttempt && typeof response._request_attempts === "number" && Number.isInteger(response._request_attempts) && response._request_attempts > 0) response = { ...response, _request_attempts: response._request_attempts + 1 };
      const incomplete = incompleteReason(finishReason(response._finish_reason), response._usage, context.provider);
      observeUsage(context.session, context.provider as RuntimeProvider, response._usage);
      if (incomplete) {
        if (incomplete === "context_limit") context.session.runtime_context_recovery = true;
        return { ...response, content: partialAnswer(response, context.provider.toolCalling === "json"), tool_calls: [] };
      }
      delete context.session.runtime_context_recovery;
      // A JSON call may name any tool of this request's catalog; `admitTool` decides about one outside the view.
      return context.provider.toolCalling === "json" ? decodeTextResponse(response, state?.catalog ?? state?.tools ?? [])
        : normalizeNative(response, Object.keys(isDict(context.session.results) ? context.session.results : {})) as Row;
    },
    admitTool(context, name) {
      if (!active(context)) return null;
      const state = attempts.get(context.session), schema = state?.catalog?.find((item) => runtimeToolName(item) === name);
      // Part of this request's view, only described at its end instead of in the function list: whatever put it there
      // (a search, the task's words, a started sub-agent, a registered delivery) already decided.
      if (schema && state?.late?.has(name)) { if (!state.fixed?.has(name)) touchRuntimeTool(context.session, context.provider as RuntimeProvider, name); return true; }
      if (!schema || state?.fixed?.has(name)) return null;
      if (!runtimeOptions(context.provider as RuntimeProvider).maxDiscoveredTools) return null;
      const told = toldAboutTool(context.session, name);
      touchRuntimeTool(context.session, context.provider as RuntimeProvider, name);
      return told ? true : refuseHiddenTool(name, schema);
    },
    afterTool(context, call, result) {
      // Used tools are the last to leave the view (only ones this request's catalog really offers).
      const state = attempts.get(context.session);
      if (active(context) && !state?.fixed?.has(call.name) && state?.catalog?.some((item) => runtimeToolName(item) === call.name)) touchRuntimeTool(context.session, context.provider as RuntimeProvider, call.name);
      return result;
    },
    close(context) { attempts.delete(context.session); },
  };
}
