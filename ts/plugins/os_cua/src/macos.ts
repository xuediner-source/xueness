import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import { runHelper, type HelperProcess, type HelperRequest } from "./helper.ts";
import { unwiredAdapter, type AdapterInputAction, type AdapterScope, type OsAccessStatus, type OsAdapterPort, type OsApp, type OsDisplay, type OsInputOutcome, type OsOpenedApp, type OsPoint, type OsRunningApp, type OsSnapshot, type OsWindow, type ScreenCapture } from "./platform.ts";
import { htmlToPlain, markdownToHtml } from "./rich-text.ts";
import { runServedHelper, stopServedHelper } from "./served-helper.ts";

const HELPER = fileURLToPath(new URL("../native/xueness-os-cua", import.meta.url));
const PROCESS: HelperProcess = { command: HELPER, args: [], env: {}, label: "macOS", timeoutMs: 12_000 };
/**
 * The helper that stays: it keeps the elements of its snapshots, so a ref still means the same control when the action
 * comes. It is small and does nothing in between, and a person may take their time over an approval.
 */
const SERVED: HelperProcess = { ...PROCESS, serveArgs: ["--serve"], startTimeoutMs: 10_000, timeoutMs: 20_000, idleMs: 30 * 60_000 };

export function createMacOsAdapter(ctx: Context, enabled: () => boolean, scope: AdapterScope = {}): OsAdapterPort {
  const unavailable = unwiredAdapter(process.platform);
  if (process.platform !== "darwin") return unavailable;
  if (Number(release().split(".")[0]) < 23) return { ...unavailable, unavailableReason: "macOS 14 or later is required" };
  try { accessSync(HELPER, constants.X_OK); }
  catch { return { ...unavailable, unavailableReason: "the packaged macOS helper is missing" }; }
  const run = <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => runHelper<T>(ctx, PROCESS, request, enabled, signal);
  const served = <T>(request: HelperRequest, signal?: AbortSignal): Promise<T> => runServedHelper<T>(ctx, SERVED, request, enabled, signal);
  return {
    platform: "darwin",
    available: true,
    elementActions: true,
    listWindows: async (signal, options) => {
      const list = await run<OsWindow[]>({ command: "windows", ...(options?.includeMinimized ? { includeMinimized: true } : {}) }, signal);
      if (!options?.app) return list;
      const needle = options.app.trim().toLowerCase();
      return list.filter((win) => win.app.toLowerCase().includes(needle));
    },
    captureScreen: (options, signal) => run<ScreenCapture>({ command: "screenshot", ...options }, signal),
    inspectWindow: (windowId, signal, options) => served<OsSnapshot>({ command: "snapshot", windowId, ...(options?.filter ? { filter: options.filter } : {}), ...(scope.boxes ? { boxes: true, maxNodes: scope.boxes } : {}) }, signal),
    performInput: (action, signal) => {
      const refused = refusedOnMacOs(action);
      if (refused) return Promise.reject(Object.assign(new Error(refused.message), { code: refused.code }));
      return served<OsInputOutcome>({ command: "input", action: macAction(action), ...(scope.browserInput ? { browsers: true } : {}) }, signal);
    },
    listApps: (signal) => run<OsApp[]>({ command: "apps" }, signal),
    listRunningApps: (signal) => run<OsRunningApp[]>({ command: "running_apps" }, signal),
    openApp: (name, signal) => run<OsOpenedApp>({ command: "open_app", name }, signal),
    listDisplays: (signal) => run<OsDisplay[]>({ command: "displays" }, signal),
    cursorPosition: (signal) => run<OsPoint>({ command: "cursor" }, signal),
    // Asked by the program that clicks and takes pictures: macOS may let Xueness do it and not that one.
    checkAccess: (signal) => run<OsAccessStatus>({ command: "access" }, signal),
    stop: () => stopServedHelper(ctx),
  };
}

/** Plain text is typed: the clipboard stays as the person left it. Formatted text goes over the clipboard, with a plain version beside it. */
export function macAction(action: AdapterInputAction): AdapterInputAction {
  if (action.type !== "paste") return action;
  const { type: _type, format, text, ...rest } = action;
  // One sentence goes into the line it is pasted into, and does not become a paragraph of its own.
  if (format === "md") return { type: "paste", text, html: markdownToHtml(text).replace(/^<p>((?:(?!<p>).)*)<\/p>$/s, "$1"), ...rest };
  if (format === "html") return { type: "paste", text: htmlToPlain(text) || text, html: text, ...rest };
  return { type: "text", text, ...rest };
}

/** What the Swift helper does not do; refused here rather than silently changed (a ctrl+click must not become a click). */
export function refusedOnMacOs(action: AdapterInputAction): { code: string; message: string } | null {
  // A button that stays down between two actions would stay down when the second one never comes.
  if (action.type === "mouse_down" || action.type === "mouse_up") return { code: "os_cua_unsupported", message: `${action.type} is not available on macOS. Use drag, or click with count or modifiers.` };
  if (action.strategy !== "a11y" || action.type === "wait") return null;
  const plain = action.type === "click" && action.rid && (action.button ?? "left") === "left" && !action.modifiers?.length && (action.count ?? 1) === 1;
  if (plain || action.type === "set_value" || action.type === "select" || action.type === "select_text" || (action.type === "perform_action" && action.action !== "context_menu")) return null;
  return { code: "os_cua_action_unavailable", message: `Accessibility offers no way to do ${action.type} without real input here. Use strategy auto.` };
}
