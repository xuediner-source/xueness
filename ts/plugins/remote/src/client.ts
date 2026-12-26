/**
 * `session_client.py`: an owned, bounded NDJSON JSON-RPC transport to
 * `xueness app-server` over ssh. It never retries a command. A cancel, a broken
 * pipe or a host that has gone silent closes the connection; a request that
 * merely takes too long while others are answered ends alone. Either way its
 * outcome is reported as unknown.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isDict, pyDecodeUtf8, pyJsonDumps, pyJsonLoads, pyLen, PyValueError } from "@xueness/contracts";
import { killTree, trackChild } from "@xueness/engine-tools";
import { appServerCommand, transportFailure, type ConnectFailure } from "./connect-failure.ts";
import { posixOrThrow, sshArgv, sshEnv, type RemoteConnection } from "./store.ts";

export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_PENDING = 128;
const MAX_STDERR_COUNT = 16384;
/** ssh itself notices a host that has gone away, also while nothing else is said. */
const KEEP_ALIVE = ["-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3"];
/** What a login script may print before the first answer: a greeting from `.bashrc`, for example. */
const MAX_GREETING_LINES = 200, MAX_GREETING_BYTES = 65_536;
/** Time for the last words of a program that has ended. */
const LAST_WORDS_MS = 400;
/** A run answers when it is over, and it may wait for the user in between. */
export const NO_DEADLINE_SECONDS = 86_400;

export class TransportError extends Error {
  override name = "TransportError";
}

export class RemoteError extends TransportError {
  override name = "RemoteError";
  readonly error: unknown;
  constructor(error: unknown) { super("remote request refused"); this.error = error; }
}

type Spawner = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface SessionClientOptions {
  row: RemoteConnection;
  root: string;
  onClose?: (reason: string) => void;
  onNotification?: (frame: Record<string, unknown>) => void;
  /** Tests substitute the child; production spawns the local ssh client. */
  factory?: Spawner;
}

interface Slot { settle(error: Error | null, value?: unknown): void; cancel?: { isSet(): boolean } | null }

/** Python truthiness for the `request_id or uuid4().hex` fallback. */
function falsy(value: unknown): boolean {
  return value == null || value === false || value === 0 || value === "" || Array.isArray(value) && value.length === 0 || isDict(value) && Object.keys(value).length === 0;
}

export class SessionClient {
  stderrBytes = 0;
  reason: string | null = null;
  private closed = false;
  private readonly pending = new Map<string, Slot>();
  private readonly proc: ChildProcess;
  private readonly untrack: () => void;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private cancelTimer: ReturnType<typeof setInterval> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private greeting: { lines: number; bytes: number } | null = { lines: 0, bytes: 0 };
  private lastFrame = 0;
  private stderr = "";
  private spawnError = false;
  private ending: ReturnType<typeof setTimeout> | null = null;

  private readonly options: SessionClientOptions;
  constructor(options: SessionClientOptions) {
    this.options = options;
    posixOrThrow(options.row);
    // Only the saved directory is variable; no renderer command or executable.
    const argv = sshArgv(options.row, appServerCommand(options.row), KEEP_ALIVE);
    const factory: Spawner = options.factory ?? ((file, args, spawnOptions) => spawn(file, [...args], spawnOptions));
    this.proc = factory(argv[0]!, argv.slice(1), { cwd: options.root, env: sshEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false, detached: process.platform !== "win32" });
    this.untrack = trackChild(this.proc);
    const ended = (): void => this.close("remote transport ended");
    // The reason often arrives just after the end, so the streams get a moment to finish.
    const ends = (): void => { if (!this.closed) this.ending ??= setTimeout(ended, LAST_WORDS_MS); };
    this.proc.once("exit", () => { this.untrack(); ends(); });
    this.proc.once("close", ended);
    this.proc.on("error", (error: NodeJS.ErrnoException) => { this.spawnError ||= error.code === "ENOENT"; ended(); });
    this.proc.stdin?.on("error", () => { if (this.proc.exitCode === null && !this.ending) this.close("write failed"); });
    this.proc.stdout?.on("data", (chunk: Buffer) => this.read(chunk));
    this.proc.stdout?.on("end", ends);
    this.proc.stdout?.on("error", ended);
    // Host output can hold credentials, paths and terminal controls: it is only searched for a known reason until the first answer, and never kept.
    this.proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrBytes = Math.min(MAX_STDERR_COUNT, this.stderrBytes + chunk.length);
      if (this.greeting) this.stderr = (this.stderr + chunk.toString("utf8")).slice(-MAX_STDERR_COUNT);
    });
    this.proc.stderr?.on("error", () => {});
  }

  get alive(): boolean {
    return !this.closed && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  /** Why the host never answered. Only meaningful after a connection that ended before the first answer. */
  get failure(): ConnectFailure {
    return transportFailure({ exitCode: this.proc.exitCode, stderr: this.stderr, spawnError: this.spawnError });
  }

  request(method: string, params?: Record<string, unknown> | null, opts: { timeout?: number; requestId?: unknown; cancel?: { isSet(): boolean } | null } = {}): Promise<unknown> {
    const rid = falsy(opts.requestId) ? randomUUID().replace(/-/g, "") : opts.requestId;
    if (typeof rid !== "string" || pyLen(rid) < 1 || pyLen(rid) > 128) throw new PyValueError("invalid request id");
    const frame = Buffer.from(pyJsonDumps({ jsonrpc: "2.0", id: rid, method, params: falsy(params) ? {} : params }, { ensureAscii: false, allowNan: false }) + "\n", "utf8");
    if (frame.length > MAX_FRAME_BYTES) throw new PyValueError("request frame too large");
    if (!this.alive) throw new TransportError("connection unavailable");
    if (this.pending.has(rid)) throw new TransportError("request id already in flight");
    if (this.pending.size >= MAX_PENDING) throw new TransportError("too many pending requests");
    if (opts.cancel?.isSet()) throw new TransportError("request cancelled; outcome may be unknown");
    const rawTimeout = Number(opts.timeout ?? 30);
    const timeout = Math.min(Math.max(Number.isFinite(rawTimeout) ? rawTimeout : 30, 0.01), NO_DEADLINE_SECONDS) * 1000;
    return new Promise<unknown>((resolveRequest, rejectRequest) => {
      let finished = false;
      const finish = (error: Error | null, value?: unknown): void => {
        if (finished) return;
        finished = true; clearTimeout(timer); this.pending.delete(rid); this.syncCancelTimer();
        if (error) rejectRequest(error); else resolveRequest(value);
      };
      this.pending.set(rid, { settle: finish, cancel: opts.cancel ?? null });
      const sent = performance.now();
      const timer = setTimeout(() => {
        finish(new TransportError("request timed out; outcome may be unknown"));
        // Not one word from the host since then: the line is dead. Otherwise only this request was slow.
        if (this.lastFrame < sent) this.close("request timed out");
      }, timeout);
      this.syncCancelTimer();
      // Writes are serialized; a broken pipe closes the connection.
      this.writes = this.writes.then(() => new Promise<void>((done) => {
        if (this.closed || !this.pending.has(rid)) return done();
        const stdin = this.proc.stdin;
        if (!stdin || stdin.destroyed) { this.close("write failed"); return done(); }
        stdin.write(frame, (error) => { if (error) this.close("write failed"); done(); });
      }));
    });
  }

  private syncCancelTimer(): void {
    let any = false;
    for (const slot of this.pending.values()) if (slot.cancel) { any = true; break; }
    if (any && !this.cancelTimer && !this.closed) {
      this.cancelTimer = setInterval(() => {
        for (const slot of [...this.pending.values()]) {
          if (slot.cancel?.isSet()) {
            slot.settle(new TransportError("request cancelled; outcome may be unknown"));
            this.close("request cancelled");
            return;
          }
        }
      }, 50);
      this.cancelTimer.unref?.();
    } else if (!any && this.cancelTimer) {
      clearInterval(this.cancelTimer);
      this.cancelTimer = null;
    }
  }

  private read(chunk: Buffer): void {
    if (this.closed) return;
    try {
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(0x0a, start);
        if (end < 0) {
          const tail = start === 0 ? Buffer.from(chunk) : Buffer.from(chunk.subarray(start));
          if (this.bufferedBytes + tail.length >= MAX_FRAME_BYTES) throw new TransportError("remote frame too large");
          if (tail.length > 0) { this.chunks.push(tail); this.bufferedBytes += tail.length; }
          return;
        }
        const seg = chunk.subarray(start, end);
        const lineLen = this.bufferedBytes + seg.length;
        if (lineLen + 1 > MAX_FRAME_BYTES) throw new TransportError("remote frame too large");
        let line: Buffer;
        if (this.chunks.length) {
          if (seg.length > 0) this.chunks.push(seg);
          line = Buffer.concat(this.chunks, lineLen);
          this.chunks = [];
          this.bufferedBytes = 0;
        } else {
          line = seg;
        }
        start = end + 1;
        const frame = this.parse(line);
        if (frame === undefined) continue;
        this.frame(frame);
        if (this.closed) return;
      }
    } catch {
      this.close("remote transport ended");
    }
  }

  /** One line as JSON. Until the first frame, lines that are none belong to a greeting and are passed over. */
  private parse(line: Buffer): unknown {
    if (!this.greeting) return pyJsonLoads(pyDecodeUtf8(line), { rejectNonFinite: true });
    const text = line.toString("utf8"), at = text.indexOf('{"jsonrpc"');
    if (at >= 0) { try { return pyJsonLoads(text.slice(at), { rejectNonFinite: true }); } catch { /* part of the greeting */ } }
    this.greeting.lines += 1; this.greeting.bytes += line.length;
    if (this.greeting.lines > MAX_GREETING_LINES || this.greeting.bytes > MAX_GREETING_BYTES) throw new TransportError("invalid remote frame");
    return undefined;
  }

  private frame(value: unknown): void {
    if (!isDict(value) || value.jsonrpc !== "2.0") throw new TransportError("invalid remote frame");
    this.greeting = null; this.stderr = "";
    this.lastFrame = performance.now();
    if (Object.hasOwn(value, "id")) {
      const rid = value.id;
      if (typeof rid !== "string" || Object.hasOwn(value, "result") === Object.hasOwn(value, "error")) throw new TransportError("invalid remote response");
      const slot = this.pending.get(rid);
      if (slot) Object.hasOwn(value, "error") ? slot.settle(new RemoteError(value.error)) : slot.settle(null, value.result);
    } else if (typeof value.method === "string") {
      this.options.onNotification?.(value);
    } else throw new TransportError("invalid remote notification");
  }

  close(reason = "disconnected"): void {
    if (this.closed) return;
    this.closed = true; this.reason = reason;
    if (this.ending) { clearTimeout(this.ending); this.ending = null; }
    if (this.cancelTimer) { clearInterval(this.cancelTimer); this.cancelTimer = null; }
    this.chunks = []; this.bufferedBytes = 0;
    for (const slot of [...this.pending.values()]) slot.settle(new TransportError(reason + "; outcome may be unknown"));
    this.pending.clear();
    killTree(this.proc, "SIGTERM");
    const grace = setTimeout(() => { if (this.proc.exitCode === null && this.proc.signalCode === null) killTree(this.proc, "SIGKILL"); }, 200);
    grace.unref?.();
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr]) { try { stream?.destroy(); } catch { /* already closed */ } }
    this.options.onClose?.(reason);
  }
}
