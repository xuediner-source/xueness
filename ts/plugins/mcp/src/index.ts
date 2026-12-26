/** MCP tools, lifecycle and metadata runtime for one plugin activation. */
import { isDict, pyJsonDumps, type JsonSchema } from "@xueness/contracts";
import type { ToolDefinition, ToolResult } from "@xueness/engine-tools";
import { definePlugin, type BundledPlugin } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };
import { McpClient } from "./client.ts";
import { projectResourceContents } from "./content.ts";
import { CATALOG_CHARS, clipChars, mcpSubject, MCP_PREFIX, parseNamespaced, toolNames, toolSchema, type Row } from "./names.ts";
import { PROBLEM_TEXT, type McpProblem } from "./problems.ts";
import { McpConnectionPool, type McpActivityEvent, type McpConnectionLease, type McpRuntimeBinding } from "./runtime.ts";

export * from "./names.ts";
export { PROBLEM_TEXT, PROBLEM_TEXT_ZH, type McpProblem } from "./problems.ts";
export * from "./content.ts";
export * from "./resources-http.ts";
export { mcpPackageImporter } from "./package-importer.ts";
export * from "./runtime.ts";
export { mcpRuntimeExtension } from "./runtime-extension.ts";
export { validateRuntimeMcpServers, mergeRuntimeMcpServers } from "./config.ts";
export { createMcpRuntimeApi } from "./runtime-api.ts";
export { checkServer, createMcpOpsHttp, loadServers } from "./mcp-ops-http.ts";
export { discoverOauth, discoverOauthEndpoints, mergeOauthConfig, registerOAuthClient, revokeToken, wellKnownUrl } from "./oauth-discovery.ts";
export { createElicitationHttp } from "./elicitation-http.ts";
export { resetElicitationState, cancelServerElicitations } from "./elicitation-protocol.ts";
export { createAppsHttp } from "./apps-http.ts";
export {
  appsClientCapabilities, appsConnect, appsDisconnect, appsEnabled, appsReady, appsSnapshot, appsToolsVisible,
  appsToolContext, appsResponseFor, isAppsUiUri, openAppsResource, resetAppsState, validateAppsConnect,
  waitForAppConnection, APPS_CAPABILITY,
  type AppsConnectionSnapshot, type AppsConnectParams, type AppsGuard, type AppsWaitResult,
} from "./apps-protocol.ts";

const failure = (code: string, message: string): ToolResult<never> => ({ ok: false, output: message, error: { code, message } });
export { McpClient, kindOf } from "./client.ts";
export { childEnvironment } from "./stdio.ts";
export { checkedUrl, authHeaders, shownUrl, sseEvents } from "./http.ts";
export { isServerRequest, serverRequestReply, versionLadder, handshakeOf, timeoutMs, SUPPORTED_PROTOCOL_VERSIONS, McpCancelledError } from "./rpc.ts";

export interface McpRun {
  servers: readonly Row[];
  cwd: string;
}

type ResourceKind = "resources" | "prompts";
type Special = { kind: ResourceKind; operation: "list" | "read" | "subscribe" | "unsubscribe" };
interface Bound {
  lease: McpConnectionLease;
  client: McpClient;
  server: Row;
  names: Map<string, string>;
  specials: Map<string, Special>;
  registered: Set<string>;
  disposers: Map<string, () => Promise<void>>;
  refresh: Promise<void>;
  removeActivity: () => void;
}

const VALIDATION_SCHEMA: JsonSchema = { type: "object" };

function specialSchema(serverId: string, kind: ResourceKind, operation: Special["operation"]): Row {
  const properties = operation === "list" ? {} : { key: { type: "string" }, ...(kind === "prompts" && operation === "read" ? { arguments: { type: "object" } } : {}) };
  const description = operation === "subscribe" || operation === "unsubscribe" ? `Manage untrusted MCP ${kind} subscription; exact approval required` : `Read untrusted MCP ${kind} ${operation}; exact approval required`;
  return toolSchema(serverId, { name: `_xueness_${kind}_${operation}`, description, inputSchema: { type: "object", properties, required: operation === "list" ? [] : ["key"] } });
}

/** C-TOOL-02: the connection's `alwaysLoad` config, matched against the server-side tool name (host specials carry none). */
function alwaysLoadMatcher(server: Row): (rawName: string | null) => boolean {
  const value = server.alwaysLoad;
  if (value === true) return (rawName) => rawName !== null;
  const names = Array.isArray(value) ? new Set(value.filter((name): name is string => typeof name === "string" && !!name.trim())) : null;
  return (rawName) => rawName !== null && names?.has(rawName) === true;
}

export function serverTools(server: Row, tools: readonly Row[], capabilities: Row, call: (name: string, input: Row, signal?: AbortSignal) => Promise<ToolResult>): ToolDefinition[] {
  const id = String(server.id);
  const alwaysLoad = alwaysLoadMatcher(server);
  const named = [...toolNames(id, tools)];
  const schemas = named.map(([name, tool]) => { const schema = toolSchema(id, tool); return { ...schema, function: { ...schema.function as Row, name } } as Row; });
  for (const kind of ["resources", "prompts"] as const) {
    if (!(kind in capabilities)) continue;
    const operations: Special["operation"][] = kind === "resources" && isDict(capabilities.resources) && capabilities.resources.subscribe === true
      ? ["list", "read", "subscribe", "unsubscribe"] : ["list", "read"];
    for (const operation of operations) {
      const schema = specialSchema(id, kind, operation);
      const name = (schema.function as Row).name;
      if (!schemas.some((row) => (row.function as Row).name === name)) schemas.push(schema);
    }
  }
  return schemas.map((schema, index) => {
    const fn = schema.function as Row;
    const name = String(fn.name);
    // Only real server tools carry the connection's alwaysLoad; host specials are matched by nothing.
    const own = named[index]?.[1].name, raw = typeof own === "string" ? own : null;
    return {
      name, description: String(fn.description), inputSchema: VALIDATION_SCHEMA, modelSchema: fn.parameters as JsonSchema,
      gate: "mcp", mutating: true, concurrencySafe: false, requires: {}, subjectKind: "text",
      ...(alwaysLoad(raw) ? { alwaysLoad: true } : {}),
      subject: (input: Row) => mcpSubject(name, input),
      run: (input: Row, env) => call(name, input, env.signal),
    } satisfies ToolDefinition<Row> as ToolDefinition;
  });
}

const failed = (message: string): ToolResult => ({ ...failure("mcp_error", message), user_reason: "MCP 调用失败。" });
const unreachable = (server: string, problem: McpProblem | null): ToolResult => failed(`The connector ${pyJsonDumps(server)} can not be used now: ${PROBLEM_TEXT[problem ?? "other"]}. Calling it again will not help; tell the user if the task needs it.`);
const brokenOff = (server: string, problem: McpProblem): ToolResult => failed(`The connector ${pyJsonDumps(server)} failed during this call: ${PROBLEM_TEXT[problem]}. It is not known whether the call had an effect.`);
const cancelled = (name: string): ToolResult => failure("cancelled", `${name} cancelled`);

export function createMcp(options: { run(): McpRun | null; binding?: McpRuntimeBinding; onActivity?: (event: McpActivityEvent) => void }): BundledPlugin {
  return {
    manifest,
    plugin: definePlugin({
      name: "mcp",
      async apply(ctx) {
        const run = options.run();
        if (!run) return;
        const pool = new McpConnectionPool(ctx, { idleGraceMs: 0, onActivity: options.onActivity });
        const binding = options.binding;
        if (binding) binding.current = pool;
        const bound = new Map<string, Bound>();
        let unloading = false;
        const cleanup = async (): Promise<void> => {
          unloading = true;
          for (const entry of bound.values()) entry.removeActivity();
          await Promise.all([...bound.values()].map(async (entry) => {
            await unregister(entry);
            await entry.lease.release();
          }));
          bound.clear();
          await pool.close();
          if (binding?.current === pool) delete binding.current;
        };
        // Register before tools so unloading first unregisters/drains calls, then closes connections.
        ctx.scope.add(cleanup);

        const register = async (entry: Bound, tools: readonly Row[]): Promise<void> => {
          const oldDisposers = [...entry.disposers.values()];
          entry.disposers.clear();
          await Promise.all(oldDisposers.map((dispose) => dispose().catch(() => {})));
          if (unloading || !ctx.scope.active) {
            entry.names.clear();
            entry.specials.clear();
            entry.registered.clear();
            return;
          }
          const nextNames = new Map<string, string>();
          const nextSpecials = new Map<string, Special>();
          const nextRegistered = new Set<string>();
          const nextDisposers = new Map<string, () => Promise<void>>();
          const named = toolNames(String(entry.server.id), tools);
          for (const definition of serverTools(entry.server, tools, entry.client.capabilities, (name, input, signal) => call(entry, name, input, signal))) {
            try {
              const dispose = ctx.tool(definition);
              nextDisposers.set(definition.name, dispose);
              nextRegistered.add(definition.name);
              const raw = named.get(definition.name);
              if (raw) nextNames.set(definition.name, typeof raw.name === "string" ? raw.name : "");
              else if (definition.name.startsWith(`mcp__${String(entry.server.id)}___xueness_`)) {
                const suffix = definition.name.slice(`mcp__${String(entry.server.id)}___xueness_`.length);
                const match = suffix.match(/^(resources|prompts)_(list|read|subscribe|unsubscribe)$/);
                if (match) nextSpecials.set(definition.name, { kind: match[1] as ResourceKind, operation: match[2] as Special["operation"] });
              }
            } catch { /* a name that another server already has keeps the first registration */ }
          }
          entry.names = nextNames;
          entry.specials = nextSpecials;
          entry.registered = nextRegistered;
          entry.disposers = nextDisposers;
        };

        const enqueueRefresh = <T>(entry: Bound, work: () => Promise<T>): Promise<T> => {
          const next = entry.refresh.then(work, work);
          entry.refresh = next.then(() => {}, () => {});
          return next;
        };

        const call = async (entry: Bound, name: string, input: Row, signal?: AbortSignal): Promise<ToolResult> => {
          // The server is the one that registered the tool: its id may hold what looks like the separator.
          const server = String(entry.server.id), parsed: [string, string] = [server, name.slice(MCP_PREFIX.length + server.length + 2)];
          if (unloading) return failed("mcp server not connected");
          if (signal?.aborted) return cancelled(name);
          try {
            await entry.refresh;
            if (unloading) return failed("mcp server not connected");
            if (!entry.client.active) {
              const ready = await enqueueRefresh(entry, async () => {
                if (unloading || !ctx.scope.active) return false;
                if (entry.client.active) return true;
                if (!await entry.client.start()) { entry.lease.markFailed(); return false; }
                const fresh = await entry.client.listTools();
                if (!entry.client.active || entry.client.error) { entry.lease.markFailed(); return false; }
                entry.lease.markConnected(fresh);
                await register(entry, fresh);
                return true;
              });
              const target = entry.names.get(name) ?? parsed[1];
              if (!ready) return unreachable(server, entry.client.problem);
              if (!entry.client.active || (!entry.client.tools.some((tool) => tool.name === target) && !entry.specials.has(name))) {
                return failed("mcp tool unavailable after reconnect");
              }
            }
            const special = entry.specials.get(name);
            if (special) {
              if (special.operation === "subscribe") await entry.client.subscribeResource(input.key, signal);
              else if (special.operation === "unsubscribe") await entry.client.unsubscribeResource(input.key, signal);
              else {
                const result = special.operation === "list" ? await entry.client.catalog(special.kind, signal) : { result: await entry.client.read(special.kind, input.key, input.arguments, signal) };
                if (special.operation === "read") {
                  const rich = projectResourceContents(parsed[0], (result as Row).result as Row);
                  if (rich) {
                    return rich.media.length
                      ? { ok: true, output: rich.text, media: rich.media, data: { server: parsed[0], untrusted: true, media: rich.attachments } }
                      : { ok: true, output: rich.text, data: { server: parsed[0], untrusted: true } };
                  }
                }
                const content = clipChars(pyJsonDumps(special.operation === "list" ? result : (result as Row).result, { ensureAscii: false }), CATALOG_CHARS);
                return { ok: true, output: content, data: { server: parsed[0], untrusted: true } };
              }
              return { ok: true, output: `MCP resource ${special.operation} request completed.`, data: { server: parsed[0], untrusted: true } };
            }
            const outcome = await entry.client.callTool(entry.names.get(name) ?? parsed[1], input, signal);
            if (outcome.cancelled) return cancelled(name);
            if (outcome.ok) {
              // Media rides the ToolResult only when present, so plain-text calls keep their exact shape.
              return outcome.media?.length
                ? { ok: true, output: outcome.text, media: outcome.media, data: { server: parsed[0], media: outcome.attachments } }
                : { ok: true, output: outcome.text, data: { server: parsed[0] } };
            }
            return outcome.toolError
              ? { ok: false, output: `MCP tool returned an error:\n${outcome.error ?? ""}`, error: { code: "mcp_tool_error", message: outcome.error ?? "" }, data: { server: parsed[0] } }
              : entry.client.problem && entry.client.problem !== "other" ? brokenOff(server, entry.client.problem) : failed(outcome.error ?? "mcp call failed");
          } catch (error) {
            if (signal?.aborted || error instanceof Error && error.name === "McpCancelledError") return cancelled(name);
            return failed("mcp call failed");
          }
        };

        const unregister = async (entry: Bound): Promise<void> => {
          const oldDisposers = [...entry.disposers.values()];
          entry.disposers.clear();
          await Promise.all(oldDisposers.map((dispose) => dispose().catch(() => {})));
          entry.names.clear();
          entry.specials.clear();
          entry.registered.clear();
        };

        const refreshTools = (entry: Bound): void => {
          void enqueueRefresh(entry, async () => {
            if (unloading || !ctx.scope.active) return;
            let tools = await entry.client.listTools();
            for (let attempt = 0; entry.client.toolsDirty && attempt < 4; attempt += 1) tools = await entry.client.listTools();
            if (!entry.client.active || entry.client.error) { entry.lease.markFailed(); await unregister(entry); return; }
            entry.lease.markConnected(tools);
            await register(entry, tools);
          }).catch(() => {});
        };

        // Side by side, so that several servers that do not answer cost one wait; registered in their order.
        // Disabling the plugin mid-start closes the pool: nothing new is spawned then.
        const leases = await Promise.all(run.servers.map((server) => pool.closed ? null : pool.acquire(server, run.cwd).catch(() => null)));
        for (const [index, server] of run.servers.entries()) {
          const lease = leases[index];
          if (!lease) continue;
          if (unloading) { await lease.release(); continue; }
          const entry: Bound = {
            lease, client: lease.client, server, names: new Map(), specials: new Map(), registered: new Set(), disposers: new Map(),
            refresh: Promise.resolve(), removeActivity: () => {},
          };
          bound.set(String(server.id), entry);
          entry.removeActivity = entry.client.onActivity((event) => {
            if (event !== "tools_changed" || unloading) return;
            refreshTools(entry);
          });
          await register(entry, lease.tools);
          if (entry.client.toolsDirty) refreshTools(entry);
        }
      },
    }),
  };
}

export const mcp: BundledPlugin = createMcp({ run: () => null });
