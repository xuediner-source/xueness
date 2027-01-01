/**
 * BrowserDriver implementation backed by the Electron In-App Browser (IAB)
 * loopback HTTP/CDP bridge (`XUENESS_IAB_URL` + `XUENESS_IAB_TOKEN`). Routes
 * agent tools and side-panel endpoints directly into Electron's live
 * WebContentsView while preserving URL, evaluate, and credential guards.
 *
 * An action is one request: the desktop checks the element, acts, waits for the page and sends
 * back the page as it is then (`desktop/src/iab-actions.cjs`).
 */
import { findMatches, limitAccessibilityTree, type PageView } from "../bridge-tree.mjs";
import { readBrowserPolicy } from "./policy.ts";
import { allowedBrowserUrlShape } from "./url.ts";
import { createIabClient, type IabClient, type IabConfig } from "./iab-client.ts";
import { inspectScript, marksOf, overlayScript } from "./iab-page-scripts.ts";
import { loadProblem } from "./format.ts";
import type { BrowserDriver } from "./worker.ts";

type Row = Record<string, unknown>;
interface PageTree { nodes?: unknown; masked?: unknown; width?: unknown; height?: unknown; above?: unknown; below?: unknown; layers?: unknown }
const TAB_ID = /^[A-Za-z0-9_-]{1,96}$/;
/** What the desktop does as one action, with the time it may take. */
const ACTS: Readonly<Record<string, number>> = { navigate: 40_000, back: 35_000, forward: 35_000, reload: 40_000, click: 25_000, hover: 20_000, scroll: 20_000, drag: 25_000, fill: 20_000,
  type: 30_000, fill_form: 45_000, select: 20_000, press: 20_000, dialog: 20_000, upload: 30_000, resize: 15_000, wait: 35_000 };
/** A tree after an action is shorter than one that was asked for. */
const AFTER_NODES = 120;
/** What is compared with the last view goes further than what is shown, or a change after the last listed line would pass as none. */
const COMPARED_NODES = 800;
const enc = (id: string): string => encodeURIComponent(id);
const sleep = (ms: number): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); t.unref(); });
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

export class IabBrowserWorker implements BrowserDriver {
  readonly engine = "electron-iab" as const;
  readonly config: IabConfig;
  #stateDir: string;
  #client: IabClient;
  /** What goes on in each tab, in order; tabs do not wait for each other. */
  readonly #tails = new Map<string, Promise<unknown>>();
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
    const key = str(command.tabId, 96) || str(command.pageId, 96);
    const run = (this.#tails.get(key) ?? Promise.resolve()).catch(() => {}).then(async (): Promise<Row> => {
      if (this.#closed) return { ok: false, error: "browser worker stopped" };
      try { return await this.#dispatch(command); }
      catch (error) {
        const said = error instanceof Error ? error.message : "browser action failed", msg = loadProblem(said) ?? said;
        const filledVal = error instanceof Error ? (error as Error & { filled?: unknown }).filled : undefined;
        return { ok: false, error: msg, ...(typeof filledVal === "number" && Number.isInteger(filledVal) ? { filled: filledVal } : {}) };
      }
    });
    this.#tails.set(key, run);
    void run.then(() => { if (this.#tails.get(key) === run) this.#tails.delete(key); });
    return run;
  }

  async close(): Promise<void> { this.#closed = true; this.#indicators.clear(); }
  async idle(): Promise<void> { while (this.#tails.size) await Promise.allSettled([...this.#tails.values()]); }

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
    if (res.status >= 400 || res.data.ok === false) {
      throw Object.assign(new Error(typeof res.data.error === "string" ? res.data.error : "browser action failed"), typeof res.data.filled === "number" ? { filled: res.data.filled } : {});
    }
    return res.data;
  }

  async #eval(tabId: string, expression: string, timeoutMs = 5000): Promise<unknown> {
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
    if (command.action === "navigate") return this.#newTab(command);
    throw new Error("page unavailable");
  }

  #owner(command: Row): Row { return typeof command.owner === "string" && command.owner ? { owner: command.owner } : {}; }
  async #newTab(command: Row, tabId?: string): Promise<string> {
    const created = await this.#req("POST", "/tabs", { ...(tabId ? { tabId } : {}), source: command.source === "model" ? "agent" : "panel", activate: true, ...this.#owner(command) });
    if (typeof created.tabId === "string" && created.tabId) return created.tabId;
    throw new Error("page unavailable");
  }

  /** The tree as both browsers show it, and what is needed to say where the tab stands. */
  #shown(tabId: string, page: Row, options: { interactive?: boolean; root?: string; maxNodes?: number }): Row {
    const tree = (page.tree ?? {}) as PageTree;
    const view: PageView | undefined = typeof tree.width === "number" && typeof tree.height === "number" ? { width: tree.width, height: tree.height } : undefined;
    const how = { ...options, masked: new Set(Array.isArray(tree.masked) ? tree.masked as string[] : []), ...(view ? { view } : {}), ...(Array.isArray(tree.layers) ? { layers: tree.layers as { refs: string[]; whole: boolean }[] } : {}) };
    const limited = limitAccessibilityTree(tree.nodes ?? [], how);
    const compared = limited.truncated && options.root === undefined && options.interactive !== true ? limitAccessibilityTree(tree.nodes ?? [], { ...how, maxNodes: COMPARED_NODES }).nodes : undefined;
    if (limited.rootMissing) throw new Error("ref not found; take a new snapshot");
    // The desktop has left out what is far away already; what was cut here comes on top of that.
    if (options.root === undefined) for (const side of ["above", "below"] as const) { const far = Number(tree[side]) || 0; if (far) { limited[side] = (limited[side] ?? 0) + far; limited.totalNodes += far; } }
    return { ok: true, tabId, url: str(page.url, 4096), title: str(page.title, 500), ...limited, ...(compared ? { compared } : {}), ...this.#extra(page), untrusted: true };
  }
  #extra(page: Row): Row {
    return { ...(page.telemetry ? { telemetry: page.telemetry } : {}), ...(Array.isArray(page.openedTabs) && page.openedTabs.length ? { openedTabs: page.openedTabs } : {}), ...(page.fileChooser ? { fileChooser: page.fileChooser } : {}) };
  }

  async #screenshot(tabId: string, opts: { annotate?: boolean; fullPage?: boolean; clip?: Row; maxBytes?: number; format?: "png" | "jpeg"; quality?: number; cssPixels?: boolean }): Promise<Row> {
    const limit = opts.fullPage ? Math.max(opts.maxBytes ?? 450 * 1024, 900 * 1024) : (opts.maxBytes ?? 450 * 1024);
    const annotate = opts.annotate === true && !opts.clip;
    if (annotate) {
      // The labels are the refs, so what is seen in the picture can be clicked by its ref.
      const tree = (await this.#req("POST", `/tabs/${enc(tabId)}/read`, {}).catch(() => ({} as Row))).tree as PageTree | undefined;
      await this.#eval(tabId, overlayScript(marksOf(tree?.nodes, { width: Number(tree?.width) || 0, height: Number(tree?.height) || 0 })), 3000).catch(() => 0);
      // The labels have to be painted before the picture is taken.
      await sleep(80);
    }
    try {
      const fetchShot = (format: "png" | "jpeg", quality?: number) => this.#req("POST", `/tabs/${enc(tabId)}/screenshot`, {
        format, ...(quality !== undefined ? { quality } : {}), ...(opts.fullPage ? { fullPage: true } : {}),
        ...(opts.clip ? { clip: opts.clip } : {}), ...(opts.cssPixels ? { cssPixels: true } : {}), maxBytes: limit,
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
      if (annotate) await this.#eval(tabId, overlayScript([]), 2000).catch(() => 0);
    }
  }
  #picture(tabId: string, shot: Row): Row {
    return { ok: true, tabId, url: str(shot.url, 4096), title: str(shot.title, 500), mimeType: shot.mimeType, imageDataUrl: shot.imageDataUrl, telemetry: shot.telemetry, untrusted: true };
  }

  async #tabs(command: Row): Promise<Row> {
    const op = typeof command.op === "string" ? command.op : "list";
    if (op === "list") {
      const res = await this.#req("GET", "/tabs");
      this.#pruneIndicators(res.tabs);
      return res;
    }
    if (op === "new") {
      if (command.url && !this.#allowedUrl(command.url)) throw new Error("public HTTPS URL required");
      return await this.#req("POST", "/tabs", { ...(command.url ? { url: command.url } : {}), source: command.source === "model" ? "agent" : "panel", activate: true, ...this.#owner(command) }, 30_000);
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

  /** What the person does in the live picture of the side panel. */
  async #interact(tabId: string, command: Row): Promise<Row> {
    const kind = String(command.kind ?? "");
    if (kind === "back" || kind === "forward" || kind === "reload") await this.#req("POST", `/tabs/${enc(tabId)}/${kind}`, {}).catch(() => {});
    else if (kind === "resize") await this.#req("POST", `/tabs/${enc(tabId)}/resize`, { width: command.width, height: command.height });
    else if (kind === "dialog") await this.#req("POST", `/tabs/${enc(tabId)}/cdp`, { method: "Page.handleJavaScriptDialog", params: { accept: command.decision === "accept", promptText: command.promptText } }).catch(() => {});
    else if (["click", "wheel", "key", "type"].includes(kind)) await this.#req("POST", `/tabs/${enc(tabId)}/input`, command);
    else throw new Error("invalid action");
    await sleep(120);
    return this.#picture(tabId, await this.#screenshot(tabId, { format: "jpeg", quality: 68, maxBytes: 900 * 1024 }));
  }

  async #evaluate(tabId: string, command: Row): Promise<Row> {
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
  }

  async #act(tabId: string, action: string, command: Row): Promise<Row> {
    const { after: _after, pageId: _pageId, maxPngBytes: _max, ...rest } = command;
    const wanted = command.after === "snapshot";
    const done = await this.#req("POST", `/tabs/${enc(tabId)}/act`, { ...rest, action, tree: wanted }, ACTS[action]);
    const at = done.at as Row | undefined;
    if (at) this.#indicators.set(tabId, { x: at.x, y: at.y, type: action, label: str(command.ref || command.selector || `${String(at.x)},${String(at.y)}`, 40), at: Date.now() });
    if (wanted) return { ...this.#shown(tabId, done, { maxNodes: AFTER_NODES }), after: true };
    // Between the steps of a batch nobody reads the page.
    if (command.quick === true) return { ok: true, tabId, url: str(done.url, 4096), title: str(done.title, 500), ...this.#extra(done), untrusted: true };
    return this.#inspected(tabId, done);
  }
  async #inspected(tabId: string, page: Row): Promise<Row> {
    const inspected = await this.#eval(tabId, inspectScript(), 6000).catch(() => null) as Row | null;
    return { ok: true, url: str(page.url, 4096), title: str(page.title, 500), text: str(inspected?.text, 16_000), links: Array.isArray(inspected?.links) ? inspected.links : [], tabId, ...this.#extra(page), untrusted: true };
  }

  async #dispatch(command: Row): Promise<Row> {
    const asked = typeof command.action === "string" ? command.action : "", action = asked === "refresh" ? "reload" : asked;
    if (!action) throw new Error("invalid action");
    if (action === "tabs") return this.#tabs(command);
    if (action === "close") {
      const targetId = typeof command.tabId === "string" ? command.tabId : typeof command.pageId === "string" ? command.pageId : "legacy";
      this.#indicators.delete(targetId);
      await this.#req("DELETE", `/tabs/${enc(targetId)}`).catch(() => ({ ok: true }));
      return { ok: true };
    }
    if (action === "navigate" && !this.#allowedUrl(command.url)) throw new Error("public HTTPS URL required");

    const tabId = await this.#resolveTab(command);
    if (Object.hasOwn(ACTS, action)) {
      try { return await this.#act(tabId, action, command); }
      catch (error) {
        // The side panel names the tabs it opens itself.
        if (action !== "navigate" || (error as Error).message !== "page unavailable") throw error;
        return this.#act(await this.#newTab(command, tabId), action, command);
      }
    }
    if (action === "snapshot") {
      const page = await this.#req("POST", `/tabs/${enc(tabId)}/read`, { whole: typeof command.ref === "string" });
      return this.#shown(tabId, page, { interactive: command.interactive === true, ...(typeof command.ref === "string" ? { root: command.ref } : {}) });
    }
    if (action === "find") {
      const q = typeof command.query === "string" ? command.query.trim() : "";
      if (!q || q.length > 200) throw new Error("invalid action");
      const page = await this.#req("POST", `/tabs/${enc(tabId)}/read`, { whole: true }), tree = (page.tree ?? {}) as PageTree;
      return { ok: true, tabId, url: str(page.url, 4096), title: str(page.title, 500), ...findMatches(tree.nodes, q, { masked: new Set(Array.isArray(tree.masked) ? tree.masked as string[] : []) }), ...this.#extra(page), untrusted: true };
    }
    if (action === "screenshot") {
      if (command.output) throw new Error("file screenshot output unsupported");
      const clip = command.ref !== undefined || command.selector !== undefined ? (await this.#req("POST", `/tabs/${enc(tabId)}/box`, { ref: command.ref, selector: command.selector })).clip as Row : undefined;
      const maxBytes = typeof command.maxPngBytes === "number" && Number.isSafeInteger(command.maxPngBytes) ? Math.min(Math.max(command.maxPngBytes, 1), 900 * 1024) : 450 * 1024;
      return this.#picture(tabId, await this.#screenshot(tabId, { annotate: command.annotate === true, fullPage: command.fullPage === true, clip, maxBytes, cssPixels: command.source === "model" }));
    }
    if (action === "frame") {
      const shot = await this.#screenshot(tabId, { format: "jpeg", quality: 68, maxBytes: 900 * 1024 });
      return { ...this.#picture(tabId, shot), lastIndicator: this.#indicators.get(tabId) ?? null };
    }
    if (action === "interact") return this.#interact(tabId, command);
    if (action === "diagnostics") {
      const diag = await this.#req("POST", `/tabs/${enc(tabId)}/diagnostics`, { failedOnly: command.failedOnly === true, clear: command.clear === true });
      return { ok: true, ...diag, tabId, untrusted: true };
    }
    if (action === "evaluate") return this.#evaluate(tabId, command);
    return this.#inspected(tabId, await this.#req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => ({} as Row)));
  }
}
