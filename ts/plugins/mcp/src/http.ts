/**
 * Streamable HTTP and legacy SSE transports (Python `mcp_http.py`, `sse.py`).
 *
 * Only https, http to this computer with `allowLoopbackHttp`, or http inside
 * the own network with `allowLanHttp`. No user name, password or fragment in
 * the URL; a query is kept, because many services take their key there, and is
 * never written into a message. Redirects fail closed so a credential never
 * follows a new destination. Authentication headers come from named
 * environment variables (Authorization / X-Api-Key only). A truthy `oauth`
 * object then replaces Authorization. A JSON or SSE reply is capped; remote
 * details are never surfaced, only the kind of problem (problems.ts).
 */
import { lookup } from "node:dns/promises";
import { isDict } from "@xueness/contracts";
import type { Context } from "@xueness/kernel";
import { checkTransport, isIpLiteral, isLoopbackLiteral, isPrivateAddress, isThisComputer, ProviderConfigError, pyUrlSplit, type SplitUrl } from "@xueness/providers";
import type { Row } from "./names.ts";
import { oauthAuthorization } from "./oauth.ts";
import { networkProblem, statusProblem } from "./problems.ts";
import { callTimeoutMs, McpSessionEndedError, McpTransportError, RpcChannel } from "./rpc.ts";
import type { Transport } from "./stdio.ts";

/** A screenshot or a document in one reply; what the model gets of it is cut later. */
const MAX_BODY = 20 * 1024 * 1024;
const USER_WAIT_MS = 600_000;

/** Python `_transport_timeout`: an elicitation server may pause inside one read. A tool call has its own, longer limit. */
function transportTimeoutMs(server: Row, connectMs: number, message: Row): number {
  const timeoutMs = message.method === "tools/call" ? callTimeoutMs(server) : connectMs;
  return server.elicitation === true ? Math.max(timeoutMs, USER_WAIT_MS + timeoutMs) : timeoutMs;
}

async function withOauth(server: Row, headers: Record<string, string>): Promise<Record<string, string>> {
  const authorization = await oauthAuthorization(server).catch(() => { throw new McpTransportError("OAuth authorization required", "auth"); });
  if (authorization) headers.Authorization = authorization;
  return headers;
}

export function checkedUrl(server: Row): string {
  const url = typeof server.url === "string" ? server.url : "", invalid = (problem: McpTransportError["problem"]): never => { throw new McpTransportError("invalid MCP URL", problem); };
  let parts: SplitUrl;
  try { parts = pyUrlSplit(url); } catch { return invalid("address"); }
  if (parts.username !== null || parts.password !== null || parts.fragment || !parts.hostname) return invalid("address");
  try { checkTransport(parts, { allowLoopbackHttp: server.allowLoopbackHttp === true, allowLanHttp: server.allowLanHttp === true }, "invalid MCP URL"); }
  catch (error) { const problem = error instanceof ProviderConfigError ? error.problem : null; return invalid(problem === "http_computer" || problem === "http_network" || problem === "http_internet" ? problem : "address"); }
  return url;
}

/** The address for people: what a query carries may be a key. */
export function shownUrl(url: string): string {
  const cut = url.indexOf("?");
  return cut < 0 ? url : `${url.slice(0, cut)}?${url.slice(cut + 1).split("#", 1)[0]!.split("&").map((pair) => pair.includes("=") ? `${pair.slice(0, pair.indexOf("="))}=…` : "…").join("&")}`;
}

/** Plain HTTP by name stays on this computer or in the own network, whatever the name's DNS answer says. */
async function usableUrl(server: Row): Promise<string> {
  const url = checkedUrl(server), { scheme, hostname } = pyUrlSplit(url);
  if (scheme === "https" || !hostname || isIpLiteral(hostname)) return url;
  const own = isThisComputer(hostname), rows = await lookup(hostname, { all: true }).catch((error: unknown) => { throw new McpTransportError("HTTP MCP request failed (remote details suppressed)", networkProblem(error)); });
  if (!rows.length || rows.some(({ address }) => !isLoopbackLiteral(address) && (own || !isPrivateAddress(address)))) throw new McpTransportError("invalid MCP URL", "http_internet");
  return url;
}

export function authHeaders(server: Row, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const headers: Record<string, string> = {};
  const configured = server.headersEnv ?? {};
  if (!isDict(configured)) throw new McpTransportError("invalid authentication header configuration");
  for (const [key, name] of Object.entries(configured)) {
    if (!["authorization", "x-api-key"].includes(key.toLowerCase()) || typeof name !== "string") throw new McpTransportError("invalid authentication header configuration");
    const value = env[name] ?? "";
    if (!value || value.includes("\r") || value.includes("\n")) throw new McpTransportError("authentication environment variable missing or invalid", "env");
    headers[key] = value;
  }
  return headers;
}

/** Server-sent events, one JSON message per `data:` block (event name kept for legacy SSE). */
export async function* sseEvents(body: ReadableStream<Uint8Array>, limit = MAX_BODY): AsyncGenerator<{ event: string; data: string }> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  // The line that has not ended yet, in pieces: joining it on every chunk would copy a large one again and again.
  let pieces: string[] = [], pending = 0;
  let total = 0;
  let eventBytes = 0;
  let event = "message";
  let data: string[] = [];
  for await (const chunk of body) {
    total += chunk.length;
    if (total > limit) throw new McpTransportError("MCP event stream too large", "too_large");
    const text = decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let newline = text.indexOf("\n"); newline !== -1; newline = text.indexOf("\n", start)) {
      pieces.push(text.slice(start, newline));
      const line = pieces.join("").replace(/\r$/, "");
      pieces = []; pending = 0; start = newline + 1;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) {
        const payload = line.slice(5).trimStart();
        eventBytes += Buffer.byteLength(payload, "utf8") + 1;
        if (eventBytes > MAX_BODY) throw new McpTransportError("MCP event too large", "too_large");
        data.push(payload);
      } else if (!line && data.length) {
        yield { event, data: data.join("\n") };
        event = "message"; data = []; eventBytes = 0;
      } else if (!line) event = "message";
    }
    if (start < text.length) { pieces.push(text.slice(start)); pending += text.length - start; }
    if (pending > MAX_BODY) throw new McpTransportError("MCP event too large", "too_large");
  }
}

async function readCapped(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BODY) throw new McpTransportError("MCP response too large", "too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A server that restarted, or forgot us, answers 404; several answer 400 and name the session. */
async function sessionEnded(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  return response.status === 400 && /session/i.test((await readCapped(response).catch(() => "")).slice(0, 4000));
}

function sessionIdOf(response: Response): string | null {
  const value = response.headers.get("mcp-session-id");
  if (!value) return null;
  if (value.length > 256 || [...value].some((char) => char.charCodeAt(0) < 33 || char.charCodeAt(0) > 126)) throw new McpTransportError("invalid MCP session id");
  return value;
}

/** Streamable HTTP: each POST carries one message; a request's reply comes back on its response. */
export class HttpTransport implements Transport {
  readonly #ctx: Context;
  readonly #server: Row;
  readonly #timeoutMs: number;
  #sessionId: string | null = null;
  #started = false;
  protocolVersion: string | null = null;
  channel: RpcChannel;

  constructor(ctx: Context, server: Row, timeoutMs: number) {
    this.#ctx = ctx;
    this.#server = server;
    this.#timeoutMs = timeoutMs;
    this.channel = new RpcChannel((message, signal) => this.#post(message, signal));
  }

  get active(): boolean {
    return this.#started && !this.channel.closed;
  }
  get sessionId(): string | null { return this.#sessionId; }

  markStarted(): void {
    this.#started = true;
  }

  async headers(accept = "application/json, text/event-stream"): Promise<Record<string, string>> {
    return withOauth(this.#server, {
      ...authHeaders(this.#server), "Content-Type": "application/json", Accept: accept,
      ...(this.#sessionId ? { "Mcp-Session-Id": this.#sessionId } : {}),
      ...(this.protocolVersion ? { "MCP-Protocol-Version": this.protocolVersion } : {}),
    });
  }

  async #post(message: Row, signal?: AbortSignal): Promise<void> {
    const channel = this.channel;
    const requestSignal = AbortSignal.any([AbortSignal.timeout(transportTimeoutMs(this.#server, this.#timeoutMs, message)), ...(signal ? [signal] : [])]);
    const known = this.#sessionId;
    const response = await this.#ctx.fetch(await usableUrl(this.#server), {
      method: "POST", headers: await this.headers(), body: JSON.stringify(message), redirect: "error", signal: requestSignal,
    }).catch((error: unknown) => { throw new McpTransportError("HTTP MCP request failed (remote details suppressed)", networkProblem(error)); });
    try {
      const sessionId = sessionIdOf(response);
      if (sessionId) this.#sessionId = sessionId;
      if (!("id" in message) || "result" in message || "error" in message) { await response.body?.cancel().catch(() => {}); return; }
      if (response.status < 200 || response.status > 299) {
        if (known && await sessionEnded(response)) throw new McpSessionEndedError(known);
        throw new McpTransportError("HTTP MCP request failed (remote details suppressed)", statusProblem(response.status));
      }
      let answered = false;
      const reply = (value: Row): void => {
        if (value.id === message.id && !("method" in value)) {
          if (value.jsonrpc !== "2.0") throw new McpTransportError("invalid HTTP MCP response", "not_mcp");
          if ("error" in value) throw new McpTransportError("HTTP MCP server rejected request", "refused");
          if (!isDict(value.result)) throw new McpTransportError("invalid HTTP MCP response", "not_mcp");
          answered = true;
        }
        channel.receive(value);
      };
      if ((response.headers.get("content-type") ?? "").includes("text/event-stream") && response.body) {
        for await (const { data } of sseEvents(response.body)) {
          let parsed: unknown;
          try { parsed = JSON.parse(data); } catch { throw new McpTransportError("invalid HTTP MCP response", "not_mcp"); }
          if (!isDict(parsed)) continue;
          reply(parsed);
          if (answered) break;
        }
        await response.body.cancel().catch(() => {});
        if (!answered) throw new McpTransportError("HTTP MCP request failed (remote details suppressed)");
        return;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(await readCapped(response)); } catch (error) { throw error instanceof McpTransportError ? error : new McpTransportError("invalid HTTP MCP response", "not_mcp"); }
      if (!isDict(parsed) || parsed.id !== message.id) throw new McpTransportError("invalid HTTP MCP response", "not_mcp");
      reply(parsed);
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      throw error instanceof McpTransportError ? error : new McpTransportError("HTTP MCP request failed (remote details suppressed)", networkProblem(error));
    }
  }

  async open(): Promise<void> {
    await usableUrl(this.#server);
    this.#started = false;
    this.#sessionId = null;
    this.protocolVersion = null;
    this.channel = new RpcChannel((message, signal) => this.#post(message, signal));
  }

  async close(): Promise<void> {
    // Session deletion is optional in the protocol; closing never replays a call.
    this.#started = false;
    this.#sessionId = null;
    this.channel.close(new McpTransportError("HTTP MCP disconnected"));
  }
}

/** Legacy SSE: a GET event stream names a same-origin POST endpoint; replies arrive on the stream. */
export class SseTransport implements Transport {
  readonly #ctx: Context;
  readonly #server: Row;
  readonly #timeoutMs: number;
  #endpoint: string | null = null;
  #abort: AbortController | null = null;
  #started = false;
  protocolVersion: string | null = null;
  channel: RpcChannel;

  constructor(ctx: Context, server: Row, timeoutMs: number) {
    this.#ctx = ctx;
    this.#server = server;
    this.#timeoutMs = timeoutMs;
    this.channel = new RpcChannel((message, signal) => this.#post(message, signal));
  }

  get active(): boolean {
    return this.#started && !!this.#endpoint && !this.channel.closed;
  }

  markStarted(): void {
    this.#started = true;
  }

  async #headers(accept: string): Promise<Record<string, string>> {
    return withOauth(this.#server, { ...authHeaders(this.#server), "Content-Type": "application/json", Accept: accept, ...(this.protocolVersion ? { "MCP-Protocol-Version": this.protocolVersion } : {}) });
  }

  async #post(message: Row, signal?: AbortSignal): Promise<void> {
    if (!this.#endpoint || this.channel.closed) throw new McpTransportError("SSE MCP disconnected");
    const requestSignal = AbortSignal.any([AbortSignal.timeout(transportTimeoutMs(this.#server, this.#timeoutMs, message)), ...(signal ? [signal] : [])]);
    // The endpoint has the address's host; what that name stands for may have changed since.
    await usableUrl(this.#server);
    const response = await this.#ctx.fetch(this.#endpoint, { method: "POST", headers: await this.#headers("application/json, text/event-stream"), body: JSON.stringify(message), redirect: "error", signal: requestSignal })
      .catch((error: unknown) => { throw new McpTransportError("SSE MCP request failed (details suppressed)", networkProblem(error)); });
    await response.body?.cancel().catch(() => {});
    if (![200, 202, 204].includes(response.status)) throw new McpTransportError("SSE MCP request failed (details suppressed)", statusProblem(response.status));
  }

  async open(): Promise<void> {
    await this.close();
    this.channel = new RpcChannel((message, signal) => this.#post(message, signal));
    const channel = this.channel;
    const url = await usableUrl(this.#server);
    const headers = await this.#headers("text/event-stream").catch((error: unknown) => { throw new McpTransportError("SSE MCP initialization failed", error instanceof McpTransportError ? error.problem : "other"); });
    const abort = new AbortController();
    this.#abort = abort;
    // The connect timeout must not end the stream itself, so it aborts only until the endpoint arrives.
    let late = false;
    const connecting = setTimeout(() => { late = true; abort.abort(); }, this.#timeoutMs);
    let response: Response;
    try {
      response = await this.#ctx.fetch(url, { method: "GET", headers, redirect: "error", signal: abort.signal })
        .catch((error: unknown) => { throw new McpTransportError("SSE MCP initialization failed", late ? "timeout" : networkProblem(error)); });
      if (!(response.headers.get("content-type") ?? "").includes("text/event-stream") || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new McpTransportError("SSE MCP initialization failed", response.ok ? "not_mcp" : statusProblem(response.status));
      }
      let ready!: (ok: boolean) => void;
      const endpoint = new Promise<boolean>((resolve) => (ready = resolve));
      const base = new URL(url);
      void (async () => {
        try {
          for await (const { event, data } of sseEvents(response.body!, Number.MAX_SAFE_INTEGER)) {
            if (event === "endpoint") {
              const target = new URL(data, base);
              if (target.protocol !== base.protocol || target.hostname !== base.hostname || target.port !== base.port || target.username || target.password || target.hash) throw new McpTransportError("cross-origin SSE endpoint");
              this.#endpoint = target.href;
              ready(true);
            } else if (event === "message") {
              let parsed: unknown;
              try { parsed = JSON.parse(data); } catch { continue; }
              channel.receive(parsed);
            }
          }
        } catch { /* the connection is gone */ }
        finally { this.#started = false; channel.close(new McpTransportError("SSE MCP disconnected")); ready(false); }
      })();
      const ok = await endpoint;
      if (!ok || !this.#endpoint) { await this.close(); throw new McpTransportError("SSE MCP initialization failed", late ? "timeout" : "not_mcp"); }
    } finally {
      clearTimeout(connecting);
    }
  }

  async close(): Promise<void> {
    this.#started = false;
    this.#endpoint = null;
    this.#abort?.abort();
    this.#abort = null;
    this.channel.close(new McpTransportError("SSE MCP disconnected"));
  }
}
