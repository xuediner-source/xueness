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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import type { HelperProcess, HelperRequest } from "./helper.ts";
import { runServedHelper, stopServedHelper } from "./served-helper.ts";
import { unwiredAdapter, type AdapterScope, type OsAccessStatus, type OsAdapterPort, type OsApp, type OsDisplay, type OsInputOutcome, type OsOpenedApp, type OsPoint, type OsRunningApp, type OsSnapshot, type OsWindow, type ScreenCapture } from "./platform.ts";

const SCRIPT = fileURLToPath(new URL("../native/windows-worker.ps1", import.meta.url));
const AX_SCRIPT = fileURLToPath(new URL("../native/windows-ax-worker.mjs", import.meta.url));
const AX_NODE = fileURLToPath(new URL("../native/ax_native.node", import.meta.url));

function baseEnv(extraPath?: string): { root?: string; env: Record<string, string> } {
  const root = process.env.SystemRoot ?? process.env.windir;
  const env: Record<string, string> = {};
  for (const name of ["SystemRoot", "windir", "SystemDrive", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "ProgramData", "ComSpec", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const sysPaths = root ? [join(root, "System32"), root, join(root, "System32", "WindowsPowerShell", "v1.0")] : [];
  env.PATH = [...(extraPath ? [extraPath] : []), ...sysPaths].join(";");
  return { root, env };
}

function psHelperProcess(): HelperProcess | null {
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

function axHelperProcess(): HelperProcess | null {
  if (process.env.XUENESS_OS_CUA_BACKEND === "powershell" || process.arch !== "x64") return null;
  try { accessSync(process.execPath, constants.X_OK); accessSync(AX_SCRIPT, constants.R_OK); accessSync(AX_NODE, constants.R_OK); } catch { return null; }
  const { env } = baseEnv(dirname(process.execPath));
  return {
    command: process.execPath, args: [AX_SCRIPT], env, label: "Windows Native",
    serveArgs: ["--serve"], startTimeoutMs: 10_000, timeoutMs: 20_000,
  };
}

export function createWindowsAdapter(ctx: Context, enabled: () => boolean, scope: AdapterScope = {}): OsAdapterPort {
  const unavailable = unwiredAdapter(process.platform);
  if (process.platform !== "win32") return unavailable;
  if (Number(release().split(".")[0]) < 10) return { ...unavailable, unavailableReason: "Windows 10 or later is required" };
  const ps = psHelperProcess();
  const ax = axHelperProcess();
  if (!ps && !ax) return { ...unavailable, unavailableReason: "Windows PowerShell or the packaged Windows helper is missing" };
  const forceNative = process.env.XUENESS_OS_CUA_BACKEND === "native";
  const AX_BASE_COOLDOWN_MS = 15_000;
  const AX_MAX_COOLDOWN_MS = 5 * 60_000;
  let axRetryAt = 0;
  let axFailures = 0;
  let axStarted = false;
  let activeBackend: "ax" | "ps" | null = null;
  const run = async <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => {
    if (ax && Date.now() >= axRetryAt) {
      if (activeBackend === "ps") {
        stopServedHelper(ctx);
        activeBackend = null;
      }
      try {
        const res = await runServedHelper<T>(ctx, ax, request, enabled, signal);
        axStarted = true;
        axFailures = 0;
        axRetryAt = 0;
        activeBackend = "ax";
        return res;
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (!forceNative && ps && code === "os_cua_unavailable" && (!axStarted || request.command !== "input")) {
          stopServedHelper(ctx);
          axFailures += 1;
          axRetryAt = Date.now() + Math.min(AX_MAX_COOLDOWN_MS, AX_BASE_COOLDOWN_MS * (2 ** Math.min(axFailures - 1, 5)));
          activeBackend = "ps";
          return runServedHelper<T>(ctx, ps, request, enabled, signal);
        }
        throw err;
      }
    }
    if (!ps) throw Object.assign(new Error("Windows PowerShell helper is unavailable."), { code: "os_cua_unavailable" });
    activeBackend = "ps";
    return runServedHelper<T>(ctx, ps, request, enabled, signal);
  };
  return {
    platform: "win32",
    available: true,
    // UI Automation runtime ids find snapshot elements again; patterns back set_value, select, select_text, perform_action.
    elementActions: true,
    listWindows: (signal, options) => run<OsWindow[]>({ command: "windows", ...(options?.app ? { app: options.app } : {}), ...(options?.includeMinimized ? { includeMinimized: true } : {}), ...(scope.boxes ? { exe: true } : {}) }, signal),
    captureScreen: (options, signal) => run<ScreenCapture>({ command: "screenshot", ...options, ...(scope.boxes ? { quick: true } : {}) }, signal),
    inspectWindow: (windowId, signal, options) => run<OsSnapshot>({ command: "snapshot", windowId, ...(options?.filter ? { filter: options.filter } : {}), ...(scope.boxes ? { boxes: true, maxNodes: scope.boxes } : {}) }, signal),
    performInput: (action, signal) => run<OsInputOutcome>({ command: "input", action, ...(scope.browserInput ? { browsers: true } : {}) }, signal),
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
