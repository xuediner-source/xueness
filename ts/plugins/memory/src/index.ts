/**
 * Cross-session memory as a TypeScript plugin (Python `bundled_plugins/memory`).
 *
 * Two sources reach the model. Memory Ocean (`memory-ocean-*.ts`) is the
 * plugin's own store in the host state directory: the agent saves to it with
 * `memory_remember`, searches it with `memory_recall`, and each user message is
 * preceded by the saved memories that match it (memory-run-recall.ts). The optional
 * curated tracks come from the operator's `XUENESS_MEMORY_ROOT`.
 *
 * The agent extension (`memory.context`) adds them to every model request without
 * writing messages into the journal. What never changes goes to the top: when to
 * save (`MEMORY_GUIDANCE`) and the tracks (standard runtime: a ZCode
 * `relevant_memory` meta-user reminder; lightweight runtime: the injected block after
 * the workspace guidance). What depends on the message goes right before that message.
 * Recall reset (ZCode `resetProjectMemoryRecall`, called after compaction and on
 * resume): a new compaction boundary in the journal, or a new run, rereads the
 * tracks from disk, so compacted context never loses memory and never keeps a stale copy.
 */
import type { AgentContext, AgentExtension, ModelRequest } from "@xueness/agent";
import { statSync } from 'node:fs';
import { wrapSystemReminderForSource } from "@xueness/agent";
import { pyStrip } from "@xueness/contracts";
import { definePlugin, type BundledPlugin } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };
import { loadMemory, pyResolve, trackPaths, UNTRUSTED_PREAMBLE } from "./memory.ts";
import { MemoryOceanStore, OceanError, projectOf } from "./memory-ocean-store.ts";
import { LIGHTWEIGHT_RECALL, STANDARD_RECALL } from "./memory-ocean-recall.ts";
import { forgetTool, listTool, recallTool, REMEMBER_TOOL, rememberTool } from "./memory-ocean-tools.ts";
import { blockText, refreshRecall, withRecall, type RecallBlock } from "./memory-run-recall.ts";

export * from "./memory.ts";
export * from "./memory-index.ts";
export * from "./memory-recall.ts";
export * from "./memory-ocean-store.ts";
export * from "./memory-ocean-recall.ts";
export * from "./memory-run-recall.ts";
export * from "./memory-ocean-graph.ts";
export * from "./memory-ocean-tools.ts";
export * from "./memory-ocean-terms.ts";

type Row = Record<string, unknown>;
export const MEMORY_ROOT_ENV = "XUENESS_MEMORY_ROOT";
export const RELEVANT_MEMORY_SOURCE = "relevant_memory";
/** ZCode `formatRelevantMemoryAttachment` lead sentence. */
export const MEMORY_RECALL_LEAD = "Retrieved for possible relevance — use only if it actually applies to what the user asked.";

/** Python `memory_api.memory_root()`: the configured root, or null when the variable is unset or blank. */
export function memoryRootFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const raw = env[MEMORY_ROOT_ENV];
  if (raw === undefined) return null;
  const stripped = pyStrip(raw);
  return stripped ? stripped : null;
}

export interface MemoryOptions {
  /** The memory root; defaults to `XUENESS_MEMORY_ROOT`. */
  memoryRoot?: () => string | null;
  /** Settings `general.memoryEnabled !== false`; read at each run start. */
  allowed?: () => boolean;
  /** Host state directory holding Memory Ocean; without it only the curated tracks are recalled. */
  stateDir?: string;
}

/** Python's run memory for one workspace: null when memory is off, unconfigured or empty. */
export function loadRunMemory(memoryRoot: string | null, root: string): string | null {
  if (!memoryRoot) return null;
  return loadMemory(memoryRoot, pyResolve(root)) || null;
}

const isBoundary = (row: Row): boolean => row._compact_summary === true || row._semantic_summary === true
  || row.role === "system" && typeof row.content === "string" && row.content.startsWith("Older history compacted");

/**
 * The compaction boundaries in the journal (ZCode summaries, semantic summaries and
 * deterministic "Older history compacted" rows); any change means the recall must be reset.
 * A later compaction replaces the earlier summary in place, so the identity uses each
 * boundary's `_message_id` and content length, not just how many there are.
 */
export function compactionEpoch(session: Row): string {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const marks: string[] = [];
  messages.forEach((row, index) => {
    if (!row || typeof row !== "object" || !isBoundary(row as Row)) return;
    const content = (row as Row).content;
    marks.push(`${index}:${String((row as Row)._message_id ?? "")}:${typeof content === "string" ? content.length : -1}`);
  });
  return marks.join("|");
}

/** The boundary rows themselves: a compaction always writes a new row object, even when its text matches an earlier one. */
const boundaryRows = (session: Row): Row[] => (Array.isArray(session.messages) ? session.messages : []).filter((row): row is Row => !!row && typeof row === "object" && isBoundary(row as Row));
const sameRows = (a: readonly Row[], b: readonly Row[]): boolean => a.length === b.length && a.every((row, index) => row === b[index]);

/** The standard-runtime request message carrying the memory (never journaled). */
export function relevantMemoryMessage(memory: string, intro = true): Row {
  return { role: "user", content: wrapSystemReminderForSource(RELEVANT_MEMORY_SOURCE, intro ? `${MEMORY_RECALL_LEAD}\n\n${UNTRUSTED_PREAMBLE}\n\n${memory}` : memory), _meta_source: RELEVANT_MEMORY_SOURCE };
}

/**
 * When to save. With an empty Memory Ocean the model got no word about memory at all, and in
 * real runs it never saved a convention the user had just stated. The owner chose direct saving
 * (M1): no confirmation. Constant text, so the request prefix stays stable.
 */
export const MEMORY_GUIDANCE_SOURCE = "memory_update";
export const MEMORY_GUIDANCE = "Memory Ocean: when the user states something that should outlast this conversation — a preference, a team or project convention, a decision, or a lesson worth reusing (for example \"from now on…\", \"our convention is…\", \"remember…\", \"以后…\", \"我们约定…\", \"记住…\") — save it with memory_remember in this turn, before continuing the task. Saving is direct and needs no confirmation; keep the text short and self-contained. Do not save one-off task details, secrets, or things already in the recalled memories.";
/** The same rule in a third of the words, for lightweight requests. */
export const LIGHTWEIGHT_MEMORY_GUIDANCE = "Memory Ocean: when the user states a lasting preference, convention or decision (\"from now on…\", \"remember…\", \"以后…\", \"记住…\"), save it with memory_remember in this turn before going on: one short self-contained sentence, no confirmation needed. Never save secrets or one-off task details.";
/** From this window on, a lightweight request has room for memory_remember itself (runtime-tools.ts of the providers plugin uses the same number). */
export const DIRECT_MEMORY_WINDOW = 16384;
export function memoryGuidanceMessage(text = MEMORY_GUIDANCE): Row {
  return { role: "user", content: wrapSystemReminderForSource(MEMORY_GUIDANCE_SOURCE, text), _meta_source: MEMORY_GUIDANCE_SOURCE };
}
const toolName = (tool: Row): string => tool && typeof tool === "object" && tool.function && typeof tool.function === "object" ? String((tool.function as Row).name ?? "") : "";

const lightweight = (context: AgentContext): boolean => (context.session.runtime_profile ?? context.provider.runtimeProfile) === "lightweight";

export function memoryExtension(options: MemoryOptions = {}): AgentExtension {
  const recall = new WeakMap<Row, { version: string; epoch: string; rows: Row[]; memory: string | null; ocean?: { blocks: RecallBlock[]; anchor: string | null } }>();
  const root = options.memoryRoot ?? (() => memoryRootFromEnv());
  const stateOf = (context: AgentContext) => {
    const session = context.session as Row;
    let state = recall.get(session);
    if (!state) { state = { version: '\0', epoch: "\0", rows: [], memory: null }; recall.set(session, state); }
    return state;
  };
  /** The conversation's recalled memories: decided once per run, then fixed. */
  const ocean = (context: AgentContext): { blocks: RecallBlock[]; anchor: string | null } => {
    const state = stateOf(context);
    if (state.ocean) return state.ocean;
    state.ocean = { blocks: [], anchor: null };
    if (!options.stateDir) return state.ocean;
    try {
      const store = MemoryOceanStore.forStateDir(options.stateDir), session = context.session as Row;
      const { blocks, added, anchor } = refreshRecall(session, store.active(projectOf(context.root)), lightweight(context) ? LIGHTWEIGHT_RECALL : STANDARD_RECALL);
      state.ocean = { blocks, anchor };
      if (blocks.some((block) => block.entries.length)) session.memory_recalls = blocks; else delete session.memory_recalls;
      store.recalled(added, typeof session.id === "string" ? session.id : undefined);
    } catch { /* A broken store never stops a run. */ }
    return state.ocean;
  };
  const current = (context: AgentContext): string | null => {
    const session = context.session as Row;
    const state = stateOf(context);
    if (options.allowed?.() === false) { state.version = '\0'; state.memory = null; return null; }
    const directory = root();
    const version = directory ? directory + '|' + Object.values(trackPaths(directory, pyResolve(context.root))).map(path => {
      try { const stat = statSync(path, { bigint: true }); return `${stat.ino}:${stat.size}:${stat.mtimeNs}`; } catch { return 'missing'; }
    }).join('|') : '';
    const epoch = compactionEpoch(session); const rows = boundaryRows(session);
    if (state.version !== version || state.epoch !== epoch || !sameRows(state.rows, rows)) { state.version = version; state.epoch = epoch; state.rows = rows; state.memory = loadRunMemory(directory, context.root); }
    return state.memory;
  };
  return {
    id: "memory", capabilities: ["memory.context"],
    beforeRun(context) { recall.delete(context.session as Row); },
    prepareRequest(context, request): ModelRequest {
      const tracks = current(context);
      if (options.allowed?.() === false || request.messages[0]?.role !== "system") return request;
      const light = lightweight(context), limits = light ? LIGHTWEIGHT_RECALL : STANDARD_RECALL;
      // Say when to save even before anything is saved, wherever the model is offered the tool for it.
      const guide = (!light || (context.provider.contextWindow || DIRECT_MEMORY_WINDOW) >= DIRECT_MEMORY_WINDOW)
        && request.tools.some((tool) => toolName(tool as Row) === REMEMBER_TOOL);
      const top = [...guide ? [memoryGuidanceMessage(light ? LIGHTWEIGHT_MEMORY_GUIDANCE : MEMORY_GUIDANCE)] : [], ...tracks && !light ? [relevantMemoryMessage(tracks)] : []];
      const { blocks, anchor } = ocean(context);
      if (!top.length && !blocks.some((block) => block.entries.length) && !(tracks && light)) return request;
      const messages = withRecall(request.messages, blocks, anchor, (block) => relevantMemoryMessage(blockText(block, limits), block.head));
      return { ...request, messages: [messages[0]!, ...top, ...messages.slice(1)],
        ...tracks && light ? { injected: [...request.injected ?? [], `${UNTRUSTED_PREAMBLE}\n\n${tracks}`] } : {} };
    },
  };
}

/** The plugin with its Memory Ocean tools; without a state directory the tools answer that memory is unavailable. */
export function createMemory(options: { stateDir?: string } = {}): BundledPlugin {
  const store = (): MemoryOceanStore => {
    if (!options.stateDir) throw new OceanError(503, "Memory Ocean is unavailable in this host");
    return MemoryOceanStore.forStateDir(options.stateDir);
  };
  return { manifest, plugin: definePlugin({ name: "memory", apply(ctx) { for (const tool of [rememberTool(store), recallTool(store), listTool(store), forgetTool(store)]) ctx.tool(tool); } }) };
}

/** The bundled entry. */
export const memory: BundledPlugin = createMemory();

export { createMemoryHttp } from "./http.ts";
export * from './memory-dream-types.ts';
export * from './memory-dream-service.ts';
export * from './memory-dream-http.ts';
export * from './memory-dream-diff.ts';
export * from './memory-dream-tools.ts';
export * from './memory-ocean-dream.ts';
