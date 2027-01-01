/**
 * Windows adapter for OS Computer Use.
 *
 * The helper is a script bundled with this plugin and run by Windows PowerShell, which ships with every
 * supported Windows; end users need no compiler or extra runtime. It lists top-level windows, captures the
 * primary screen or one window, reads a window's UI Automation tree (names, roles, advertised actions, focus
 * and non-password values), and sends one bounded input action. Windows needs no permission grant for these,
 * but it does not let a normal process drive a window that runs as administrator or the secure desktop.
 */
import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import type { HelperProcess, HelperRequest } from "./helper.ts";
import { runServedHelper, stopServedHelper } from "./served-helper.ts";
import { unwiredAdapter, type AdapterScope, type OsAccessStatus, type OsAdapterPort, type OsApp, type OsDisplay, type OsInputOutcome, type OsOpenedApp, type OsPoint, type OsRunningApp, type OsSnapshot, type OsWindow, type OsWords, type ScreenCapture } from "./platform.ts";

const SCRIPT = fileURLToPath(new URL("../native/windows-worker.ps1", import.meta.url));

function baseEnv(): { root?: string; env: Record<string, string> } {
  const root = process.env.SystemRoot ?? process.env.windir;
  const env: Record<string, string> = {};
  for (const name of ["SystemRoot", "windir", "SystemDrive", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "ProgramData", "ComSpec", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const sysPaths = root ? [join(root, "System32"), root, join(root, "System32", "WindowsPowerShell", "v1.0")] : [];
  env.PATH = sysPaths.join(";");
  return { root, env };
}

function helperProcess(): HelperProcess | null {
  const { root, env } = baseEnv();
  if (!root) return null;
  const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try { accessSync(shell, constants.X_OK); accessSync(SCRIPT, constants.R_OK); } catch { return null; }
  return {
    command: shell, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], env, label: "Windows",
    // Long-lived: the interop layer is compiled once when the helper starts (a second or two, longer on a busy
    // machine), then each action is one line in and one line out.
    serveArgs: ["-Serve"], startTimeoutMs: 45_000,
    timeoutMs: 20_000,
  };
}

export function createWindowsAdapter(ctx: Context, enabled: () => boolean, scope: AdapterScope = {}): OsAdapterPort {
  const unavailable = unwiredAdapter(process.platform);
  if (process.platform !== "win32") return unavailable;
  if (Number(release().split(".")[0]) < 10) return { ...unavailable, unavailableReason: "Windows 10 or later is required" };
  const helper = helperProcess();
  if (!helper) return { ...unavailable, unavailableReason: "Windows PowerShell is missing" };
  const run = <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => runServedHelper<T>(ctx, helper, request, enabled, signal);
  /** The file name of its program, for a caller that knows programs by it; the helper calls a program by that name anyway. */
  const withProgram = (win: OsWindow): OsWindow => (scope.boxes && win && win.exe === undefined ? { ...win, exe: String(win.app ?? "").replace(/\.exe$/iu, "").toLowerCase() } : win);
  return {
    platform: "win32",
    available: true,
    // UI Automation runtime ids find snapshot elements again; patterns back set_value, select, select_text, perform_action.
    elementActions: true,
    deepInspect: true,
    listWindows: async (signal, options) => (await run<OsWindow[]>({ command: "windows", ...(options?.app ? { app: options.app } : {}), ...(options?.includeMinimized ? { includeMinimized: true } : {}), ...(scope.boxes ? { exe: true } : {}) }, signal)).map(withProgram),
    captureScreen: (options, signal) => run<ScreenCapture>({ command: "screenshot", ...options, ...(scope.boxes ? { quick: true } : {}) }, signal),
    inspectWindow: async (windowId, signal, options) => { const view = await run<OsSnapshot>({ command: "snapshot", windowId, ...(options?.filter ? { filter: options.filter } : {}), ...(options?.query ? { query: options.query } : {}), ...(options?.rid ? { rid: options.rid } : {}), ...(scope.boxes ? { boxes: true, maxNodes: scope.boxes } : {}) }, signal); return { ...view, window: withProgram(view.window) }; },
    readWords: (windowId, signal) => run<OsWords>({ command: "words", windowId }, signal),
    // Geodesic looks at the window again by itself and waits until that stands still, so waiting here as well is time lost.
    performInput: (action, signal, options) => run<OsInputOutcome>({ command: "input", action, ...(options?.quick || scope.browserInput ? { quick: true } : {}), ...(scope.browserInput ? { browsers: true } : {}) }, signal),
    listApps: (signal) => run<OsApp[]>({ command: "apps" }, signal),
    listRunningApps: (signal) => run<OsRunningApp[]>({ command: "running_apps" }, signal),
    openApp: (name, signal) => run<OsOpenedApp>({ command: "open_app", name, ...(scope.browserInput ? { reuse: true } : {}) }, signal),
    listDisplays: (signal) => run<OsDisplay[]>({ command: "displays" }, signal),
    cursorPosition: (signal) => run<OsPoint>({ command: "cursor" }, signal),
    readClipboard: (signal) => run<{ text: string }>({ command: "clipboard_read" }, signal),
    writeClipboard: (text, signal) => run<{ ok: boolean; characters: number }>({ command: "clipboard_write", text }, signal),
    checkAccess: (signal) => run<OsAccessStatus>({ command: "access" }, signal),
    stop: () => stopServedHelper(ctx),
  };
}
