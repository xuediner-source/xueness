/**
 * One HTTP exchange with urllib's failure semantics.
 *
 * - `timeoutMs` bounds every idle socket period (Python's socket timeout);
 *   `deadlineMs` (`performance.now()` clock) bounds the whole exchange like
 *   `_SocketDeadlineGuard`; `signal` is cancellation. Failures are typed by
 *   Python family: `ProviderTransportError` for urllib's `URLError` / `OSError`
 *   (retryable), `ProviderProtocolError` for `HTTPException` (never retried).
 * - No redirects are followed and no cookies, compression or keep-alive.
 */
import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import type { Readable } from "node:stream";
import tls from "node:tls";
import zlib from "node:zlib";
import { ProviderCancelled, ProviderProtocolError, ProviderRequestError, ProviderTransportError, type TransportHint } from "./errors.ts";
import { isTlsCode } from "./failure-codes.ts";
import { isIpLiteral, type SplitUrl } from "./endpoint.ts";
import { ByteQueue, originAgent } from "./http-buffer.ts";
import { IdleTimer } from "./idle.ts";
import { lookupFor, PLAIN_HTTP_OUTSIDE } from "./own-network.ts";
import { httpsProxyFor, pyUnquote, type ProxyTarget } from "./proxy.ts";
import { trustedSecureContext } from "./trust.ts";

export interface HttpRequestSpec {
  url: SplitUrl;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body: Uint8Array | null;
  timeoutMs: number;
  deadlineMs?: number | null;
  signal?: AbortSignal | null;
  /** Null for loopback literals, which never use a proxy. */
  proxy?: ProxyTarget | null;
  /** True for SSE/streaming responses (disables gzip negotiation). */
  streaming?: boolean;
}

const CONNECT_PHASE = new Set(["connect"]);
const HIGH_WATER_BYTES = 1 << 20;

const TRANSPORT_CODES: Record<string, ["timeout" | "service_unready" | "connection_failed", string]> = {
  ECONNREFUSED: ["service_unready", "ConnectionRefusedError"],
  ETIMEDOUT: ["timeout", "TimeoutError"],
  ECONNRESET: ["connection_failed", "ConnectionResetError"],
  EPIPE: ["connection_failed", "BrokenPipeError"],
  ECONNABORTED: ["connection_failed", "ConnectionAbortedError"],
};

/** Response with a bounded, O(n)-queued, failure-typed body reader. */
export class HttpResponse {
  readonly status: number;
  readonly #exchange: Exchange;
  readonly #res: http.IncomingMessage;
  readonly #stream: Readable;
  readonly #decoder: zlib.Gunzip | zlib.Inflate | null;
  readonly #queue = new ByteQueue();
  #ended = false;
  #decodeError: Error | null = null;
  #wake: (() => void) | null = null;

  constructor(exchange: Exchange, res: http.IncomingMessage) {
    this.status = res.statusCode ?? 0;
    this.#exchange = exchange;
    this.#res = res;
    exchange.blocked(false);
    const enc = (res.headers["content-encoding"] ?? "").trim().toLowerCase();
    const isSse = (res.headers["content-type"] ?? "").toLowerCase().includes("text/event-stream");
    const decoder = !isSse && (enc === "gzip" || enc === "x-gzip")
      ? zlib.createGunzip()
      : !isSse && enc === "deflate"
        ? zlib.createInflate()
        : null;
    this.#decoder = decoder;
    this.#stream = decoder ? res.pipe(decoder) : res;
    this.#stream.on("data", (chunk: Buffer) => {
      this.#queue.push(chunk);
      if (this.#queue.length > HIGH_WATER_BYTES) this.#stream.pause();
      this.#notify();
    });
    res.on("end", () => {
      exchange.finished();
      if (!decoder) {
        this.#ended = true;
        this.#notify();
      }
    });
    if (decoder) {
      decoder.on("end", () => {
        this.#ended = true;
        this.#notify();
      });
      decoder.on("error", () => {
        this.#decodeError ??= new ProviderProtocolError("ContentDecodeError", "invalid compressed HTTP body");
        this.#notify();
      });
    }
    res.on("error", () => {
      decoder?.destroy();
      this.#notify();
    });
    res.on("close", () => {
      if (!res.complete) decoder?.destroy();
      this.#notify();
    });
  }

  /** First value of a header, case-insensitive (Python's `Message.get`). */
  header(name: string): string | undefined {
    const lower = name.toLowerCase();
    const raw = this.#res.rawHeaders;
    for (let index = 0; index + 1 < raw.length; index += 2) {
      if ((raw[index] as string).toLowerCase() === lower) return raw[index + 1];
    }
    return undefined;
  }

  /** Change the idle timeout (diagnostic error bodies use 0.25 s). */
  setIdleTimeout(ms: number): void { this.#exchange.setIdleTimeout(ms); }

  #notify(): void { const wake = this.#wake; this.#wake = null; wake?.(); }

  #take(count: number): Buffer {
    const out = this.#queue.take(count);
    if (this.#queue.length < HIGH_WATER_BYTES && this.#stream.isPaused()) this.#stream.resume();
    return out;
  }

  async #more(): Promise<void> {
    if (this.#decodeError) throw this.#decodeError;
    const failure = this.#exchange.bodyFailure(this.#res);
    if (failure === "eof") { this.#ended = true; return; }
    if (failure) throw failure;
    this.#exchange.blocked(true);
    try {
      await new Promise<void>((resolve) => { this.#wake = resolve; if (this.#stream.isPaused()) this.#stream.resume(); });
    } finally { this.#exchange.blocked(false); }
  }

  /** The rest of the buffer at the end of the body, or the reset that ended it. */
  #rest(): Buffer {
    if (this.#decodeError) throw this.#decodeError;
    if (!this.#queue.length) { const failure = this.#exchange.abruptEnd(this.#res); if (failure) throw failure; }
    return this.#take(this.#queue.length);
  }

  /** `readline(limit)`: up to `limit` bytes, through the first newline. */
  async readline(limit: number): Promise<Buffer> {
    for (;;) {
      const newline = this.#queue.indexOfByte(0x0a, limit);
      if (newline >= 0) return this.#take(newline + 1);
      if (this.#queue.length >= limit) return this.#take(limit);
      if (this.#ended) return this.#rest();
      await this.#more();
    }
  }

  /** `read(limit)`: until `limit` bytes or the end of the body. */
  async read(limit: number): Promise<Buffer> {
    for (;;) {
      if (this.#queue.length >= limit) return this.#take(limit);
      if (this.#ended) return this.#rest();
      await this.#more();
    }
  }

  close(): void { this.#decoder?.destroy(); this.#exchange.close(); }
}

class Exchange {
  phase: "connect" | "response" | "body" = "connect";
  reason: Error | null = null;
  socketError: string | null = null;
  req: http.ClientRequest | null = null;
  socket: Socket | null = null;
  #done = false;
  #pooled = false;
  #cleanups: (() => void)[] = [];
  #timers: NodeJS.Timeout[] = [];
  #onAbort: (() => void) | null = null;
  readonly #spec: HttpRequestSpec;
  readonly #idle: IdleTimer;

  constructor(spec: HttpRequestSpec) {
    this.#spec = spec;
    this.#idle = new IdleTimer(spec.timeoutMs, () => this.kill(this.timeoutError()));
  }

  setPooled(pooled: boolean): void { this.#pooled = pooled; }

  /** Bound `socket` by the idle timeout (Python's socket timeout); returns the untrack hook. */
  track(socket: Socket): () => void {
    const untrack = this.#idle.watch(socket);
    this.#cleanups.push(untrack);
    return untrack;
  }

  addCleanup(fn: () => void): void { this.#cleanups.push(fn); }

  #detachSocket(): void {
    const list = this.#cleanups;
    this.#cleanups = [];
    for (const fn of list) fn();
  }

  touch(): void { this.#idle.touch(); }
  sending(on: boolean): void { this.#idle.sending(on); }
  blocked(on: boolean): void { this.#idle.block(on); }
  finished(): void { this.#done = true; this.#idle.stop(); this.#detachSocket(); }
  kill(reason: Error): void {
    this.reason ??= reason;
    this.#idle.stop();
    this.#detachSocket();
    this.req?.destroy();
    this.socket?.destroy();
  }
  timeoutError(): ProviderTransportError {
    return new ProviderTransportError("timeout", CONNECT_PHASE.has(this.phase) ? "URLError" : "TimeoutError", "timed out");
  }
  setIdleTimeout(ms: number): void { this.#idle.set(ms); }

  watch(): void {
    const { deadlineMs, signal } = this.#spec;
    if (deadlineMs !== undefined && deadlineMs !== null) {
      const arm = (): void => {
        const left = deadlineMs - performance.now();
        if (left <= 0) {
          this.kill(new ProviderTransportError("timeout", "TimeoutError", "provider request deadline exceeded"));
          return;
        }
        const timer = setTimeout(arm, Math.ceil(left));
        timer.unref();
        this.#timers.push(timer);
      };
      const timer = setTimeout(arm, Math.max(0, Math.ceil(deadlineMs - performance.now())));
      timer.unref();
      this.#timers.push(timer);
    }
    if (signal) {
      this.#onAbort = () => this.kill(new ProviderCancelled());
      signal.addEventListener("abort", this.#onAbort, { once: true });
    }
  }

  abruptEnd(res: http.IncomingMessage): Error | null {
    if (this.reason) return this.reason;
    const code = this.socketError;
    if (!code || !TRANSPORT_CODES[code]) return null;
    if (res.headers["content-length"] !== undefined || /chunked/i.test(String(res.headers["transfer-encoding"] ?? ""))) return null;
    const [category, name] = TRANSPORT_CODES[code] as [never, string];
    return new ProviderTransportError(category, name);
  }

  bodyFailure(res: http.IncomingMessage): Error | "eof" | null {
    if (this.reason) return this.reason;
    if (!res.destroyed && !res.readableAborted && !res.errored) return null;
    if (this.socketError && TRANSPORT_CODES[this.socketError]) {
      const [category, name] = TRANSPORT_CODES[this.socketError] as [never, string];
      return new ProviderTransportError(category, name);
    }
    if (!/chunked/i.test(String(res.headers["transfer-encoding"] ?? ""))) return "eof";
    return new ProviderTransportError("connection_failed", "IncompleteRead", "incomplete read");
  }

  requestFailure(error: NodeJS.ErrnoException, hint: TransportHint | null = null): Error {
    if (this.reason) return this.reason;
    const code = error.code ?? "";
    if (isTlsCode(code)) hint = "tls";
    if (code.startsWith("HPE_")) return new ProviderProtocolError("BadStatusLine", "invalid HTTP response");
    if (code === "ERR_UNESCAPED_CHARACTERS" || code === "ERR_INVALID_CHAR") return new ProviderProtocolError("InvalidURL", "invalid URL");
    // Trying again leads to the same place.
    if (code === PLAIN_HTTP_OUTSIDE) return new ProviderRequestError({ category: "connection_failed", stage: "connect", noRetry: true, networkCode: code });
    if (this.phase === "connect") {
      const category = code === "ECONNREFUSED" ? "service_unready" : code === "ETIMEDOUT" ? "timeout" : "connection_failed";
      return new ProviderTransportError(category, "URLError", undefined, hint, code);
    }
    if (code === "ECONNRESET" && /socket hang up/.test(error.message)) {
      return new ProviderTransportError("connection_failed", "RemoteDisconnected", undefined, hint, code);
    }
    const [category, name] = TRANSPORT_CODES[code] ?? ["connection_failed", "OSError"];
    return new ProviderTransportError(category, name, undefined, hint, code);
  }

  close(): void {
    this.#idle.stop();
    this.#detachSocket();
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    if (this.#onAbort) this.#spec.signal?.removeEventListener("abort", this.#onAbort);
    this.#onAbort = null;
    // Preserve clean pooled keep-alive sockets after complete responses; destroy otherwise.
    if (!(this.#pooled && this.#done && !this.reason)) {
      this.req?.destroy();
      this.socket?.destroy();
    }
  }
}

/** `CONNECT host:port` through an HTTP proxy; resolves with the raw tunnel socket. */
function openTunnel(exchange: Exchange, spec: HttpRequestSpec, proxy: ProxyTarget, target: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => { if (!settled) { settled = true; fn(); } };
    const headers: Record<string, string> = { Host: target };
    if (proxy.authorization) headers["Proxy-Authorization"] = proxy.authorization;
    const req = http.request({ host: proxy.host, port: proxy.port, method: "CONNECT", path: target, headers, agent: false });
    exchange.req = req;
    let untrack = (): void => undefined;
    req.on("socket", (socket: Socket) => {
      exchange.socket = socket;
      untrack = exchange.track(socket);
      socket.once("connect", () => exchange.touch());
    });
    req.on("finish", () => exchange.sending(false));
    req.on("error", (error: NodeJS.ErrnoException) => finish(() => reject(exchange.requestFailure(error, "proxy"))));
    req.on("close", () => finish(() => reject(exchange.reason ?? new ProviderTransportError("connection_failed", "URLError", "Tunnel connection closed", "proxy"))));
    req.on("connect", (res, socket, head) => {
      untrack();
      exchange.touch();
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(() => reject(new ProviderTransportError("connection_failed", "URLError", "Tunnel connection failed", "proxy")));
        return;
      }
      if (exchange.reason || spec.signal?.aborted) {
        socket.destroy();
        finish(() => reject(exchange.reason ?? new ProviderCancelled()));
        return;
      }
      if (head && head.length > 0) socket.unshift(head);
      exchange.socket = socket;
      finish(() => resolve(socket));
    });
    req.end();
  });
}

function hasHeader(headers: Record<string, string>, lowerName: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === lowerName);
}

/** Send one request and resolve once the status line and headers arrive. */
export async function openHttp(spec: HttpRequestSpec): Promise<HttpResponse> {
  if (spec.signal?.aborted) throw new ProviderCancelled();
  const exchange = new Exchange(spec);
  exchange.watch();
  const secure = spec.url.scheme === "https";
  const host = spec.url.hostname ?? "";
  const port = spec.url.port ? Number(spec.url.port) : secure ? 443 : 80;
  const path = `${spec.url.path || "/"}${spec.url.query ? `?${spec.url.query}` : ""}`;
  const netloc = pyUnquote(spec.url.netloc);
  const proxy = secure ? (spec.proxy === undefined ? httpsProxyFor(spec.url.netloc) : spec.proxy) : null;
  const headers: Record<string, string> = {
    ...spec.headers, Host: netloc.slice(netloc.lastIndexOf("@") + 1), "User-Agent": "Xueness-TS",
  };
  if (!hasHeader(headers, "accept-encoding")) headers["Accept-Encoding"] = spec.streaming ? "identity" : "gzip";
  if (proxy && !hasHeader(headers, "connection")) headers["Connection"] = "close";
  if (spec.body) headers["Content-Length"] = String(spec.body.length);
  try {
    const tunnel = proxy ? await openTunnel(exchange, spec, proxy, `${host.includes(":") ? `[${host}]` : host}:${port}`) : null;
    if (exchange.reason || spec.signal?.aborted) {
      tunnel?.destroy();
      throw exchange.reason ?? new ProviderCancelled();
    }
    const pooled = !tunnel;
    exchange.setPooled(pooled);
    return await new Promise<HttpResponse>((resolve, reject) => {
      const tlsOptions = secure ? { secureContext: trustedSecureContext(), ...(isIpLiteral(host) ? {} : { servername: host }) } : {};
      const viaTunnel = tunnel ? { createConnection: () => tls.connect({ socket: tunnel, ...tlsOptions }), agent: false as const } : null;
      const lookup = lookupFor(host, secure);
      const options: https.RequestOptions = {
        host, port, path, method: spec.method, headers, ...tlsOptions, ...lookup ? { lookup } : {},
        ...(viaTunnel ?? { agent: originAgent(secure, host, port) }),
      };
      const req = (secure ? https : http).request(options);
      exchange.req = req;
      exchange.sending(true);
      let sent = false;
      let early: http.IncomingMessage | null = null;
      const respond = (res: http.IncomingMessage): void => {
        exchange.phase = "body";
        resolve(new HttpResponse(exchange, res));
      };
      req.on("socket", (socket) => {
        exchange.socket = socket;
        exchange.track(socket);
        const onErr = (error: NodeJS.ErrnoException): void => { exchange.socketError ??= error.code ?? "EIO"; };
        const onConnect = (): void => exchange.touch();
        const onSecure = (): void => exchange.touch();
        socket.on("error", onErr);
        socket.once("connect", onConnect);
        if (secure) socket.once("secureConnect", onSecure);
        exchange.addCleanup(() => {
          socket.off("error", onErr);
          socket.off("connect", onConnect);
          if (secure) socket.off("secureConnect", onSecure);
        });
      });
      req.on("finish", () => {
        if (req.socket?.errored) return;
        sent = true;
        exchange.sending(false);
        if (exchange.phase === "connect") exchange.phase = "response";
        if (early) respond(early);
      });
      req.on("error", (error: NodeJS.ErrnoException) => reject(exchange.requestFailure(error)));
      req.on("close", () => reject(exchange.reason ?? new ProviderTransportError("connection_failed", "URLError")));
      req.on("response", (res) => (sent ? respond(res) : (early = res)));
      let offset = 0;
      const send = (): void => {
        if (req.destroyed) return;
        if (!spec.body || offset >= spec.body.length) { req.end(); return; }
        const next = spec.body.subarray(offset, offset + (64 << 10));
        offset += next.length;
        req.write(next, (error) => { if (!error) send(); });
      };
      send();
    });
  } catch (error) {
    exchange.close();
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ERR_INVALID_ARG_VALUE") throw new ProviderProtocolError("InvalidURL", "invalid URL");
    throw error;
  }
}
