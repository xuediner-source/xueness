import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import { runHelper, type HelperProcess, type HelperRequest } from "./helper.ts";
import { unwiredAdapter, type AdapterInputAction, type AdapterScope, type OsAccessStatus, type OsAdapterPort, type OsApp, type OsDisplay, type OsInputOutcome, type OsOpenedApp, type OsPoint, type OsRunningApp, type OsSnapshot, type OsWindow, type ScreenCapture } from "./platform.ts";

const HELPER = fileURLToPath(new URL("../native/xueness-os-cua", import.meta.url));
const PROCESS: HelperProcess = { command: HELPER, args: [], env: {}, label: "macOS", timeoutMs: 12_000 };

export function createMacOsAdapter(ctx: Context, enabled: () => boolean, scope: AdapterScope = {}): OsAdapterPort {
  const unavailable = unwiredAdapter(process.platform);
  if (process.platform !== "darwin") return unavailable;
  if (Number(release().split(".")[0]) < 23) return { ...unavailable, unavailableReason: "macOS 14 or later is required" };
  try { accessSync(HELPER, constants.X_OK); }
  catch { return { ...unavailable, unavailableReason: "the packaged macOS helper is missing" }; }
  const run = <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => runHelper<T>(ctx, PROCESS, request, enabled, signal);
  return {
    platform: "darwin",
    available: true,
    listWindows: async (signal, options) => {
      const list = await run<OsWindow[]>({ command: "windows", ...(options?.includeMinimized ? { includeMinimized: true } : {}) }, signal);
      if (!options?.app) return list;
      const needle = options.app.trim().toLowerCase();
      return list.filter((win) => win.app.toLowerCase().includes(needle));
    },
    captureScreen: (options, signal) => run<ScreenCapture>({ command: "screenshot", ...options }, signal),
    inspectWindow: (windowId, signal, options) => run<OsSnapshot>({ command: "snapshot", windowId, ...(options?.filter ? { filter: options.filter } : {}), ...(scope.boxes ? { boxes: true, maxNodes: scope.boxes } : {}) }, signal),
    // No element actions here: the plugin resolves refs to snapshot points before input reaches the Swift helper.
    performInput: (action, signal) => {
      const missing = unsupportedOnMacOs(action);
      if (missing) return Promise.reject(Object.assign(new Error(`${missing} is not available on macOS yet. Use click, double_click, drag, scroll, key or text.`), { code: "os_cua_unsupported" }));
      // Plain text is typed: the clipboard stays as the person left it.
      const sent: AdapterInputAction = action.type === "paste" ? { type: "text", text: action.text, ...(action.windowId !== undefined ? { windowId: action.windowId } : {}), ...(action.expect ? { expect: action.expect } : {}) } : action;
      return run<OsInputOutcome>({ command: "input", action: sent, ...(scope.browserInput ? { browsers: true } : {}) }, signal);
    },
    listApps: (signal) => run<OsApp[]>({ command: "apps" }, signal),
    listRunningApps: (signal) => run<OsRunningApp[]>({ command: "running_apps" }, signal),
    openApp: (name, signal) => run<OsOpenedApp>({ command: "open_app", name }, signal),
    listDisplays: (signal) => run<OsDisplay[]>({ command: "displays" }, signal),
    cursorPosition: (signal) => run<OsPoint>({ command: "cursor" }, signal),
    // Asked by the program that clicks and takes pictures: macOS may let Xueness do it and not that one.
    checkAccess: (signal) => run<OsAccessStatus>({ command: "access" }, signal),
  };
}

/** Options the Swift helper does not implement; refused here rather than silently dropped (a ctrl+click must not become a click). */
export function unsupportedOnMacOs(action: AdapterInputAction): string | null {
  if (action.type === "paste" && action.format === "html") return "Pasting HTML";
  if (action.type === "select_text" || action.type === "perform_action" || action.type === "set_value" || action.type === "select") return action.type;
  // A button that stays down between two programs would stay down when the second one never comes.
  if (action.type === "mouse_down" || action.type === "mouse_up") return action.type;
  if (action.strategy === "a11y") return "strategy a11y";
  return null;
}
