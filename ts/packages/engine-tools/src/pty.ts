/**
 * Pseudo-terminals for the terminal plugin.
 *
 * `@lydell/node-pty` ships prebuilt binaries — `conpty.node` with ConPTY's
 * `OpenConsole.exe` on Windows, `pty.node` on POSIX — so nothing is compiled
 * at install time. It is loaded lazily: a platform without a prebuild keeps
 * the plain-pipe fallback instead of failing the import, and a broken install
 * is a missing backend rather than a crash.
 *
 * Live terminals are killed when this host exits, the same guarantee
 * `process.ts` gives its children. On Windows the host job object covers a
 * host that dies without reaching its exit hook; POSIX has no equivalent, so
 * the hook is what stops a shell outliving the server.
 */
import { createRequire } from "node:module";
import { endConsoleHost, endThisProcess, ownConsoleHosts } from "./windows-console.ts";
import { hostWindowsJob } from "./windows-job.ts";

/** The subset of node-pty's `IPty` this runtime uses. */
interface NodePty {
  pid: number;
  onData(listener: (data: string | Buffer) => void): void;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  /** Windows only, and not part of node-pty's typed surface; see `releaseConsole`. */
  _agent?: { _innerPid?: number };
}

export interface NodePtyModule {
  spawn(file: string, args: string[], options: {
    name?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
    env?: Record<string, string>;
    encoding?: string | null;
  }): NodePty;
}

export interface PtySpawnOptions {
  file: string;
  cwd: string;
  cols: number;
  rows: number;
  env?: NodeJS.ProcessEnv;
}

/** A running pseudo-terminal, independent of the backend that provides it. */
export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: Buffer) => void): void;
  onExit(listener: (exitCode: number) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

let cached: NodePtyModule | null | undefined;
const live = new Set<PtyProcess>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  if (process.platform !== "win32") {
    process.once("exit", () => {
      for (const terminal of live) {
        try {
          terminal.kill();
        } catch {
          // already gone
        }
      }
    });
    return;
  }
  // Node's own way out can hang once a terminal was closed: node-pty's thread waits to report the end of the shell to
  // an event loop that no longer turns, and the exit waits for that thread. So the other listeners get their turn and
  // this process then ends at once. Windows ends the consoles, and what runs in them, together with their host.
  const leave = (code: number): void => {
    const listeners = process.rawListeners("exit");
    for (const listener of listeners.slice(listeners.indexOf(leave) + 1)) {
      try { Reflect.apply(listener, process, [code]); } catch { /* the rest still get their turn */ }
    }
    endThisProcess(Number(process.exitCode ?? code));
  };
  process.on("exit", leave);
}

/**
 * The node-pty backend, or null when this platform has no prebuilt binary or
 * the module cannot be loaded. Never throws: the caller falls back to a pipe.
 */
export function nodePty(): NodePtyModule | null {
  if (cached !== undefined) return cached;
  try {
    const load = createRequire(import.meta.url);
    const loaded = load("@lydell/node-pty") as Partial<NodePtyModule> | null;
    cached = loaded && typeof loaded.spawn === "function" ? loaded as NodePtyModule : null;
  } catch {
    cached = null;
  }
  return cached;
}

function environment(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (typeof value === "string") env[key] = value;
  return env;
}

/**
 * A shell that ends by itself (`exit`) leaves its pseudo-console open on Windows: node-pty closes only the output
 * socket, so a worker thread, a conhost.exe and their memory stay until this host ends. `kill` ends the thread. It
 * would also signal the shell's process id a few seconds later; that id is free for reuse by then, so it is cleared
 * first, and a node-pty that keeps the id elsewhere is left alone rather than allowed to hit another process.
 */
function releaseConsole(child: NodePty, consoleHost: number | undefined): void {
  if (typeof child._agent?._innerPid === "number") {
    child._agent._innerPid = 0;
    try { child.kill(); } catch { /* already gone */ }
  }
  endConsoleHost(consoleHost);
}

/** Spawn `file` on a pseudo-terminal; null when the platform has no backend or spawn fails. */
export function spawnPty(options: PtySpawnOptions): PtyProcess | null {
  const backend = nodePty();
  if (!backend) return null;
  let child: NodePty;
  // The console host starts inside `spawn`, so the one that is new afterwards belongs to this terminal.
  const before = ownConsoleHosts();
  try {
    child = backend.spawn(options.file, [], {
      // A real TERM: programs ask for 256-colour capabilities and size their
      // output to the terminal window, which is what `resize` then changes.
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: environment(options.env ?? process.env),
      // Raw bytes: the HTTP surface hands the client base64 chunks, not text.
      encoding: null,
    });
  } catch {
    return null;
  }
  const consoleHost = [...ownConsoleHosts()].find((pid) => !before.has(pid));
  if (process.platform === "win32") {
    // The shell starts only once the console is connected; until its first output there is no process id to assign.
    let assigned = false;
    child.onData(() => {
      if (assigned) return;
      assigned = true;
      if (Number.isInteger(child.pid) && child.pid > 0) hostWindowsJob()?.assign(child.pid);
    });
  }
  let exited = false;
  let killed = false;
  let exitCode = 0;
  const exitListeners: Array<(code: number) => void> = [];
  const terminal: PtyProcess = {
    get pid() { return child.pid; },
    onData: (listener) => child.onData((data) => listener(typeof data === "string" ? Buffer.from(data, "utf8") : data)),
    onExit: (listener) => {
      if (exited) {
        queueMicrotask(() => listener(exitCode));
        return;
      }
      exitListeners.push(listener);
    },
    write: (data) => {
      if (exited) return;
      child.write(data);
    },
    resize: (cols, rows) => {
      if (exited) return;
      child.resize(cols, rows);
    },
    kill: () => {
      live.delete(terminal);
      if (exited || killed) return;
      killed = true;
      try {
        child.kill();
      } catch {
        // already gone
      }
    },
  };
  child.onExit((event) => {
    exited = true;
    exitCode = event.exitCode;
    live.delete(terminal);
    if (process.platform === "win32" && !killed) {
      releaseConsole(child, consoleHost);
    }
    for (const listener of exitListeners.splice(0)) listener(event.exitCode);
  });
  installExitHook();
  live.add(terminal);
  return terminal;
}

/** Terminals still running under this host; for tests and diagnostics. */
export function livePtys(): number {
  return live.size;
}
