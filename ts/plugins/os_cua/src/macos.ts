import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import { runHelper, type HelperProcess, type HelperRequest } from "./helper.ts";
import { unwiredAdapter, type AdapterInputAction, type AdapterScope, type OsAdapterPort, type OsInputOutcome, type OsSnapshot, type OsWindow, type ScreenCapture } from "./platform.ts";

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
      const list = await run<OsWindow[]>({ command: "windows" }, signal);
      if (!options?.app) return list;
      const needle = options.app.trim().toLowerCase();
      return list.filter((win) => win.app.toLowerCase().includes(needle));
    },
    captureScreen: (options, signal) => {
      if (options.displayId !== undefined) {
        return Promise.reject(Object.assign(new Error("displayId screenshot selection is not available on macOS yet. Omit displayId or pass windowId."), { code: "os_cua_unsupported" }));
      }
      if (options.region !== undefined) {
        return Promise.reject(Object.assign(new Error("region screenshot cropping is not available on macOS yet. Omit region to capture the full window or primary display."), { code: "os_cua_unsupported" }));
      }
      return run<ScreenCapture>({ command: "screenshot", ...(options.windowId !== undefined ? { windowId: options.windowId } : {}) }, signal);
    },
    inspectWindow: (windowId, signal) => run<OsSnapshot>({ command: "snapshot", windowId }, signal),
    // No element actions here: the plugin resolves refs to snapshot points before input reaches the Swift helper.
    performInput: (action, signal) => {
      const missing = unsupportedOnMacOs(action);
      if (missing) return Promise.reject(Object.assign(new Error(`${missing} is not available on macOS yet. Use a plain click, double_click, scroll (deltaY), key or text.`), { code: "os_cua_unsupported" }));
      return run<OsInputOutcome>({ command: "input", action, ...(scope.browserInput ? { browsers: true } : {}) }, signal);
    },
    checkAccess: async () => ({
      ready: true,
      platform: "darwin",
      accessibility: "unknown",
      screenRecording: "unknown",
      message: "macOS helper binary is present; System Settings Privacy & Security grants apply on each action.",
    }),
  };
}

/** Options the Swift helper does not implement; refused here rather than silently dropped (a ctrl+click must not become a click). */
export function unsupportedOnMacOs(action: AdapterInputAction): string | null {
  if (action.type === "drag") return "drag";
  if (action.type === "paste" || action.type === "select_text" || action.type === "perform_action" || action.type === "set_value" || action.type === "select") return action.type;
  if (action.type === "mouse_move" || action.type === "mouse_down" || action.type === "mouse_up" || action.type === "wait") return action.type;
  if (action.strategy === "a11y") return "strategy a11y";
  if (action.type === "click" && (action.modifiers?.length || (action.count ?? 1) > 1)) return "A click with modifiers or a count";
  if (action.type === "scroll" && (action.deltaX || action.direction)) return "Horizontal or directional scrolling";
  if (action.type === "key" && ((action.repeat ?? 1) > 1 || action.holdSeconds)) return "Key repeat or hold";
  return null;
}
