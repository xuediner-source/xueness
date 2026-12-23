/**
 * Terminal broker: one bounded, polled terminal per open.
 *
 * A real pseudo-terminal (`@xueness/engine-tools`' `spawnPty`, backed by
 * `@lydell/node-pty`'s prebuilt ConPTY/`pty.node`) when the platform has one,
 * so an interactive program sees a TTY: line editing, colour, `isatty`, and
 * `resize` that actually reaches the program. A platform without a prebuilt
 * binary falls back to plain pipes, which still runs commands but gives the
 * child no terminal.
 *
 * The HTTP surface only polls: output is kept in a bounded buffer addressed by
 * an absolute cursor, so a reconnecting client resumes where it stopped.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isPyIntValue } from "@xueness/contracts";
import { hostWindowsJob, spawnPty, type PtyProcess } from "@xueness/engine-tools";

const CAP = 1_000_000;
const READ = 65_536;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const IDLE_MS = 1_800_000;
const CLOSED_GRACE_MS = 60_000;
const REAP_INTERVAL_MS = 60_000;

function refuse(message: string): never {
  const error = new Error(message);
  error.name = "ValueError";
  throw error;
}

/** The bounded output buffer both backends feed (O(1) amortized chunk queue). */
class OutputBuffer {
  private chunks: Buffer[] = [];
  private head = 0;
  private totalBytes = 0;
  private offset = 0;

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    if (chunk.length >= CAP) {
      const trimmed = chunk.subarray(chunk.length - CAP);
      this.offset += this.totalBytes + (chunk.length - CAP);
      this.chunks = [trimmed];
      this.head = 0;
      this.totalBytes = trimmed.length;
      return;
    }
    this.chunks.push(chunk);
    this.totalBytes += chunk.length;
    while (this.totalBytes > CAP && this.head < this.chunks.length) {
      const excess = this.totalBytes - CAP;
      const first = this.chunks[this.head]!;
      if (first.length <= excess) {
        this.head += 1;
        this.totalBytes -= first.length;
        this.offset += first.length;
      } else {
        this.chunks[this.head] = first.subarray(excess);
        this.totalBytes -= excess;
        this.offset += excess;
      }
    }
    if (this.head > 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  /** Up to `READ` bytes from `cursor`, plus where the next read resumes. */
  read(cursor: number): { data: Buffer; cursor: number; truncated: boolean } {
    const start = Math.min(Math.max(cursor - this.offset, 0), this.totalBytes);
    const want = Math.min(READ, this.totalBytes - start);
    if (want <= 0) {
      return { data: Buffer.alloc(0), cursor: this.offset + start, truncated: cursor < this.offset };
    }
    const parts: Buffer[] = [];
    let skip = start;
    let remain = want;
    for (let i = this.head; i < this.chunks.length && remain > 0; i += 1) {
      const buf = this.chunks[i]!;
      if (skip >= buf.length) { skip -= buf.length; continue; }
      const end = Math.min(buf.length, skip + remain);
      const slice = buf.subarray(skip, end);
      parts.push(slice);
      remain -= slice.length;
      skip = 0;
    }
    const data = parts.length === 1 ? parts[0]! : Buffer.concat(parts, want);
    return { data, cursor: this.offset + start + data.length, truncated: cursor < this.offset };
  }
}

export class Terminal {
  readonly id = randomBytes(16).toString("hex");
  readonly sessionId: string;
  readonly shell: string;
  /** `pty` when the platform's prebuilt binary loaded; `pipe` is the fallback. */
  readonly kind: "pty" | "pipe";
  closed = false;
  touched = performance.now();
  private readonly output = new OutputBuffer();
  private readonly pty: PtyProcess | null;
  private readonly child: ChildProcess | null;
  private cols = DEFAULT_COLS;
  private rows = DEFAULT_ROWS;

  constructor(root: string, sessionId: string, shell: string) {
    this.sessionId = sessionId;
    this.shell = shell;
    let pty: PtyProcess | null = null;
    if (shell) {
      try { pty = spawnPty({ file: shell, cwd: root, cols: this.cols, rows: this.rows }); }
      catch { pty = null; }
    }
    if (pty) {
      this.kind = "pty";
      this.pty = pty;
      this.child = null;
      pty.onData((data) => this.output.push(data));
      pty.onExit(() => { this.closed = true; });
      return;
    }
    this.kind = "pipe";
    this.pty = null;
    let child: ChildProcess;
    try {
      child = spawn(shell, [], {
        cwd: root,
        windowsHide: true,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      refuse("unable to start terminal shell");
    }
    this.child = child;
    if (process.platform === "win32" && typeof child.pid === "number" && child.pid > 0) {
      try { hostWindowsJob()?.assign(child.pid); } catch { /* best-effort job containment */ }
    }
    child.stdin?.on("error", () => { this.closed = true; });
    child.stdout?.on("data", (chunk: Buffer) => this.output.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.output.push(chunk));
    child.on("exit", () => { this.closed = true; });
    child.on("error", () => { this.closed = true; });
  }

  /** Bytes the terminal produced since `cursor`, base64 for the wire. */
  read(cursor: number): Record<string, unknown> {
    this.touched = performance.now();
    const chunk = this.output.read(cursor);
    return { id: this.id, session_id: this.sessionId, kind: this.kind, data: chunk.data.toString("base64"),
      cursor: chunk.cursor, truncated: chunk.truncated, closed: this.closed };
  }

  write(text: unknown): void {
    if (typeof text !== "string" || Buffer.byteLength(text) > READ) refuse("terminal input too large");
    if (this.closed) refuse("terminal is closed");
    this.touched = performance.now();
    // A PTY takes keystrokes, not lines: the client sends what the user typed,
    // and the shell's own line discipline decides when it is complete.
    try {
      if (this.pty) this.pty.write(text);
      else if (this.child?.stdin && !this.child.stdin.destroyed) this.child.stdin.write(text);
      else { this.closed = true; refuse("terminal is closed"); }
    } catch (error) {
      this.closed = true;
      if (error instanceof Error && error.name === "ValueError") throw error;
      refuse("terminal is closed");
    }
  }

  resize(cols: unknown, rows: unknown): void {
    if (!isPyIntValue(cols) || typeof cols !== "number" || !isPyIntValue(rows) || typeof rows !== "number" || cols < 10 || cols > 500 || rows < 2 || rows > 200) refuse("invalid terminal dimensions");
    this.touched = performance.now();
    this.cols = cols;
    this.rows = rows;
    // A pipe has no window to resize; the dimensions are still recorded so the
    // surface answers the same way for both backends.
    if (this.pty && !this.closed) {
      try { this.pty.resize(cols, rows); } catch { this.closed = true; }
    }
  }

  close(): void {
    if (this.pty) {
      // Also when a failed write or resize marked it closed: its shell may still be running. Killing twice does nothing.
      this.closed = true;
      try { this.pty.kill(); } catch { /* already gone */ }
      return;
    }
    if (this.closed && this.child?.exitCode !== null) return;
    this.closed = true;
    const pid = this.child?.pid;
    if (process.platform === "win32" && pid) {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined);
      try { this.child?.kill(); } catch { /* already gone */ }
    } else if (pid) {
      try { process.kill(-pid, "SIGKILL"); } catch { try { this.child?.kill("SIGKILL"); } catch { /* already gone */ } }
    } else {
      try { this.child?.kill(); } catch { /* already gone */ }
    }
  }
}

export class Broker {
  private readonly items = new Map<string, Terminal>();
  private reaper: ReturnType<typeof setInterval> | null = null;

  private ensureReaper(): void {
    if (this.reaper || !this.items.size) return;
    this.reaper = setInterval(() => this.reap(false), REAP_INTERVAL_MS);
    this.reaper.unref();
  }

  private stopReaperIfEmpty(): void {
    if (!this.items.size && this.reaper) {
      clearInterval(this.reaper);
      this.reaper = null;
    }
  }

  reap(immediateClosed = false, now = performance.now()): void {
    for (const [id, term] of this.items) {
      const idle = now - term.touched > IDLE_MS;
      const staleClosed = term.closed && (immediateClosed || now - term.touched > CLOSED_GRACE_MS);
      if (idle || staleClosed) {
        term.close();
        this.items.delete(id);
      }
    }
    this.stopReaperIfEmpty();
  }

  openCount(): number {
    return [...this.items.values()].filter((item) => !item.closed).length;
  }

  open(root: string, sessionId: string, shell?: unknown): Terminal {
    this.reap(true);
    if (this.items.size >= 4) refuse("at most four terminals may be open");
    const term = new Terminal(root, sessionId, typeof shell === "string" ? shell : "");
    this.items.set(term.id, term);
    this.ensureReaper();
    return term;
  }

  closeTerminal(id: string): boolean {
    const term = this.items.get(id);
    if (!term) return false;
    term.close();
    this.items.delete(id);
    this.stopReaperIfEmpty();
    return true;
  }

  get(id: string): Terminal | undefined { return this.items.get(id); }
  list(): Terminal[] { this.reap(false); return [...this.items.values()]; }
  close(): void {
    for (const term of this.items.values()) term.close();
    this.items.clear();
    this.stopReaperIfEmpty();
  }
}
