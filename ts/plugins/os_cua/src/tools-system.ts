import { pyJsonDumps } from "@xueness/contracts";
import { failure, type ToolDefinition, type ToolEnv, type ToolResult } from "@xueness/engine-tools";
import { MAX_TEXT_CHARS } from "./actions.ts";
import type { OsAdapterPort, OsWindow } from "./platform.ts";
import { appsSchema, clipboardSchema, controlSchema } from "./schemas.ts";
import type { ControllerSessionGuard } from "./state.ts";
import { cleanWindow, NOTICE, quote } from "./view.ts";

type Row = Record<string, unknown>;
type Operation = (adapter: OsAdapterPort, record: (detail: Row) => { seq: number; at: string }) => Promise<ToolResult<Row>>;
export type InvokeOsCua = (scope: "screen" | "input", env: ToolEnv, action: string, target: string | undefined, run: Operation, opts?: { bypassKill?: boolean; lease?: boolean }) => Promise<ToolResult<Row>>;

export interface SystemToolsDeps {
  invoke: InvokeOsCua;
  sessionOf: (env: ToolEnv) => string;
  guard: ControllerSessionGuard;
  bounded: (value: unknown, max: number) => value is string;
  validWindow: (win: OsWindow | undefined) => win is OsWindow;
  invalid: (message: string) => ToolResult<Row>;
  json: (data: Row) => ToolResult<Row>;
  maxWindows: number;
  maxApps: number;
}

export function createSystemTools(deps: SystemToolsDeps): ToolDefinition<Row, Row>[] {
  const { invoke, sessionOf, guard, bounded, validWindow, invalid, json, maxWindows, maxApps } = deps;

  const apps: ToolDefinition<Row, Row> = {
    name: "os_apps", description: "list: installed Start-menu applications. running: currently running GUI apps with PIDs and active flag. open: start one by exact Start-menu name.",
    inputSchema: appsSchema, gate: "exec", mutating: true, concurrencySafe: false, requires: {}, subjectKind: "text",
    subject: (input) => pyJsonDumps({ action: input.action === "open" ? "open_app" : input.action === "running" ? "running_apps" : "list_apps", ...(input.name !== undefined ? { name: input.name } : {}) }),
    async run(input, env) {
      if (input.action !== "list" && input.action !== "running" && input.action !== "open") return invalid("action must be list, running or open");
      if (input.action === "open" && !bounded(input.name, 200)) return invalid("open needs the application's name");
      const scope = input.action === "open" ? "input" : "screen";
      return invoke(scope, env, input.action === "open" ? "open_app" : input.action === "running" ? "running_apps" : "list_apps", typeof input.name === "string" ? input.name : undefined, async (adapter, record) => {
        if (input.action === "running") {
          if (!adapter.listRunningApps) return failure("os_cua_unsupported", "Listing running applications is unavailable on this platform.");
          const list = (await adapter.listRunningApps(env.signal)).slice(0, maxWindows);
          const lines = [`${list.length} running app(s):`, ...list.map((a) => `- ${quote(a.name, 120)} pid=${a.pid} windows=${a.windowCount}${a.active ? " [active]" : ""}`)];
          return { ok: true, output: lines.join("\n"), data: { ok: true, apps: list, evidence: record({ count: list.length }) } };
        }
        if (input.action === "list") {
          if (!adapter.listApps) return failure("os_cua_unsupported", "Listing applications is unavailable on this platform.");
          const names = (await adapter.listApps(env.signal)).map((app) => String(app?.name ?? "").slice(0, 200)).filter(Boolean).slice(0, maxApps);
          return { ok: true, output: `${names.length} application(s):\n` + names.map((name) => "- " + quote(name, 200)).join("\n"), data: { ok: true, apps: names, evidence: record({ count: names.length }) } };
        }
        if (!adapter.openApp) return failure("os_cua_unsupported", "Opening applications is unavailable on this platform.");
        const opened = await adapter.openApp(input.name as string, env.signal);
        const shown = (Array.isArray(opened.windows) ? opened.windows : []).filter(validWindow).slice(0, 8).map(cleanWindow);
        const evidence = record({ name: opened.name, windows: shown.length });
        const lines = [`Opened ${quote(opened.name, 200)}.`, NOTICE, ...shown.map((win) => `- window ${quote(win.title, 200)} (${win.app}) windowId=${win.id}`),
          shown.length ? "Read it with os_snapshot next." : "No new window appeared yet (it may still be starting, or it reused an open window). Check with os_windows."];
        return { ok: true, output: lines.join("\n"), data: { ok: true, name: opened.name, windows: shown, untrusted: true, evidence } };
      }, { lease: input.action === "open" });
    },
  };

  const control: ToolDefinition<Row, Row> = {
    name: "os_control", description: "access: inspect desktop/accessibility readiness. displays: list monitors with bounds and scale factors. cursor: read current pointer screen coordinates. stop/resume: session kill switch.",
    inputSchema: controlSchema, gate: "exec", mutating: false, concurrencySafe: false, requires: {}, subjectKind: "text",
    subject: (input) => pyJsonDumps({ action: input.action ?? "access" }),
    async run(input, env) {
      if (input.action !== "access" && input.action !== "displays" && input.action !== "cursor" && input.action !== "stop" && input.action !== "resume") {
        return invalid("action must be access, displays, cursor, stop or resume");
      }
      const session = sessionOf(env);
      if (input.action === "stop") {
        const reason = typeof input.reason === "string" ? input.reason.slice(0, 300) : undefined;
        return invoke("screen", env, "control:stop", undefined, async (adapter, record) => {
          guard.stop(session, reason);
          adapter.stop?.();
          return json({ ok: true, stopped: true, ...(reason ? { reason } : {}), evidence: record({ stopped: true, ...(reason ? { reason } : {}) }) });
        }, { bypassKill: true });
      }
      if (input.action === "resume") {
        return invoke("screen", env, "control:resume", undefined, async (_adapter, record) => {
          guard.resume(session);
          return json({ ok: true, stopped: false, resumed: true, evidence: record({ stopped: false, resumed: true }) });
        }, { bypassKill: true });
      }
      if (input.action === "displays") {
        return invoke("screen", env, "control:displays", undefined, async (adapter, record) => {
          if (!adapter.listDisplays) return failure("os_cua_unsupported", "Listing displays is unavailable on this platform.");
          const displays = await adapter.listDisplays(env.signal);
          return json({ ok: true, displays, evidence: record({ count: displays.length }) });
        });
      }
      if (input.action === "cursor") {
        return invoke("screen", env, "control:cursor", undefined, async (adapter, record) => {
          if (!adapter.cursorPosition) return failure("os_cua_unsupported", "Cursor readout is unavailable on this platform.");
          const pt = await adapter.cursorPosition(env.signal);
          return json({ ok: true, ...pt, evidence: record({ x: pt.x, y: pt.y }) });
        });
      }
      return invoke("screen", env, "control:access", undefined, async (adapter, record) => {
        const status = adapter.checkAccess ? await adapter.checkAccess(env.signal) : { ready: adapter.available, platform: adapter.platform, accessibility: "unknown" as const, screenRecording: "unknown" as const };
        return json({ ok: true, ...status, stopped: Boolean(guard.stoppedReason(session)), evidence: record({ ready: status.ready }) });
      }, { bypassKill: true });
    },
  };

  const clipboard: ToolDefinition<Row, Row> = {
    name: "os_clipboard", description: "read: read plain Unicode text from the OS clipboard. write: replace the OS clipboard text with plain Unicode text.",
    inputSchema: clipboardSchema, gate: "exec", mutating: true, concurrencySafe: false, requires: {}, subjectKind: "text",
    subject: (input) => pyJsonDumps({ action: input.action === "write" ? "clipboard_write" : "clipboard_read", ...(input.action === "write" && typeof input.text === "string" ? { characters: input.text.length } : {}) }),
    async run(input, env) {
      if (input.action !== "read" && input.action !== "write") return invalid("action must be read or write");
      if (input.action === "write" && (typeof input.text !== "string" || input.text.length > MAX_TEXT_CHARS || input.text.includes("\0"))) {
        return invalid(`write needs text (max ${MAX_TEXT_CHARS} chars, no NUL bytes)`);
      }
      if (input.action === "read") {
        return invoke("screen", env, "clipboard:read", undefined, async (adapter, record) => {
          if (!adapter.readClipboard) return failure("os_cua_unsupported", "Clipboard read is unavailable on this platform.");
          const res = await adapter.readClipboard(env.signal);
          const text = String(res.text ?? "");
          return {
            ok: true,
            output: `Clipboard (${text.length} char(s)):\n${NOTICE}\n${text}`,
            data: { ok: true, text, characters: text.length, untrusted: true, evidence: record({ characters: text.length }) },
          };
        });
      }
      return invoke("input", env, "clipboard:write", undefined, async (adapter, record) => {
        if (!adapter.writeClipboard) return failure("os_cua_unsupported", "Clipboard write is unavailable on this platform.");
        const res = await adapter.writeClipboard(input.text as string, env.signal);
        return json({ ok: true, written: res.ok, characters: res.characters, evidence: record({ characters: res.characters }) });
      }, { lease: true });
    },
  };

  return [apps, control, clipboard];
}
