/**
 * Windows adapter for OS Computer Use.
 *
 * The helper is a script bundled with this plugin and run by Windows PowerShell, which ships with every
 * supported Windows; end users need no compiler or extra runtime. It lists top-level windows, captures the
 * primary screen or one window, reads a window's UI Automation tree (names and roles, never field values),
 * and sends one bounded input action to a window it first brings to the front. Windows needs no permission
 * grant for these, but it does not let a normal process drive a window that runs as administrator or the
 * secure desktop; the helper reports that as a refusal.
 */
import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import type { HelperProcess, HelperRequest } from "./helper.ts";
import { runServedHelper } from "./served-helper.ts";
import { unwiredAdapter, type OsAdapterPort, type OsApp, type OsInputOutcome, type OsOpenedApp, type OsSnapshot, type OsWindow, type ScreenCapture } from "./platform.ts";

const SCRIPT = fileURLToPath(new URL("../native/windows-worker.ps1", import.meta.url));

function helperProcess(): HelperProcess | null {
  const root = process.env.SystemRoot ?? process.env.windir;
  if (!root) return null;
  const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try { accessSync(shell, constants.X_OK); accessSync(SCRIPT, constants.R_OK); } catch { return null; }
  // Nothing is inherited. PowerShell and the .NET compiler it uses for the helper's interop need these few.
  const env: Record<string, string> = {};
  for (const name of ["SystemRoot", "windir", "SystemDrive", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "ProgramData", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  env.PATH = [join(root, "System32"), root, join(root, "System32", "WindowsPowerShell", "v1.0")].join(";");
  return {
    command: shell, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], env, label: "Windows",
    // Long-lived: the interop layer is compiled once when the helper starts (a second or two, longer on a busy
    // machine), then each action is one line in and one line out.
    serveArgs: ["-Serve"], startTimeoutMs: 45_000,
    timeoutMs: 20_000,
  };
}

export function createWindowsAdapter(ctx: Context, enabled: () => boolean): OsAdapterPort {
  const unavailable = unwiredAdapter(process.platform);
  if (process.platform !== "win32") return unavailable;
  if (Number(release().split(".")[0]) < 10) return { ...unavailable, unavailableReason: "Windows 10 or later is required" };
  const helper = helperProcess();
  if (!helper) return { ...unavailable, unavailableReason: "Windows PowerShell or the packaged Windows helper is missing" };
  const run = <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => runServedHelper<T>(ctx, helper, request, enabled, signal);
  return {
    platform: "win32",
    available: true,
    // UI Automation runtime ids find snapshot elements again; ValuePattern / SelectionItemPattern back set_value and select.
    elementActions: true,
    listWindows: (signal) => run<OsWindow[]>({ command: "windows" }, signal),
    captureScreen: (options, signal) => run<ScreenCapture>({ command: "screenshot", ...options }, signal),
    inspectWindow: (windowId, signal, options) => run<OsSnapshot>({ command: "snapshot", windowId, ...(options?.filter ? { filter: options.filter } : {}) }, signal),
    performInput: (action, signal) => run<OsInputOutcome>({ command: "input", action }, signal),
    // Start-menu (AppsFolder) applications; opening goes through Explorer, so the app is not a child of the helper.
    listApps: (signal) => run<OsApp[]>({ command: "apps" }, signal),
    openApp: (name, signal) => run<OsOpenedApp>({ command: "open_app", name }, signal),
  };
}
