import { isDict } from "@xueness/contracts";
import { LIGHTWEIGHT_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW } from "@xueness/providers";
import { runtimeOptions, type RuntimeProvider } from "./runtime-budget.ts";
import { runtimeToolName } from "./runtime-protocol.ts";
type Row = Record<string, unknown>;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The person's latest message; host reminders are also `role: "user"` and must not take tools out of the view. */
function latestTask(session: Row): string {
  const row = (Array.isArray(session.messages) ? session.messages : []).filter(isDict)
    .findLast((message) => message.role === "user" && !message._meta_source && message._discovered_tools !== true && message._input_kind !== "background_notice" && message._input_kind !== "host_guidance");
  const content = row ? row.content : "";
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter(isDict).filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n") : "";
}

/** Tools a lightweight request starts with, before discovery. */
export function baseRuntimeTools(session: Row, provider: RuntimeProvider): Set<string> {
  const options = runtimeOptions(provider);
  // `deferred_tool_call` rides with `tool_search`: no discovery surface, no deferred envelope.
  // `glob` starts in the writable view too: without a file-search tool, models list files through `exec`
  // (half of spark-x2.6's commands in the 2026-11-14 benchmark), costing a round trip and inviting shell mistakes.
  let base = new Set(session.read_only ? ["read", "list", "glob", "grep", "tool_search", "tool_result_read", "deferred_tool_call"] : ["read", "write", "edit", "glob", "exec", "ask_user", "tool_search", "tool_result_read", "deferred_tool_call"]);
  if (session.remote_connection) base.add("remote_exec");
  // Told to save memories (memory/src/index.ts), a model must see the tool for it. An 8K window had no room; 16K does.
  if ((provider.contextWindow || LIGHTWEIGHT_CONTEXT_WINDOW) >= MIN_CONTEXT_WINDOW) base.add("memory_remember");
  // The checklist the user watches (planning/src/todo-list.ts); children have no conversation to show it under.
  if ((provider.contextWindow || LIGHTWEIGHT_CONTEXT_WINDOW) >= MIN_CONTEXT_WINDOW && !session.read_only) base.add("todo_write");
  // Below 4096 only for profiles saved before the 16K floor.
  if (options.initialTools === "minimal" || options.initialTools === "auto" && (provider.contextWindow || LIGHTWEIGHT_CONTEXT_WINDOW) < 4096) {
    base = new Set(session.read_only ? ["read", "list", "glob", "grep", "tool_search", "deferred_tool_call"] : ["read", "exec", "remote_exec", "ask_user", "tool_search", "deferred_tool_call"]);
    if (!session.remote_connection) base.delete("remote_exec");
  }
  if (!options.maxDiscoveredTools) { base.delete("tool_search"); base.delete("deferred_tool_call"); }
  return base;
}

/**
 * Keep the tools a session works with in its view: a used tool moves to the newest end of
 * `discovered_tools`, so a later search pushes out what was found and never used.
 */
export function touchRuntimeTool(session: Row, provider: RuntimeProvider, name: string): boolean {
  const maximum = runtimeOptions(provider).maxDiscoveredTools as number;
  if (!maximum || baseRuntimeTools(session, provider).has(name)) return false;
  const before = strings(session.discovered_tools);
  if (before.at(-1) === name) return false;
  session.discovered_tools = [...before.filter((item) => item !== name), name].slice(-maximum);
  return true;
}
export interface RuntimeToolPolicy {
  disallow?: Iterable<string>; allowed?: Iterable<string> | null; denied?: Iterable<string>; readonlyDenied?: Iterable<string>;
  /** Tools forced into the selected view in every profile (declared or configured `alwaysLoad`); never counted against maxDiscoveredTools. */
  alwaysLoad?: Iterable<string>;
  /** Tools held out of the selected view; the returned catalog keeps them for discovery (classification only shapes exposure, never permissions). */
  deferred?: Iterable<string>;
}

export function selectRuntimeTools(schemas: Row[], session: Row, provider: RuntimeProvider, policy: RuntimeToolPolicy = {}): [Row[], Row[]] {
  const options = runtimeOptions(provider);
  const disallowed = new Set(policy.disallow ?? []); const allowed = policy.allowed ? new Set(policy.allowed) : null;
  const denied = new Set(policy.denied ?? []);
  if (session.read_only) for (const name of policy.readonlyDenied ?? []) denied.add(name);
  const seen = new Set<string>();
  const catalog = schemas.filter((schema) => {
    const name = runtimeToolName(schema);
    // One row per name: a second registration would advertise two calling interfaces for one tool.
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return !disallowed.has(name) && !denied.has(name) && !(disallowed.has("mcp") && name.startsWith("mcp__")) && (!allowed || allowed.has(name));
  });
  const base = baseRuntimeTools(session, provider);
  const maximum = options.maxDiscoveredTools as number;
  const requested: string[] = [];
  if (maximum && (provider.contextWindow || LIGHTWEIGHT_CONTEXT_WINDOW) >= 4096) {
    const task = latestTask(session);
    for (const schema of catalog) {
      const name = runtimeToolName(schema);
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!base.has(name) && new RegExp("(?<![A-Za-z0-9_])" + escaped + "(?![A-Za-z0-9_])").test(task)) requested.push(name);
    }
  }
  // Tools named in the task have slots of their own, so naming some never hides what a search just found.
  const names = new Set([...base, ...requested.slice(0, maximum), ...strings(session.discovered_tools).slice(-maximum || Infinity)]);
  // Exposure classification is deterministic in both profiles: declared or configured
  // alwaysLoad wins over deferred, and neither can resurrect a schema the request
  // catalog no longer carries (a disabled plugin's tool cannot be exposed again).
  const always = new Set(policy.alwaysLoad ?? []);
  for (const schema of catalog) { const name = runtimeToolName(schema); if (always.has(name)) names.add(name); }
  for (const name of policy.deferred ?? []) if (!always.has(name)) names.delete(name);
  if (isDict(session.subagent_coordination) && Object.values(session.subagent_coordination).some((row) => isDict(row) && !row.collected)) names.add("task_collect");
  return [catalog, catalog.filter((schema) => names.has(runtimeToolName(schema))).sort((a, b) => runtimeToolName(a) < runtimeToolName(b) ? -1 : runtimeToolName(a) > runtimeToolName(b) ? 1 : 0)];
}
