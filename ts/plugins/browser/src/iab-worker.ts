/**
 * BrowserDriver implementation backed by the Electron In-App Browser (IAB)
 * loopback HTTP/CDP bridge (`XUENESS_IAB_URL` + `XUENESS_IAB_TOKEN`). Routes
 * agent tools and side-panel endpoints directly into Electron's live
 * WebContentsView while preserving URL, evaluate, and credential guards.
 */
import { readBrowserPolicy } from "./policy.ts";
import { allowedBrowserUrlShape } from "./url.ts";
import { createIabClient, type IabClient, type IabConfig } from "./iab-client.ts";
import { focusedSensitiveScript, resolveTargetScript } from "./iab-scripts.ts";
import { inspectScript, snapshotScript, somOverlayScript } from "./iab-snapshot-script.ts";
import { findInTree, runIabPageAction, type IabActionHost } from "./iab-actions.ts";
import { loadProblem } from "./format.ts";
import type { BrowserDriver } from "./worker.ts";

type Row = Record<string, unknown>;
const TAB_ID = /^[A-Za-z0-9_-]{1,96}$/;
const CHANGES = new Set(["navigate", "back", "forward", "reload", "click", "hover", "scroll", "drag", "fill", "type", "fill_form", "select", "press", "dialog", "upload", "resize", "wait"]);
/** Input that can open another page. */
const MAY_LEAVE = new Set(["click", "press", "type", "fill"]);
const enc = (id: string): string => encodeURIComponent(id);
const sleep = (ms: number): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); t.unref(); });
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

export class IabBrowserWorker implements BrowserDriver {
  readonly engine = "electron-iab" as const;
  readonly config: IabConfig;
  #stateDir: string;
  #client: IabClient;
  #tail: Promise<unknown> = Promise.resolve();
  #closed = false;
  #indicators = new Map<string, Row>();

  constructor(stateDir: string, client: IabClient) {
    this.#stateDir = stateDir;
    this.#client = client;
    this.config = client.config;
  }

  static async connect(stateDir: string, config: IabConfig, timeoutMs = 1500): Promise<IabBrowserWorker | null> {
    const client = createIabClient(config);
    if (!await client.health(timeoutMs)) return null;
    return new IabBrowserWorker(stateDir, client);
  }

  get running(): boolean { return !this.#closed; }

  call(command: Row): Promise<Row> {
    const run = this.#tail.catch(() => {}).then(async (): Promise<Row> => {
      if (this.#closed) return { ok: false, error: "browser worker stopped" };
      try { return await this.#dispatch(command); }
      catch (error) {
        const said = error instanceof Error ? error.message : "browser action failed", msg = loadProblem(said) ?? said;
        const filledVal = error instanceof Error ? (error as Error & { filled?: unknown }).filled : undefined;
        return { ok: false, error: msg, ...(typeof filledVal === "number" && Number.isInteger(filledVal) ? { filled: filledVal } : {}) };
      }
    });
    this.#tail = run;
    return run;
  }

  async close(): Promise<void> { this.#closed = true; this.#indicators.clear(); }
  idle(): Promise<void> { return this.#tail.then(() => {}, () => {}); }

  #allowedUrl(url: unknown): boolean {
    return url === "about:blank" || allowedBrowserUrlShape(url, readBrowserPolicy(this.#stateDir));
  }

  async #req(method: "GET" | "POST" | "DELETE", path: string, body?: Row, timeoutMs = 20_000): Promise<Row> {
    let res;
    try { res = await this.#client.request(method, path, body, timeoutMs); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EPIPE") this.#closed = true;
      throw error;
    }
    if (res.status === 401 || res.status === 403) throw new Error(typeof res.data.error === "string" ? res.data.error : "IAB bridge unauthorized");
    if (res.status === 404) throw new Error("page unavailable");
    if (res.status >= 400 || res.data.ok === false) throw new Error(typeof res.data.error === "string" ? res.data.error : "browser action failed");
    return res.data;
  }

  async #eval(tabId: string, expression: string, _enforcePolicy = false, timeoutMs = 5000): Promise<unknown> {
    const data = await this.#req("POST", `/tabs/${enc(tabId)}/internal-eval`, {
      expression, awaitPromise: false, returnByValue: true, timeoutMs,
    }, timeoutMs + 2000);
    return data.result;
  }

  #pruneIndicators(tabs: unknown): void {
    if (!Array.isArray(tabs) || this.#indicators.size === 0) return;
    const live = new Set<string>();
    for (const item of tabs) {
      if (item && typeof item === "object" && typeof (item as Row).tabId === "string") live.add((item as Row).tabId as string);
    }
    for (const key of this.#indicators.keys()) {
      if (!live.has(key)) this.#indicators.delete(key);
    }
  }

  async #isFocusedSensitive(tabId: string): Promise<boolean> {
    try {
      const res = await this.#eval(tabId, focusedSensitiveScript(), false, 2500) as Row | null;
      return !res || res.sensitive === true || res.crossOriginFrame === true;
    } catch { return true; }
  }

  async #resolveTab(command: Row): Promise<string> {
    const requested = typeof command.tabId === "string" ? command.tabId : typeof command.pageId === "string" ? command.pageId : "";
    if (requested) {
      if (!TAB_ID.test(requested)) throw new Error("invalid page id");
      return requested;
    }
    const list = await this.#req("GET", "/tabs");
    if (typeof list.activeTabId === "string" && list.activeTabId) return list.activeTabId;
    const tabs = Array.isArray(list.tabs) ? list.tabs as Row[] : [];
    if (tabs[0] && typeof tabs[0].tabId === "string" && tabs[0].tabId) return tabs[0].tabId;
    if (command.action === "navigate") {
      const created = await this.#req("POST", "/tabs", { source: command.source === "model" ? "agent" : "panel", activate: true });
      if (typeof created.tabId === "string" && created.tabId) return created.tabId;
    }
    throw new Error("page unavailable");
  }

  async #resolvePoint(tabId: string, command: Row, prefix = "", focus = false): Promise<Row> {
    const rKey = prefix ? `${prefix}Ref` : "ref", sKey = prefix ? `${prefix}Selector` : "selector";
    const xKey = prefix ? `${prefix}X` : "x", yKey = prefix ? `${prefix}Y` : "y";
    const ref = typeof command[rKey] === "string" ? command[rKey] as string : undefined;
    const selector = typeof command[sKey] === "string" ? command[sKey] as string : undefined;
    if (ref || selector) {
      const info = await this.#eval(tabId, resolveTargetScript({ ref, selector, scroll: true, focus }), false, 4000) as Row | null;
      if (!info || info.found !== true) throw new Error("ref not found; take a new snapshot");
      if (info.visible !== true) throw new Error("target is not visible");
      return info;
    }
    if (typeof command[xKey] === "number" && Number.isFinite(command[xKey]) && typeof command[yKey] === "number" && Number.isFinite(command[yKey])) {
      return { found: true, visible: true, sensitive: false, x: Math.round(command[xKey] as number), y: Math.round(command[yKey] as number) };
    }
    throw new Error("target required");
  }

  async #screenshot(tabId: string, opts: { annotate?: boolean; fullPage?: boolean; clip?: Row; maxBytes?: number; format?: "png" | "jpeg"; quality?: number }): Promise<Row> {
    const limit = opts.fullPage ? Math.max(opts.maxBytes ?? 450 * 1024, 900 * 1024) : (opts.maxBytes ?? 450 * 1024);
    if (opts.annotate && !opts.clip) await this.#eval(tabId, somOverlayScript(true), false, 3000).catch(() => 0);
    try {
      const fetchShot = (format: "png" | "jpeg", quality?: number) => this.#req("POST", `/tabs/${enc(tabId)}/screenshot`, {
        format, ...(quality !== undefined ? { quality } : {}), ...(opts.fullPage ? { fullPage: true } : {}),
        ...(opts.clip ? { clip: opts.clip } : {}), maxBytes: limit,
      }, 15_000);
      let shot = await fetchShot(opts.format ?? "png", opts.quality);
      const sizeOf = (row: Row): number => typeof row.bytes === "number" ? row.bytes
        : typeof row.dataBase64 === "string" ? Buffer.byteLength(row.dataBase64, "base64")
        : typeof row.imageDataUrl === "string" ? Buffer.byteLength(row.imageDataUrl.slice(row.imageDataUrl.indexOf(",") + 1), "base64") : 0;
      if (!opts.format && sizeOf(shot) > limit) {
        for (const q of [80, 65, 50]) { shot = await fetchShot("jpeg", q); if (sizeOf(shot) <= limit) break; }
      }
      if (sizeOf(shot) > limit) throw new Error("screenshot exceeds the size limit");
      const mimeType = typeof shot.mimeType === "string" ? shot.mimeType : "image/png";
      const imageDataUrl = typeof shot.imageDataUrl === "string" ? shot.imageDataUrl
        : typeof shot.dataBase64 === "string" ? `data:${mimeType};base64,${shot.dataBase64}` : "";
      return { ...shot, mimeType, imageDataUrl };
    } finally {
      if (opts.annotate && !opts.clip) await this.#eval(tabId, somOverlayScript(false), false, 2000).catch(() => 0);
    }
  }

  #host(): IabActionHost {
    return {
      req: (m, p, b, t) => this.#req(m, p, b, t),
      evalScript: (id, expr, ep, t) => this.#eval(id, expr, ep, t),
      isFocusedSensitive: (id) => this.#isFocusedSensitive(id),
      resolvePoint: (id, cmd, pre, foc) => this.#resolvePoint(id, cmd, pre, foc),
      setIndicator: (id, ind) => { this.#indicators.set(id, ind); },
    };
  }

  /** A click or Enter may open another page; what is read next, and judged, has to be that page. */
  async #arrived(tabId: string, meta: Row): Promise<Row> {
    for (let wait = 0; wait < 60; wait += 1) {
      await sleep(wait ? 150 : 200);
      const now = await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => null);
      if (!now) return meta;
      if ((now.tab as Row | undefined)?.isLoading !== true) return { ...now, ...(meta.openedTabs ? { openedTabs: meta.openedTabs } : {}) };
    }
    return meta;
  }

  async #dispatch(command: Row): Promise<Row> {
    const action = typeof command.action === "string" ? command.action : "";
    if (!action) throw new Error("invalid action");
    if (action === "tabs") {
      const op = typeof command.op === "string" ? command.op : "list";
      if (op === "list") {
        const res = await this.#req("GET", "/tabs");
        this.#pruneIndicators(res.tabs);
        return res;
      }
      if (op === "new") {
        if (command.url && !this.#allowedUrl(command.url)) throw new Error("public HTTPS URL required");
        return await this.#req("POST", "/tabs", { ...(command.url ? { url: command.url } : {}), source: command.source === "model" ? "agent" : "panel", activate: true });
      }
      if (op === "select") {
        if (typeof command.tabId !== "string" || !TAB_ID.test(command.tabId)) throw new Error("invalid page id");
        const res = await this.#req("POST", `/tabs/${enc(command.tabId)}/activate`, {});
        const tab = (res.tab && typeof res.tab === "object" ? res.tab : {}) as Row;
        return { ok: true, tabId: res.tabId ?? command.tabId, url: str(tab.url, 4096), title: str(tab.title, 500), tabs: res.tabs, activeTabId: res.activeTabId };
      }
      if (op === "close") {
        const targetId = typeof command.tabId === "string" && command.tabId ? command.tabId : await this.#resolveTab(command);
        this.#indicators.delete(targetId);
        return await this.#req("DELETE", `/tabs/${enc(targetId)}`);
      }
      throw new Error("invalid action");
    }
    if (action === "close") {
      const targetId = typeof command.tabId === "string" ? command.tabId : typeof command.pageId === "string" ? command.pageId : "legacy";
      this.#indicators.delete(targetId);
      await this.#req("DELETE", `/tabs/${enc(targetId)}`).catch(() => ({ ok: true }));
      return { ok: true };
    }
    if (action === "navigate" && !this.#allowedUrl(command.url)) throw new Error("public HTTPS URL required");

    const tabId = await this.#resolveTab(command);
    if (command.source === "model" && CHANGES.has(action)) {
      await this.#req("POST", `/tabs/${enc(tabId)}/control`, { mode: "agent" }, 2000).catch(() => {});
    }

    let meta: Row = {};
    if (action === "navigate") {
      meta = await this.#req("POST", `/tabs/${enc(tabId)}/navigate`, { url: command.url, source: command.source === "model" ? "agent" : "panel", timeoutMs: 20_000 }, 25_000);
    } else if (action === "refresh" || action === "reload") {
      meta = await this.#req("POST", `/tabs/${enc(tabId)}/reload`, { ignoreCache: command.ignoreCache === true, timeoutMs: 20_000 }, 25_000);
    } else if (action === "back") {
      meta = await this.#req("POST", `/tabs/${enc(tabId)}/back`, { timeoutMs: 15_000 }, 20_000);
    } else if (action === "forward") {
      meta = await this.#req("POST", `/tabs/${enc(tabId)}/forward`, { timeoutMs: 15_000 }, 20_000);
    } else if (action === "frame") {
      const shot = await this.#screenshot(tabId, { format: "jpeg", quality: 68, maxBytes: 900 * 1024 });
      return { ok: true, tabId, url: str(shot.url, 4096), title: str(shot.title, 500), mimeType: shot.mimeType, imageDataUrl: shot.imageDataUrl, telemetry: shot.telemetry, lastIndicator: this.#indicators.get(tabId) ?? null, untrusted: true };
    } else if (action === "interact") {
      const kind = String(command.kind ?? "");
      if (kind === "back") await this.#req("POST", `/tabs/${enc(tabId)}/back`, {}).catch(() => {});
      else if (kind === "forward") await this.#req("POST", `/tabs/${enc(tabId)}/forward`, {}).catch(() => {});
      else if (kind === "reload") await this.#req("POST", `/tabs/${enc(tabId)}/reload`, {}).catch(() => {});
      else if (kind === "resize") await this.#req("POST", `/tabs/${enc(tabId)}/resize`, { width: command.width, height: command.height });
      else if (kind === "dialog") await this.#req("POST", `/tabs/${enc(tabId)}/cdp`, { method: "Page.handleJavaScriptDialog", params: { accept: command.decision === "accept", promptText: command.promptText } }).catch(() => {});
      else if (["click", "wheel", "key", "type"].includes(kind)) await this.#req("POST", `/tabs/${enc(tabId)}/input`, command);
      else throw new Error("invalid action");
      await sleep(120);
      const shot = await this.#screenshot(tabId, { format: "jpeg", quality: 68, maxBytes: 900 * 1024 });
      return { ok: true, tabId, url: str(shot.url, 4096), title: str(shot.title, 500), mimeType: shot.mimeType, imageDataUrl: shot.imageDataUrl, telemetry: shot.telemetry, untrusted: true };
    } else if (action === "diagnostics") {
      const diag = await this.#req("POST", `/tabs/${enc(tabId)}/diagnostics`, { failedOnly: command.failedOnly === true, clear: command.clear === true });
      return { ok: true, ...diag, tabId, untrusted: true };
    } else if (action === "evaluate") {
      if (!readBrowserPolicy(this.#stateDir).allowEvaluate) throw new Error("evaluate disabled by browser settings");
      const expr = typeof command.expression === "string" ? command.expression.trim() : "";
      if (!expr || expr.length > 4000) throw new Error("invalid action");
      const res = await this.#req("POST", `/tabs/${enc(tabId)}/evaluate`, {
        expression: `((() => { const __fn = (${expr}); return typeof __fn === 'function' ? __fn() : __fn; })())`,
        awaitPromise: true, returnByValue: true, timeoutMs: 5000, enforcePolicy: true,
      }, 7000);
      const tel = await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => ({} as Row));
      let serialized = "";
      try { serialized = res.result === undefined ? "undefined" : JSON.stringify(res.result, null, 2); } catch { serialized = String(res.result); }
      return { ok: true, tabId, url: str(tel.url, 4096), title: str(tel.title, 500), value: serialized.slice(0, 16_000), truncated: serialized.length > 16_000, telemetry: tel.telemetry, untrusted: true };
    } else if (action === "screenshot") {
      if (command.output) throw new Error("file screenshot output unsupported");
      const clip = command.ref !== undefined || command.selector !== undefined ? ((await this.#resolvePoint(tabId, command)).clip as Row | undefined) : undefined;
      const maxBytes = typeof command.maxPngBytes === "number" && Number.isSafeInteger(command.maxPngBytes) ? Math.min(Math.max(command.maxPngBytes, 1), 900 * 1024) : 450 * 1024;
      const shot = await this.#screenshot(tabId, { annotate: command.annotate === true, fullPage: command.fullPage === true, clip, maxBytes });
      return { ok: true, tabId, url: str(shot.url, 4096), title: str(shot.title, 500), mimeType: shot.mimeType, imageDataUrl: shot.imageDataUrl, telemetry: shot.telemetry, untrusted: true };
    } else if (action === "snapshot") {
      const tel = await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => ({} as Row));
      const snap = await this.#eval(tabId, snapshotScript({ interactive: command.interactive === true, root: typeof command.ref === "string" ? command.ref : undefined }), false, 8000) as Row | null;
      if (snap?.rootMissing) throw new Error("ref not found; take a new snapshot");
      return { ok: true, tabId, url: str(tel.url, 4096), title: str(tel.title, 500), nodes: Array.isArray(snap?.nodes) ? snap.nodes : [], nodeCount: Number(snap?.nodeCount ?? 0), totalNodes: Number(snap?.totalNodes ?? 0), truncated: snap?.truncated === true, telemetry: tel.telemetry, untrusted: true };
    } else if (action === "find") {
      const q = typeof command.query === "string" ? command.query.trim() : "";
      if (!q || q.length > 200) throw new Error("invalid action");
      const tel = await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => ({} as Row));
      const snap = await this.#eval(tabId, snapshotScript({}), false, 8000) as Row | null;
      return { ok: true, tabId, url: str(tel.url, 4096), title: str(tel.title, 500), ...findInTree(snap?.nodes, q), telemetry: tel.telemetry, untrusted: true };
    } else {
      const acted = await runIabPageAction(this.#host(), tabId, action, command);
      if (acted !== null) meta = acted;
      if (command.after === "snapshot" && MAY_LEAVE.has(action)) meta = await this.#arrived(tabId, meta);
    }

    const tel = meta.url !== undefined ? meta : await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => meta);
    const extra: Row = { tabId, ...(tel.telemetry ? { telemetry: tel.telemetry } : {}), ...(Array.isArray(tel.openedTabs) && tel.openedTabs.length ? { openedTabs: tel.openedTabs } : {}) };
    if (command.after === "snapshot" && CHANGES.has(action)) {
      const snap = await this.#eval(tabId, snapshotScript({ maxNodes: 120 }), false, 6000).catch(() => null) as Row | null;
      return { ok: true, url: str(tel.url, 4096), title: str(tel.title, 500), after: true, nodes: Array.isArray(snap?.nodes) ? snap.nodes : [], nodeCount: Number(snap?.nodeCount ?? 0), totalNodes: Number(snap?.totalNodes ?? 0), truncated: snap?.truncated === true, ...extra, untrusted: true };
    }
    const inspected = await this.#eval(tabId, inspectScript(), false, 6000).catch(() => null) as Row | null;
    return { ok: true, url: str(tel.url, 4096), title: str(tel.title, 500), text: str(inspected?.text, 16_000), links: Array.isArray(inspected?.links) ? inspected.links : [], ...extra, untrusted: true };
  }
}
