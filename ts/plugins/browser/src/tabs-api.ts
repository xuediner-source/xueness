/**
 * Workspace browser tabs (`tabs_api.dispatch`), live viewport frames, interactive
 * takeover controls, and diagnostics endpoints. Opening a tab never cold-starts
 * Chromium; panel mutations remain strictly challenge-approved.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isDict, pyLen, pySlice, pyTruthy } from "@xueness/contracts";
import { readBrowserPolicy } from "./policy.ts";
import { browserSubject, checkArguments, MAX_SCREENSHOT_PNG, shapeResult, type BrowserAction } from "./tools.ts";
import { liveWorker, withBrowserLock, workerFor } from "./registry.ts";
import { isLink } from "./profile-error.ts";
import { agentTabSessionsFor, type BrowserTab, type TabReceipt, tabsFor } from "./tabs-state.ts";
import type { BrowserHttpOptions } from "./http-api.ts";
import { reapChildProcessTree, type WorkerSpawn } from "./worker.ts";

type Row = Record<string, unknown>;
type Reply = [number, Row];
const SID = /^[A-Za-z0-9_-]{1,160}$/;
const ACTIONS = new Set([
  "navigate", "refresh", "inspect", "snapshot", "click", "fill",
  "screenshot", "back", "forward", "resize", "diagnostics",
]);
const FIELDS: Record<string, readonly string[]> = {
  navigate: ["url"], click: ["selector"], fill: ["selector", "text"], resize: ["width", "height"],
};
const OPTIONAL: Record<string, readonly string[]> = {
  screenshot: ["annotate"], diagnostics: ["failedOnly", "clear"],
};
const READ_ONLY_AGENT_ACTIONS = new Set(["screenshot", "snapshot", "inspect", "diagnostics"]);
const INTERACT_KINDS = new Set(["click", "wheel", "key", "type", "back", "forward", "reload", "resize", "dialog"]);
const ALLOWED = new Set(["action", "url", "selector", "text", "width", "height", "annotate", "failedOnly", "clear", "approvalId"]);
const WORKER_DOWN: Reply = [409, { error: "browser worker unavailable; close this tab and open a new one" }];

const defaultSpawn: WorkerSpawn = (file, args, options) => {
  const child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  return {
    child,
    release: () => new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
      const timer = setTimeout(() => {
        if (child.pid && child.exitCode === null && child.signalCode === null) reapChildProcessTree(child.pid, false);
        done();
      }, 1000);
      timer.unref();
      child.once("exit", () => { clearTimeout(timer); done(); });
      child.kill();
    }),
  };
};

const canonical = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
const contained = (path: string, root: string): boolean => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

function defaultLoad(stateDir: string, id: string): Row {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("invalid session id");
  const path = join(stateDir, `${id}.json`);
  if (isLink(path)) throw new Error("session file is a symbolic link or reparse point");
  try { const value = JSON.parse(readFileSync(path, "utf8")) as unknown; if (!isDict(value)) throw new Error("invalid session"); return value; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`[Errno 2] No such file or directory: '${path}'`); throw error; }
}

function resolveWorkspace(candidate: string, webRuns: string, projectDir: string, extra: readonly string[]): string {
  const runs = canonical(webRuns);
  const bases = [runs, canonical(projectDir), ...extra.map(canonical)];
  const target = isAbsolute(candidate) ? canonical(candidate) : canonical(join(runs, candidate));
  if (!bases.some((base) => contained(target, base))) throw new Error("workspace root not permitted");
  return target;
}

function sessionOf(options: BrowserHttpOptions, sid: unknown): { session: Row; root: string } {
  if (typeof sid !== "string" || !SID.test(sid)) throw new Error("invalid session");
  const session = (options.loadSession ?? defaultLoad)(options.stateDir, sid);
  if (!isDict(session) || session.id !== sid) throw new Error("session binding changed");
  if (Object.hasOwn(session, "remote_connection")) throw new Error("remote browser adapter unavailable");
  if (!options.projectDir || !options.webRuns) throw new Error("workspace root not permitted");
  return { session, root: resolveWorkspace(typeof session.root === "string" ? session.root : "", options.webRuns, options.projectDir, options.workspaceRoots ?? []) };
}

function pub(tab: BrowserTab): Row {
  return { pageId: tab.pageId, tabId: tab.pageId, workspaceId: tab.workspaceId, sessionId: tab.sessionId, title: tab.title, url: tab.url, source: "panel", active: false };
}

function sameKeys(body: Row, required: readonly string[], optional: readonly string[] = []): boolean {
  const got = Object.keys(body).filter((key) => key !== "action" && key !== "approvalId");
  const allowed = new Set([...required, ...optional]);
  return required.every((key) => got.includes(key)) && got.every((key) => allowed.has(key));
}

const runtimeFailure = (error: unknown): boolean => error instanceof Error && (error as { code?: string }).code === "execution_error";
const clientError = (error: unknown): Reply => [400, { error: pySlice(error instanceof Error ? error.message : String(error), 300) || "browser operation unavailable" }];
const finite = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

async function listAllTabs(options: BrowserHttpOptions): Promise<Row[]> {
  const table = tabsFor(options.stateDir);
  const byId = new Map<string, Row>();
  for (const tab of table.values()) byId.set(tab.pageId, pub(tab));
  const worker = await liveWorker(options.stateDir, options.env);
  if (!worker) return [...byId.values()];
  const res = await worker.call({ action: "tabs", op: "list", source: "panel" }).catch(() => null);
  if (res?.ok !== true || !Array.isArray(res.tabs)) return [...byId.values()];
  for (const raw of res.tabs) {
    if (!isDict(raw) || typeof raw.tabId !== "string") continue;
    const id = raw.tabId;
    const existing = byId.get(id);
    const title = pySlice(typeof raw.title === "string" ? raw.title : "", 500) || (existing?.title as string | undefined) || "Browser";
    const url = pySlice(typeof raw.url === "string" ? raw.url : "", 4096);
    if (existing) {
      if (url) existing.url = url;
      if (title) existing.title = title;
      existing.active = raw.active === true;
      if (raw.openerTabId) existing.openerTabId = raw.openerTabId;
      if (raw.pendingDialog) existing.pendingDialog = raw.pendingDialog;
    } else {
      byId.set(id, {
        pageId: id, tabId: id, workspaceId: "", sessionId: "", title, url,
        source: raw.source === "panel" ? "panel" : "agent", active: raw.active === true,
        ...(raw.openerTabId ? { openerTabId: raw.openerTabId } : {}),
        ...(raw.pendingDialog ? { pendingDialog: raw.pendingDialog } : {}),
      });
    }
  }
  return [...byId.values()];
}

async function runAction(options: BrowserHttpOptions, tab: BrowserTab, action: string, args: Row, approval: string, root: string): Promise<Reply> {
  const now = options.now ?? (() => performance.now());
  const subject = browserSubject({ action, ...args, pageId: tab.pageId });
  const pending = tab.pending;
  if (!pending || approval !== pending.approvalId || subject !== pending.subject || now() > pending.expiresAt) return [409, { error: "approval expired or action changed; request again" }];
  delete tab.pending;
  const receipts = tab.receipts ??= [];
  const receipt: TabReceipt = { approvalId: approval, action, approved: true, executed: false };
  receipts.push(receipt);
  if (receipts.length > 20) receipts.splice(0, receipts.length - 20);
  const command: Row = { action, ...args, pageId: tab.pageId, source: "panel" };
  const checkName = action === "refresh" ? "reload" : action;
  if (["navigate", "click", "fill", "resize", "refresh"].includes(action)) checkArguments(checkName, command, readBrowserPolicy(options.stateDir));
  if (action === "screenshot") command.maxPngBytes = MAX_SCREENSHOT_PNG;
  const worker = await workerFor(options.stateDir, root, options.spawn ?? defaultSpawn, { env: options.env, bridge: options.bridge, startTimeoutMs: options.startTimeoutMs, callTimeoutMs: options.callTimeoutMs });
  let result = await worker.call(command);
  if (action === "screenshot" || action === "snapshot") result = shapeResult(action as BrowserAction, result);
  receipt.executed = true;
  receipt.ok = result.ok === true;
  if (result.ok === true) {
    tab.url = typeof result.url === "string" ? pySlice(result.url, 4096) : "";
    tab.title = pySlice(result.title == null ? "Browser" : String(result.title), 500);
  }
  return [200, { ...result, receipt: { ...receipt } }];
}

function parseInteractCommand(body: Row): Row {
  const kind = body.kind;
  if (typeof kind !== "string" || !INTERACT_KINDS.has(kind)) throw new Error("invalid interaction kind");
  if (kind === "click") {
    if (!finite(body.x, 0, 10000) || !finite(body.y, 0, 10000)) throw new Error("valid coordinates required");
    const button = body.button === "right" || body.button === "middle" ? body.button : "left";
    return { kind, x: body.x, y: body.y, button };
  }
  if (kind === "wheel") {
    if (!finite(body.deltaX ?? 0, -10000, 10000) || !finite(body.deltaY ?? 0, -10000, 10000)) throw new Error("valid scroll delta required");
    const x = finite(body.x, 0, 10000) ? body.x : 100;
    const y = finite(body.y, 0, 10000) ? body.y : 100;
    return { kind, x, y, deltaX: body.deltaX ?? 0, deltaY: body.deltaY ?? 0 };
  }
  if (kind === "key") {
    if (typeof body.key !== "string" || body.key.length < 1 || body.key.length > 40) throw new Error("valid key required");
    return { kind, key: body.key };
  }
  if (kind === "type") {
    if (typeof body.text !== "string" || pyLen(body.text) > 2000) throw new Error("bounded text required");
    return { kind, text: body.text };
  }
  if (kind === "resize") {
    if (!Number.isInteger(body.width) || !Number.isInteger(body.height) || (body.width as number) < 320 || (body.width as number) > 3840 || (body.height as number) < 320 || (body.height as number) > 2160) {
      throw new Error("viewport must be 320..3840 by 320..2160");
    }
    return { kind, width: body.width, height: body.height };
  }
  if (kind === "dialog") {
    if (body.decision !== "accept" && body.decision !== "dismiss") throw new Error("decision must be accept or dismiss");
    const promptText = typeof body.promptText === "string" ? pySlice(body.promptText, 1000) : undefined;
    return { kind, decision: body.decision, ...(promptText !== undefined ? { promptText } : {}) };
  }
  return { kind };
}

const queryBool = (value: unknown): boolean => value === true || value === "true" || value === "1";

async function handleLiveTabOp(options: BrowserHttpOptions, id: string, op: string, body: Row, table: Map<string, BrowserTab>): Promise<Reply> {
  const panelTab = table.get(id);
  if (op === "close") {
    if (pyTruthy(body)) throw new Error("close body must be empty");
    const worker = await liveWorker(options.stateDir, options.env);
    if (panelTab) {
      if (worker) {
        const result = await worker.call({ action: "close", pageId: panelTab.pageId });
        if (result.ok !== true) throw Object.assign(new Error("browser page closure unconfirmed"), { code: "execution_error" });
      }
      table.delete(panelTab.pageId);
      return [200, { ok: true }];
    }
    if (!worker) return [404, { error: "browser tab not found" }];
    const listed = await worker.call({ action: "tabs", op: "list", source: "panel" }).catch(() => null);
    const existsInWorker = Array.isArray(listed?.tabs) && (listed.tabs as Row[]).some((t) => t.tabId === id);
    if (!existsInWorker) return [404, { error: "browser tab not found" }];
    await worker.call({ action: "tabs", op: "close", tabId: id });
    return [200, { ok: true }];
  }
  const worker = await liveWorker(options.stateDir, options.env);
  if (!worker) {
    if (!panelTab) return [404, { error: "browser tab not found" }];
    if (op === "frame") return [200, { ok: true, blank: true, pageId: id, tabId: id, url: panelTab.url, title: panelTab.title }];
    if (op === "diagnostics") return [200, { ok: true, pageId: id, tabId: id, consoleLogs: [], pageErrors: [], network: [], downloads: [] }];
    return [409, { error: "navigate to a URL first before interacting" }];
  }
  if (op === "frame") {
    const res = await worker.call({ action: "frame", pageId: id, tabId: id, source: "panel" });
    if (res.ok !== true && res.error === "page unavailable") {
      if (panelTab && !panelTab.url) return [200, { ok: true, blank: true, pageId: id, tabId: id, url: panelTab.url, title: panelTab.title }];
      return [404, { error: "browser tab not found" }];
    }
    return [200, res];
  }
  if (op === "diagnostics") {
    const res = await worker.call({ action: "diagnostics", pageId: id, tabId: id, failedOnly: queryBool(body.failedOnly), clear: queryBool(body.clear), source: "panel" });
    if (res.ok !== true && res.error === "page unavailable") {
      if (panelTab && !panelTab.url) return [200, { ok: true, pageId: id, tabId: id, consoleLogs: [], pageErrors: [], network: [], downloads: [] }];
      return [404, { error: "browser tab not found" }];
    }
    return [200, res];
  }
  if (panelTab) {
    const { session, root } = sessionOf(options, panelTab.sessionId);
    if (root !== panelTab.workspaceId) throw new Error("workspace binding changed");
    if (session.permission_mode === "plan" || session.mode === "plan") return [403, { error: "browser actions denied in plan mode" }];
  } else {
    const agentSessions = agentTabSessionsFor(options.stateDir);
    const boundSid = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : agentSessions.get(id);
    if (boundSid) {
      const { session } = sessionOf(options, boundSid);
      if (session.permission_mode === "plan" || session.mode === "plan") return [403, { error: "browser actions denied in plan mode" }];
    } else if (Symbol.iterator in (options.running as object)) {
      for (const sid of options.running as unknown as Iterable<unknown>) {
        if (typeof sid !== "string" || !SID.test(sid)) continue;
        try {
          const { session } = sessionOf(options, sid);
          if (session.permission_mode === "plan" || session.mode === "plan") return [403, { error: "browser actions denied in plan mode" }];
        } catch { /* ignore non-session running entries */ }
      }
    }
  }
  const cmd = parseInteractCommand(body);
  const res = await worker.call({ action: "interact", ...cmd, pageId: id, tabId: id, source: "panel" });
  if (res.ok !== true && res.error === "page unavailable") return [404, { error: "browser tab not found" }];
  if (panelTab && res.ok === true) {
    if (typeof res.url === "string") panelTab.url = pySlice(res.url, 4096);
    if (res.title != null) panelTab.title = pySlice(String(res.title), 500);
  }
  return [200, res];
}

function parseActionBody(body: Row): { action: string; args: Row } {
  if (Object.keys(body).some((key) => !ALLOWED.has(key))) throw new Error("unknown action fields");
  const action = body.action;
  if (typeof action !== "string" || !ACTIONS.has(action)) throw new Error("unsupported browser action");
  const fields = FIELDS[action] ?? [];
  const optional = OPTIONAL[action] ?? [];
  if (!sameKeys(body, fields, optional)) throw new Error("invalid action fields");
  const args: Row = {};
  for (const key of fields) args[key] = body[key];
  for (const key of optional) if (body[key] !== undefined) args[key] = body[key];
  for (const [key, value] of Object.entries(args)) {
    if (key === "width" || key === "height") {
      if (typeof value !== "number" || !Number.isInteger(value)) throw new Error("invalid viewport dimensions");
    } else if (key === "annotate" || key === "failedOnly" || key === "clear") {
      if (typeof value !== "boolean") throw new Error("invalid boolean option");
    } else if (typeof value !== "string" || pyLen(value) > (key === "text" ? 5000 : key === "url" ? 4096 : 1000)) {
      throw new Error("action exceeds bounds");
    }
  }
  return { action, args };
}

async function handleAgentTabAction(options: BrowserHttpOptions, id: string, body: Row): Promise<Reply> {
  const worker = await liveWorker(options.stateDir, options.env);
  if (!worker) return [404, { error: "browser tab not found" }];
  const listed = await worker.call({ action: "tabs", op: "list", source: "panel" }).catch(() => null);
  const existsInWorker = Array.isArray(listed?.tabs) && (listed.tabs as Row[]).some((t) => t.tabId === id);
  if (!existsInWorker) return [404, { error: "browser tab not found" }];
  const { action, args } = parseActionBody(body);
  if (!READ_ONLY_AGENT_ACTIONS.has(action)) {
    return [409, { error: "agent tab mutations require takeover interaction or a panel tab" }];
  }
  const command: Row = {
    action, ...args, pageId: id, tabId: id, source: "panel",
    ...(action === "screenshot" ? { maxPngBytes: MAX_SCREENSHOT_PNG } : {}),
  };
  let result = await worker.call(command);
  if (result.ok !== true && result.error === "page unavailable") return [404, { error: "browser tab not found" }];
  if (action === "screenshot" || action === "snapshot") result = shapeResult(action as BrowserAction, result);
  return [200, result];
}

async function mutate(options: BrowserHttpOptions, tab: BrowserTab, operation: string, body: Row): Promise<Reply> {
  if (operation === "cancel") {
    const keys = Object.keys(body);
    if (keys.length !== 2 || !keys.includes("approvalId") || !keys.includes("subject") || typeof body.approvalId !== "string" || typeof body.subject !== "string") throw new Error("exact pending approval required");
    const { root } = sessionOf(options, tab.sessionId);
    if (root !== tab.workspaceId) throw new Error("workspace binding changed");
    const now = options.now ?? (() => performance.now());
    const pending = tab.pending;
    if (pending && body.approvalId === pending.approvalId && body.subject === pending.subject) {
      delete tab.pending;
      return [200, { ok: true, cancelled: true, status: now() > pending.expiresAt ? "expired" : "cancelled" }];
    }
    if ((tab.receipts ?? []).some((receipt) => receipt.approvalId === body.approvalId)) return [200, { ok: false, cancelled: false, status: "already_submitted", error: "Action was already submitted; cancellation cannot undo its effects." }];
    return [409, { ok: false, cancelled: false, error: "Pending approval changed or is no longer available; cancellation not confirmed." }];
  }
  if (operation !== "action") return [404, { error: "browser operation not found" }];
  const { action, args } = parseActionBody(body);
  const { session, root } = sessionOf(options, tab.sessionId);
  if (root !== tab.workspaceId) throw new Error("workspace binding changed");
  if (session.permission_mode === "plan" || session.mode === "plan") return [403, { error: "browser actions denied in plan mode" }];
  const subject = browserSubject({ action, ...args, pageId: tab.pageId });
  if (body.approvalId == null) {
    const approvalId = randomBytes(16).toString("hex");
    tab.pending = { approvalId, subject, expiresAt: (options.now ?? (() => performance.now()))() + 120_000 };
    return [200, { approvalRequired: true, approvalId, subject }];
  }
  if (typeof body.approvalId !== "string") return [409, { error: "approval expired or action changed; request again" }];
  return runAction(options, tab, action, args, body.approvalId, root);
}

async function handle(options: BrowserHttpOptions, method: string, parts: readonly string[], body: Row): Promise<Reply> {
  const table = tabsFor(options.stateDir);
  if (parts.length === 3) {
    if (method === "GET") return [200, { tabs: await listAllTabs(options) }];
    if (method !== "POST") return [405, { error: "method not allowed" }];
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "sessionId") || table.size >= 8) throw new Error("at most eight browser tabs may be open");
    const { session, root } = sessionOf(options, body.sessionId);
    const pageId = randomBytes(16).toString("hex");
    const tab: BrowserTab = { pageId, workspaceId: root, sessionId: String(session.id), title: "Browser", url: "" };
    table.set(pageId, tab);
    return [200, pub(tab)];
  }
  const op = parts[4] ?? "";
  if (parts.length === 5 && method === "GET" && (op === "frame" || op === "diagnostics")) {
    return handleLiveTabOp(options, parts[3] ?? "", op, body, table);
  }
  if (parts.length !== 5 || method !== "POST") return [405, { error: "method not allowed" }];
  const id = parts[3] ?? "";
  if (op === "close" || op === "frame" || op === "diagnostics" || op === "interact") {
    return handleLiveTabOp(options, id, op, body, table);
  }
  const tab = table.get(id);
  if (!tab) {
    if (op === "action") return handleAgentTabAction(options, id, body);
    return [404, { error: "browser tab not found" }];
  }
  return mutate(options, tab, op, body);
}

/** Every `/api/browser/tabs` shape. Plugin disable is decided by `createBrowserHttp` before this runs. */
export async function dispatchTabs(options: BrowserHttpOptions, method: string, parts: readonly string[], body: Row): Promise<Reply> {
  try { return await withBrowserLock(options.stateDir, () => handle(options, method, parts, body)); }
  catch (error) { return runtimeFailure(error) ? WORKER_DOWN : clientError(error); }
}
