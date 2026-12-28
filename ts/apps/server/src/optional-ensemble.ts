/**
 * The ensemble plugin's port in the host. The package keeps the bots, their memory, routines and rights; a bot's
 * conversation is an ordinary session tagged with its id, so models, tools, permissions and approvals are the host's own.
 *
 * What a bot may not use is refused before the call, under every permission mode; what it may use freely becomes an allow
 * rule for that run. Nothing here makes possible what the permission modes forbid.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentContext, AgentExtension, Row } from "@xueness/agent";
import { isDict } from "@xueness/contracts";
import { createOptionalHttpPort, createOptionalSlot, optionalInstalled, type OptionalHttpPort, type PluginSwitchBus } from "@xueness/kernel";
import { nextRun } from "@xueness/plugin-automation";
import { effectiveDefault, type ProfileStore } from "@xueness/plugin-providers";
import { listSummaries, pendingDenials } from "@xueness/plugin-sessions";
import { BOT_FOLDERS } from "@xueness/plugin-settings";
import type { Session, SessionStore } from "@xueness/sessions";
import { botOf } from "./ensemble-tools.ts";
import { loadMcpServers } from "./mcp-servers.ts";
import { hostModels } from "./model-catalog.ts";
import type { GeodesicScreen } from "./optional-geodesic.ts";

export interface ToolRow { name: string; owner: string; gate: string }
type Choice = { providerId: string; model: string | null };
type Reply = readonly [number, unknown, ...unknown[]] | null;
type Rights = Record<string, string>;
interface EnsembleInstance {
  http: OptionalHttpPort; owns(session: Row): boolean; instructions(session: Row): string | null; refuses(session: Row, tool: ToolRow): string | null;
  rules(session: Row, tools: readonly ToolRow[]): { allow: string[]; ask: string[]; disallow: string[] } | null; speaker(session: Row): Row | null; ran(session: Row): void; close(): Promise<void>;
}
type EnsembleModule = { createEnsemble(options: Row): EnsembleInstance };
interface LiveApproval { sessionId: string; callId: string; tool: string; kind: string; subject: string; code: string; remember?: { exact: readonly string[] } | null }

const ROUTES = [
  "GET /api/ensemble/status", "GET /api/ensemble/live", "GET /api/ensemble/templates", "POST /api/ensemble/bots", "POST /api/ensemble/bots/:id", "DELETE /api/ensemble/bots/:id", "GET /api/ensemble/bots/:id/portrait/:look", "POST /api/ensemble/bots/:id/talk",
  "GET /api/ensemble/bots/:id/memory", "POST /api/ensemble/bots/:id/memory", "DELETE /api/ensemble/bots/:id/memory/:memory", "POST /api/ensemble/routines", "DELETE /api/ensemble/routines/:id", "POST /api/ensemble/routines/:id/run", "POST /api/ensemble/talks/:id/main", "POST /api/ensemble/talks/:id/resume", "POST /api/ensemble/talks/:id/stop", "POST /api/ensemble/talks/:id/screen", "DELETE /api/ensemble/talks/:id", "DELETE /api/ensemble/lost",
] as const;
/** What the page shows of a call; a bot's own requests are never longer. */
const shown = (subject: string): string => subject.length > 5000 ? `${subject.slice(0, 5000)}…` : subject;
/** Conversations looked into for something that waits since an earlier start of Xueness. */
const MOST_PAUSED = 60;

export interface OptionalEnsembleOptions {
  stateDir: string; webRuns: string;
  enabled(id: string): boolean;
  switchBus?: PluginSwitchBus;
  profiles: ProfileStore; store: SessionStore;
  allowReal: boolean;
  running: ReadonlySet<string>;
  /** The conversations' own interface: starting, sending, running and stopping go the way the page goes. */
  sessions(method: string, parts: string[], data: Row): Promise<Reply>;
  approvals(): readonly LiveApproval[];
  cancel(sid: string): void;
  /** Settings → Agent: what a run may start at all. */
  agentSettings(): Row;
  folders(): string[];
  /** A folder the person works in; throws when it is not permitted. */
  permitted(path: string): string;
  /** Geodesic while it is on, for the bots the person allowed it to. */
  screen?(): GeodesicScreen | null;
  /** Present only where real model calls are allowed. */
  resolveProvider?(selection: { providerId: string | null; model: string | null; reasoningEffort: string | null }, sid: string): unknown;
}

const text = (value: unknown): string => typeof value === "string" ? value : "";
const bodyOf = (reply: Reply): Row => isDict(reply?.[1]) ? reply![1] as Row : {};
function lastWords(session: Row): string {
  const rows = Array.isArray(session.messages) ? session.messages.filter(isDict) : [];
  for (let at = rows.length - 1; at >= 0; at -= 1) { const row = rows[at]!; if (row.role === "user") break; if (row.role === "assistant" && text(row.content).trim()) return text(row.content).trim(); }
  return "";
}

export function createOptionalEnsemble(o: OptionalEnsembleOptions) {
  const paused = new Map<string, { stamp: string; rows: Row[] }>();
  /** The default model first: it is the one used until the person picks another. */
  const models = (): (Choice & { name: string; source?: string })[] => {
    const rows = hostModels(o.profiles).map(({ providerId, model, name, source }) => ({ providerId, model, name: name ?? providerId, ...(source ? { source } : {}) })), chosen = effectiveDefault(o.profiles);
    const at = rows.findIndex((row) => row.providerId === chosen.providerId && (chosen.model == null || row.model === chosen.model));
    return at > 0 ? [rows[at]!, ...rows.slice(0, at), ...rows.slice(at + 1)] : rows;
  };
  const accepted = (reply: Reply): Row => { const body = bodyOf(reply); if (!reply || reply[0] >= 400) throw new Error(text(body.error) || "the conversation could not be started"); return body; };
  const may = (key: string): boolean => o.agentSettings()[key] === true;
  /** What waits in a conversation nobody is running: calls put off, or a question. Read again only when its file is new. */
  const waitingIn = (id: string, stamp: string): Row[] => {
    const known = paused.get(id);
    if (known?.stamp === stamp) return known.rows;
    let rows: Row[] = [];
    try {
      const session = o.store.readJournal(id) as Session, question = session.pending_question;
      rows = pendingDenials(session).map((row) => ({ talk: id, kind: "approval", callId: row.tool_call_id, tool: row.name, permission: row.kind ?? row.name, subject: shown(String(row.subject ?? "")), canRemember: Array.isArray(row.projectRules), live: false }));
      if (question) rows.push({ talk: id, kind: "question", callId: "", tool: "ask_user", permission: "", subject: (typeof question === "string" ? question : text((question as Row).question)).slice(0, 2000), canRemember: false, live: false });
    } catch { /* gone meanwhile */ }
    if (paused.size > 500) paused.clear();
    paused.set(id, { stamp, rows });
    return rows;
  };
  const listed = async (ids: ReadonlySet<string>): Promise<{ id: string; title: string; status: string; updatedAt: string }[]> => !ids.size ? [] : (await listSummaries(o.store)).filter((row) => ids.has(String(row.id))).map((row) => ({ id: String(row.id), title: text(row.title).slice(0, 200), status: text(row.status), updatedAt: text(row.updatedAt) }));
  const ports = {
    canRun: o.allowReal, models, folders: o.folders, nextRun, screen: () => o.screen?.() ?? null,
    /** A conversation that is not listed: put away by the person, or its file is gone or cannot be read any more. */
    broken: (ids: readonly string[]): { id: string; why: "gone" | "damaged" }[] => ids.flatMap((id) => {
      try { if (existsSync(join(o.store.directory, "deleted-sessions", `${id}.json`))) return []; o.store.readJournal(id); return []; }
      catch (error) { return [{ id, why: (error as NodeJS.ErrnoException).code === "ENOENT" ? "gone" as const : "damaged" as const }]; }
    }),
    servers: () => may("allowMcp") && o.enabled("mcp") ? loadMcpServers(o.stateDir).servers.map((row) => ({ id: String(row.id), name: text(row.name) || String(row.id) })) : [],
    permitted: o.permitted,
    home(name: string): string {
      const base = join(o.webRuns, BOT_FOLDERS), plain = [...name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/[. ]+$/, "").trim()].slice(0, 40).join("") || "bot", safe = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(plain) ? `${plain}_` : plain; mkdirSync(base, { recursive: true });
      // Never the folder of a bot that had this name before.
      for (let at = 1; ; at += 1) { const own = join(base, at === 1 ? safe : `${safe} ${at}`); try { mkdirSync(own); return own; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || at > 999) throw error; } }
    },
    /** Nothing saved: a model given through the environment is as good. */
    hasModel(): boolean { if (models().length) return true; try { return !!(o.resolveProvider?.({ providerId: null, model: null, reasoningEffort: null }, "ensemble") as { model?: unknown } | undefined)?.model; } catch { return false; } },
    async create(input: { botId: string; text: string; root: string; title: string | null; model: Choice | null }): Promise<string> {
      const id = String(accepted(await o.sessions("POST", ["api", "sessions"], { task: input.text, root: input.root, plugin_ref: { plugin: "ensemble", id: input.botId }, ...(input.model ? { model_selection: { provider_id: input.model.providerId, model: input.model.model } } : {}) })).id);
      if (input.title) await o.sessions("PATCH", ["api", "sessions", id], { title: input.title });
      return id;
    },
    send: async (id: string, words: string): Promise<boolean> => { const reply = await o.sessions("POST", ["api", "sessions", id, "messages"], { text: words }); return !!reply && reply[0] < 400; },
    async run(id: string, { rights }: { rights: Rights }): Promise<{ state: "done" | "waiting" | "failed" | "stopped"; text: string }> {
      // The mode in which everything that changes something asks, whatever the last person's run in it used.
      const reply = await o.sessions("POST", ["api", "sessions", id, "run"], { permission_mode: "build", allow_mcp: may("allowMcp") && rights.connectors !== "never", allow_subagents: may("allowSubagents") && rights.helpers !== "never", allow_hooks: may("allowHooks"), ...(rights.browser === "never" ? { browser: false } : {}) });
      const body = bodyOf(reply);
      if (!reply || reply[0] >= 400) return { state: "failed", text: text(body.error) || "the run failed" };
      const session = o.store.readJournal(id) as Row, said = lastWords(session), stop = isDict(session.run_stop) ? session.run_stop.code : null;
      if (Array.isArray(body.pending) && body.pending.length || body.pending_question) return { state: "waiting", text: said };
      if (stop === "cancelled") return { state: "stopped", text: said };
      return ["completed", "needs_review"].includes(text(body.status)) || said ? { state: "done", text: said } : { state: "failed", text: text(session.pause_reason) || text(body.status) };
    },
    stop: async (id: string): Promise<void> => { await o.sessions("POST", ["api", "sessions", id, "stop"], {}); o.cancel(id); },
    busy: (id: string): boolean => o.running.has(id),
    waits: (id: string): boolean => o.approvals().some((row) => row.sessionId === id),
    talks: listed,
    async waiting(ids: ReadonlySet<string>): Promise<Row[]> {
      const live = o.approvals().filter((row) => ids.has(row.sessionId)).map((row) => ({ talk: row.sessionId, kind: "approval", callId: row.callId, tool: row.tool, permission: row.kind, subject: shown(row.subject), canRemember: row.code === "approval_required" && !!row.remember?.exact.length, live: true }));
      const quiet = (await listed(ids)).filter((row) => row.status !== "completed" && row.status !== "running" && !o.running.has(row.id)).sort((a, b) => b.updatedAt < a.updatedAt ? -1 : 1).slice(0, MOST_PAUSED);
      return [...live, ...quiet.flatMap((row) => waitingIn(row.id, row.updatedAt))];
    },
    pulse: (ids: ReadonlySet<string>): string => [...[...o.running].filter((id) => ids.has(id)).sort(), "|", ...o.approvals().filter((row) => ids.has(row.sessionId)).map((row) => row.callId)].join(),
  };
  const slot = createOptionalSlot<EnsembleModule, EnsembleInstance>(o, "ensemble", (mod) => mod.createEnsemble({ ...ports, stateDir: o.stateDir, enabled: () => o.enabled("ensemble"), installed: () => optionalInstalled(o.stateDir, "ensemble") }), { ...(o.switchBus ? { switchBus: o.switchBus } : {}), onError: () => undefined });
  /** The plugin while it is on, for a conversation of one of its bots; null for every other conversation. */
  const forBot = (session: Row): EnsembleInstance | null => {
    if (!botOf(session) || !o.enabled("ensemble") || !optionalInstalled(o.stateDir, "ensemble")) return null;
    try { const instance = slot.get(); return instance?.owns(session) ? instance : null; } catch { return null; }
  };
  // Routines run while the plugin is on, also when nobody has opened its page.
  const open = (): void => { try { slot.get(); } catch { /* a damaged package reports itself when it is used */ } };
  const unsubscribe = o.switchBus?.subscribe(open);
  setImmediate(open);

  /** What a run of a bot's conversation is told, offered and refused. */
  const extension = (tools: () => readonly ToolRow[]): AgentExtension => {
    const refused = (context: AgentContext, name: string): string | null => {
      const bot = forBot(context.session);
      return bot ? bot.refuses(context.session, tools().find((row) => row.name === name) ?? { name, owner: name.startsWith("mcp__") ? "mcp" : "", gate: "" }) : null;
    };
    return {
      id: "ensemble",
      completionInstructions: (context) => { const words = forBot(context.session)?.instructions(context.session); return words ? [words] : []; },
      prepareRequest(context, request) {
        const bot = forBot(context.session);
        if (!bot) return request;
        const rows = new Map(tools().map((row) => [row.name, row]));
        return { ...request, tools: request.tools.filter((tool) => { const name = text(isDict(tool.function) ? tool.function.name : tool.name); return !bot.refuses(context.session, rows.get(name) ?? { name, owner: "", gate: "" }); }) };
      },
      beforeTool: (context, call) => { const why = refused(context, call.name); return why ? { ok: false, output: why, error: { code: "permission_denied", message: why } } : null; },
    };
  };
  return {
    http: createOptionalHttpPort("ensemble", ROUTES, () => slot.get(), { close: async () => { unsubscribe?.(); await slot.close(); } }),
    extension,
    rules: (session: Row, tools: readonly ToolRow[]) => forBot(session)?.rules(session, tools) ?? null,
    speaker: (session: Row): Row | null => forBot(session)?.speaker(session) ?? null,
    ran: (session: Row): void => { try { forBot(session)?.ran(session); } catch { /* what is noted down never fails a run */ } },
  };
}
