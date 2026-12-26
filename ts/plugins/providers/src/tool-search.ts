/**
 * Generic `tool_search` (C-TOOL-03, F02.02): one search tool over the kernel's
 * full tool catalog. The catalog input is the live registry of enabled plugins
 * — disabled plugins' tools are absent from it, and a search never enables a
 * plugin or grants permission. It returns real tool references only: every
 * name it reports is one the running request offers, spelled as the model sees
 * it. A match that is switched off is named with what the user would have to
 * turn on. Non-deferred matches are recorded in
 * `session.discovered_tools` so the lightweight selector exposes them from the
 * very next step of the same turn; deferred (`shouldDefer`) matches are
 * callable through the `deferred_tool_call` envelope (F02.03/C-TOOL-04), which
 * unwraps to the real registered tool on the ordinary execution path.
 * Discovered tools are durably persisted and announced exactly once as a hidden
 * `tool_discovery` system-reminder; the persisted window is revalidated against
 * the live catalog on every run (C-TOOL-05, F02.04).
 */
import { isDict, pyJsonDumps, type JsonSchema } from "@xueness/contracts";
import { DEFERRED_TOOL_CALL, LIGHTWEIGHT_DEFAULTS, resolveToolSearchMode, sessionOptions, type ToolSearchProviderView } from "@xueness/providers";
import { failure, type ToolDefinition, type ToolEnv, type ToolResult } from "@xueness/engine-tools";
import { internalToolName, offeredToolName, wrapSystemReminderForSource, type AgentExtension, type Row } from "@xueness/agent";
import { runtimeToolName } from "./runtime-protocol.ts";

/** Identity and exposure metadata only: no handler, no lease, no capability. */
export interface ToolSearchCatalogEntry {
  name: string;
  description: string;
  alwaysLoad?: boolean;
  shouldDefer?: boolean;
}

/** A tool this conversation does not offer, the words people search it by, and what the user would have to switch on for it. */
export interface SwitchedOffTool { name: string; words: string; turnOn: string }
/** What the host binds so the search sees the live catalog and the run's provider. */
export interface ProviderToolSearchBinding {
  /** The full kernel tool catalog at call time (registered = enabled plugins). */
  catalog: () => readonly ToolSearchCatalogEntry[];
  /** The run's provider for local/native negotiation; null resolves local. */
  provider?: () => ToolSearchProviderView | null;
  switchedOff?: () => readonly SwitchedOffTool[];
}

/** Tools the running request may call (its policy applied): the registered name, and the one the model sees. */
const CALLABLE = new WeakMap<Row, ReadonlyMap<string, string>>();
export function noteCallableTools(session: Row, names: Iterable<readonly [registered: string, shown: string]>): void { CALLABLE.set(session, new Map(names)); }
/** Runs last: notes what the request really offers. The lightweight profile notes its own catalog, which is wider than its view. */
export function offeredToolsExtension(): AgentExtension {
  return { id: "providers", capabilities: [], prepareRequest(context, request) {
    if ((context.session.runtime_profile ?? context.provider.runtimeProfile) !== "lightweight") {
      noteCallableTools(context.session, request.tools.map((tool) => { const shown = runtimeToolName(tool); return [offeredToolName(context.session, shown), shown] as const; }));
    }
    return request;
  } };
}

const names = (value: unknown): string[] => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
/** The session was told it may call this tool: a search found it, or it used the tool before. */
export function toldAboutTool(session: Row, name: string): boolean {
  return names(session.discovered_tools).includes(name) || names(session.announced_discovered_tools).includes(name) || names(session.found_tools).includes(name);
}
/** A real tool whose parameters the model has not seen: hand them over now instead of sending it to search. */
export function refuseHiddenTool(name: string, schema: Row): Row {
  const parameters = isDict(schema.function) ? schema.function.parameters : undefined;
  return { ok: false, error: `tool not active: ${name} was not in this step's tool list, so nothing ran. It is in the list from now on; call ${name} again with these parameters: ${pyJsonDumps(parameters ?? {})}`,
    error_code: "tool_not_active", retryable: true };
}

interface SearchInput { query: string }
interface SearchReference { name: string; description: string; deferred: boolean }
/** `name` is the registered one; `shown` is what the model calls. */
interface FoundTool extends SearchReference { shown: string }
interface SearchData {
  query: string;
  mode: "local" | "native";
  results: SearchReference[];
  /** Matches this conversation does not offer, with what the user would have to switch on. */
  switched_off?: Array<{ name: string; turn_on: string }>;
  /** The session's `discovered_tools` after this call; null when nothing was recorded. */
  discovered_tools: string[] | null;
}
type ScopedToolEnv = ToolEnv & { currentSession?: () => Row | null };

const inputSchema: JsonSchema = {
  type: "object",
  properties: { query: { type: "string", minLength: 1, maxLength: 512 } },
  required: ["query"],
  additionalProperties: false,
};

const SEARCH_TOOL = "tool_search";
/** Search hits and the one-time discovery reminder stay scannable; the live schema keeps the full description. */
export const TOOL_SEARCH_DESCRIPTION_CHARS = 280;
const MAX_SWITCHED_OFF = 3;
const EMPTY_SEARCH_DESCRIPTION = "Registered tool. Match the name to the task, then read its parameters before calling.";

/** One line, bounded, so a long contract description cannot fill the discovery reminder. */
export function clipToolSearchDescription(description: string): string {
  const flat = description.replace(/\s+/g, " ").trim();
  if (!flat) return EMPTY_SEARCH_DESCRIPTION;
  const chars = Array.from(flat);
  if (chars.length <= TOOL_SEARCH_DESCRIPTION_CHARS) return flat;
  return chars.slice(0, TOOL_SEARCH_DESCRIPTION_CHARS - 1).join("") + "…";
}

const searchTerms = (query: string): string[] => [...new Set(query.toLowerCase().split(/[^a-z0-9_\u4e00-\u9fff]+/).filter((term) => term.length > 0))];
const HAN = /[\u4e00-\u9fff]/;
/** A switched-off tool is named only when the search means it, so whole words count here; one line for each switch. */
export function switchedOffMatches(query: string, tools: readonly SwitchedOffTool[]): Array<{ name: string; turn_on: string }> {
  const terms = searchTerms(query), hits: Array<{ name: string; turn_on: string; score: number }> = [];
  for (const tool of tools) {
    const words = tool.words.toLowerCase().split(/\s+/).filter(Boolean);
    const meant = (term: string): boolean => term === tool.name.toLowerCase() || words.some((word) => HAN.test(word) ? term.includes(word) : term === word);
    const score = terms.filter(meant).length;
    if (score && !hits.some((hit) => hit.turn_on === tool.turnOn)) hits.push({ name: tool.name, turn_on: tool.turnOn, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, MAX_SWITCHED_OFF).map(({ name, turn_on }) => ({ name, turn_on }));
}

/** Deterministic term match over names and descriptions; higher score wins, registration order breaks ties. */
export function searchToolCatalog(query: string, catalog: readonly ToolSearchCatalogEntry[], shown: (name: string) => string = (name) => name): ToolSearchCatalogEntry[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const scored: Array<{ entry: ToolSearchCatalogEntry; score: number }> = [];
  const seen = new Set<string>();
  for (const entry of catalog) {
    const name = entry.name.trim();
    if (!name || name === SEARCH_TOOL || seen.has(name)) continue; // a self-hit or a second registration only wastes a slot
    seen.add(name);
    const description = String(entry.description ?? "").toLowerCase();
    let score = 0, hanWords: string[] | null = null;
    const folded = name.toLowerCase(), seenAs = shown(name).toLowerCase();
    for (const term of terms) {
      if (folded === term || seenAs === term) score += 8;
      else if (folded.includes(term) || seenAs.includes(term)) score += 4;
      else if (term.length > 1 && description.includes(term)) score += 1;
      // Chinese is written without spaces: "帮我画一张图片" is one term, and holds the word a description names.
      else if (HAN.test(term) && (hanWords ??= description.match(/[\u4e00-\u9fff]{2,}/g) ?? []).some((word) => term.includes(word))) score += 1;
    }
    if (score > 0) scored.push({ entry: { ...entry, name }, score });
  }
  return scored.sort((a, b) => b.score - a.score).map(({ entry }) => ({ ...entry, description: clipToolSearchDescription(String(entry.description ?? "")) }));
}

/** The bounded numbers the search honors, from the session's validated runtime options. */
function searchOptions(session: Row): { limit: number; maxDiscovered: number } {
  const options = sessionOptions(session);
  const limit = options.toolSearchResults;
  const maxDiscovered = options.maxDiscoveredTools;
  return {
    limit: typeof limit === "number" && Number.isInteger(limit) ? limit : LIGHTWEIGHT_DEFAULTS.toolSearchResults as number,
    maxDiscovered: typeof maxDiscovered === "number" && Number.isInteger(maxDiscovered) ? maxDiscovered : LIGHTWEIGHT_DEFAULTS.maxDiscoveredTools as number,
  };
}

const MAX_FOUND = 200;
/** Newest at the end, and the best match newest of all: when slots run out, unused older finds leave first. */
function recordDiscovered(session: Row, matches: string[], maxDiscovered: number): string[] | null {
  if (maxDiscovered <= 0 || !matches.length) return null;
  const next = [...names(session.discovered_tools).filter((name) => !matches.includes(name)), ...[...matches].reverse()].slice(-maxDiscovered);
  session.discovered_tools = next;
  // Remembered past the window, so a tool the model was shown stays callable after it left the view.
  session.found_tools = [...new Set([...names(session.found_tools), ...matches])].slice(-MAX_FOUND);
  return next;
}

/** C-TOOL-05: revalidate the persisted discovery window against the live catalog (cold restore, fork/resume). */
export function hydrateDiscoveredTools(session: Row, catalogNames: readonly string[]): void {
  if (!catalogNames.length) return;
  const known = new Set(catalogNames.filter((name): name is string => typeof name === "string"));
  const { maxDiscovered } = searchOptions(session);
  const previous = Array.isArray(session.discovered_tools) ? session.discovered_tools.filter((name): name is string => typeof name === "string") : [];
  const deduped: string[] = [];
  for (const name of previous) {
    if (!known.has(name)) continue;
    const idx = deduped.indexOf(name);
    if (idx >= 0) deduped.splice(idx, 1);
    deduped.push(name);
  }
  const capped = maxDiscovered <= 0 ? [] : deduped.slice(-maxDiscovered);
  if (JSON.stringify(capped) !== JSON.stringify(previous)) session.discovered_tools = capped;
  const activeWindow = new Set(capped);
  const pending = Array.isArray(session.pending_tool_discovery) ? session.pending_tool_discovery.filter(isDict) : [];
  const kept = maxDiscovered <= 0 ? [] : pending.filter((entry) => typeof entry.name === "string" && known.has(entry.name as string) && activeWindow.has(entry.name as string));
  if (kept.length !== pending.length) { if (kept.length) session.pending_tool_discovery = kept; else delete session.pending_tool_discovery; }
}

/** Queue only names in the recorded discovery window that the session has never announced. */
function queueDiscoveredAnnouncement(session: Row, results: FoundTool[], discovered: readonly string[]): void {
  const inWindow = new Set(discovered);
  const announced = new Set(Array.isArray(session.announced_discovered_tools) ? session.announced_discovered_tools.filter((name): name is string => typeof name === "string") : []);
  const pending = Array.isArray(session.pending_tool_discovery) ? session.pending_tool_discovery.filter(isDict) : [];
  const queued = new Set(pending.map((entry) => String(entry.name)));
  const merged = [...pending, ...results.filter((reference) => !reference.deferred && inWindow.has(reference.name) && !announced.has(reference.name) && !queued.has(reference.name))
    .map((reference) => ({ name: reference.name, description: reference.description, ...(reference.shown === reference.name ? {} : { shown: reference.shown }) }))];
  if (merged.length !== pending.length) session.pending_tool_discovery = merged;
}

/** Persist the one-time hidden discovery announcement; `announced_discovered_tools` keeps it from ever repeating. */
export function flushDiscoveredToolsAnnouncement(session: Row): void {
  const pending = Array.isArray(session.pending_tool_discovery) ? session.pending_tool_discovery.filter(isDict) : [];
  delete session.pending_tool_discovery;
  const references = pending
    .filter((entry) => typeof entry.name === "string" && !!entry.name && typeof entry.description === "string")
    .map((entry) => ({ name: entry.name as string, description: entry.description as string, shown: typeof entry.shown === "string" && entry.shown ? entry.shown : entry.name as string }))
    .filter((entry, index, all) => all.findIndex((other) => other.name === entry.name) === index);
  if (!references.length || !Array.isArray(session.messages)) return;
  const announced = new Set(Array.isArray(session.announced_discovered_tools) ? session.announced_discovered_tools.filter((name): name is string => typeof name === "string") : []);
  const fresh = references.filter((entry) => !announced.has(entry.name));
  if (!fresh.length) return;
  const body = ["Tools found with tool_search can be called directly, without searching again:",
    ...fresh.map((entry) => `- ${entry.shown}: ${entry.description}`)].join("\n");
  session.messages.push({ role: "user", content: wrapSystemReminderForSource("tool_discovery", body), _meta_source: "tool_discovery", _discovered_tools: true });
  session.announced_discovered_tools = [...new Set([...announced, ...fresh.map((entry) => entry.name)])];
}

export function createToolSearchTool(session: () => Row | null, binding: ProviderToolSearchBinding): ToolDefinition<SearchInput, SearchData> {
  return {
    name: SEARCH_TOOL,
    description: "Search the tool catalog of enabled plugins by keywords and return real tool references. " +
      "Matches join your tool list at once: keep working on the same task and call them by name in your next step. Matches marked deferred: true are called through deferred_tool_call.",
    inputSchema,
    gate: SEARCH_TOOL,
    mutating: false,
    concurrencySafe: true,
    requires: {},
    async run(input, env): Promise<ToolResult<SearchData>> {
      const scopedEnv = env as ScopedToolEnv;
      const current = typeof scopedEnv.currentSession === "function" ? scopedEnv.currentSession() : session();
      if (!current || scopedEnv.owner !== undefined && current.id !== scopedEnv.owner) {
        return failure("unknown_session", "tool_search needs the current session to record discovered tools");
      }
      const mode = resolveToolSearchMode(binding.provider?.() ?? null);
      if (mode === "native") {
        // The provider declares the protocol capability but no provider-side
        // search surface is wired in this build: fail instead of faking results.
        return failure("native_tool_search_unavailable", "native tool search is enabled for this provider's protocol, but no provider-side search surface is wired; no result is available");
      }
      const { limit, maxDiscovered } = searchOptions(current);
      const callable = CALLABLE.get(current), shown = (name: string): string => callable?.get(name) ?? name;
      // A deferred tool the request does not list is reached through the envelope, when the request has that.
      const reachable = (entry: ToolSearchCatalogEntry): boolean => !callable || callable.has(entry.name.trim()) || entry.shouldDefer === true && callable.has(DEFERRED_TOOL_CALL);
      const found = searchToolCatalog(input.query, binding.catalog().filter(reachable), shown).slice(0, limit)
        .map((entry): FoundTool => ({ name: entry.name, shown: shown(entry.name), description: String(entry.description ?? ""), deferred: entry.shouldDefer === true && !callable?.has(entry.name) }));
      const results = found.map((entry): SearchReference => ({ name: entry.shown, description: entry.description, deferred: entry.deferred }));
      const discovered = recordDiscovered(current, found.filter((entry) => !entry.deferred).map((entry) => entry.name), maxDiscovered);
      if (discovered) queueDiscoveredAnnouncement(current, found, discovered);
      const off = switchedOffMatches(input.query, (binding.switchedOff?.() ?? []).filter((entry) => !callable?.has(internalToolName(entry.name))));
      // First, because a small model reads only the beginning of a long result.
      const output = (off.length ? `Switched off here, so not callable: ${off.map((entry) => `${entry.name} (${entry.turn_on})`).join("; ")}. If the task depends on one of these, tell the user which switch to turn on; otherwise do the work with the tools you have.\n` : "") + (results.length
        ? `${results.length} tool(s) match ${JSON.stringify(input.query)}:\n${pyJsonDumps(results)}\n` +
          "They are in your tool list now. Do not stop or ask the user: call the one you need by name in your next step, no second search is needed." +
          (results.some((reference) => reference.deferred) ? ` Call one marked deferred: true with ${DEFERRED_TOOL_CALL}({tool: name, input: arguments}).` : "")
        : `No tool of this conversation matches ${JSON.stringify(input.query)}.${off.length ? "" : " Try shorter or different keywords; matches return real tool names of enabled plugins."}`);
      return { ok: true, output, data: { query: input.query, mode, results, ...(off.length ? { switched_off: off } : {}), discovered_tools: discovered } };
    },
  };
}
