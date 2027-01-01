/** Tabs own resources; mounting a view never opens or navigates a browser. */
export interface BrowserTelemetry {
  viewportWidth: number;
  viewportHeight: number;
  scrollX: number;
  scrollY: number;
  maxScrollX: number;
  maxScrollY: number;
  scrollPercentY: number;
  canGoBack: boolean;
  canGoForward: boolean;
  activeTabId?: string;
  tabCount?: number;
  pendingDialog?: { type: string; message: string; defaultValue?: string } | null;
}

export interface BrowserDiagnosticsData {
  ok?: boolean;
  consoleLogs?: { level: string; text: string; at: number }[];
  pageErrors?: { message: string; at: number }[];
  network?: { method: string; url: string; resourceType?: string; status: number; ok: boolean; failed: boolean; errorText?: string; durationMs: number }[];
  downloads?: { filename: string; path: string; bytes: number; at: number }[];
}

export interface BrowserIndicator { x: number; y: number; type: string; label?: string; at: number }

export interface BrowserTab {
  pageId: string;
  tabId?: string;
  workspaceId: string;
  sessionId: string;
  title: string;
  url: string;
  source?: 'panel' | 'agent';
  active?: boolean;
  openerTabId?: string;
  preview?: string;
  text?: string;
  error?: string;
  busy?: boolean;
  disposed?: boolean;
  pending?: { action: BrowserAction; approvalId: string; subject: string };
  /** The latest snapshot tree and page text kept apart (`text` stays the last result, as before);
   * `textKind` names the newer one. Refs in `tree` are stale after a click or fill. */
  tree?: string;
  treeStale?: boolean;
  pageText?: string;
  links?: BrowserLink[];
  textKind?: 'tree' | 'text';
  capturedAt?: number;
  running?: BrowserAction['action'];
  log?: BrowserLogEntry[];
  telemetry?: BrowserTelemetry | null;
  pendingDialog?: { type: string; message: string; defaultValue?: string } | null;
  lastIndicator?: BrowserIndicator | null;
  diagnostics?: BrowserDiagnosticsData;
}

export interface BrowserAction {
  action: 'navigate' | 'refresh' | 'inspect' | 'snapshot' | 'click' | 'fill' | 'screenshot' | 'back' | 'forward' | 'resize' | 'diagnostics';
  url?: string;
  selector?: string;
  text?: string;
  width?: number;
  height?: number;
  annotate?: boolean;
  failedOnly?: boolean;
  clear?: boolean;
}

export interface BrowserResult {
  ok?: boolean;
  error?: string;
  url?: string;
  title?: string;
  text?: string;
  tree?: string;
  imageDataUrl?: string;
  mimeType?: string;
  links?: unknown;
  approvalRequired?: boolean;
  approvalId?: string;
  subject?: string;
  telemetry?: BrowserTelemetry;
  consoleLogs?: BrowserDiagnosticsData['consoleLogs'];
  pageErrors?: BrowserDiagnosticsData['pageErrors'];
  network?: BrowserDiagnosticsData['network'];
  downloads?: BrowserDiagnosticsData['downloads'];
}

export interface BrowserFrameResult {
  ok?: boolean;
  blank?: boolean;
  url?: string;
  title?: string;
  imageDataUrl?: string;
  mimeType?: string;
  telemetry?: BrowserTelemetry;
  lastIndicator?: BrowserIndicator | null;
}

export type BrowserInteractInput =
  | { kind: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { kind: 'wheel'; x?: number; y?: number; deltaX: number; deltaY: number }
  | { kind: 'key'; key: string }
  | { kind: 'type'; text: string }
  | { kind: 'back' | 'forward' | 'reload' }
  | { kind: 'resize'; width: number; height: number }
  | { kind: 'dialog'; decision: 'accept' | 'dismiss'; promptText?: string };

export interface BrowserLink { text: string; href: string }
/** Client-side record of what happened in a tab; never sent anywhere. */
export interface BrowserLogEntry { at: number; action: BrowserAction; status: 'awaiting' | 'done' | 'failed' | 'cancelled'; detail?: string }
const LOG_LIMIT = 40;
const pushLog = (tab: BrowserTab, entry: Omit<BrowserLogEntry, 'at'>) => {
  const log = tab.log ??= [];
  log.push({ at: Date.now(), ...entry });
  if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT);
};
const linksOf = (value: unknown): BrowserLink[] => Array.isArray(value) ? value.slice(0, 40).flatMap(item => item && typeof item === 'object'
  && typeof (item as BrowserLink).href === 'string' ? [{ text: String((item as BrowserLink).text ?? '').slice(0, 200), href: (item as BrowserLink).href.slice(0, 2048) }] : []) : [];
export interface BrowserApi {
  remote?: boolean;
  list(enabled?: () => boolean): Promise<{ tabs: BrowserTab[] }>;
  open(sessionId: string, enabled?: () => boolean): Promise<BrowserTab>;
  action(pageId: string, action: BrowserAction & { approvalId?: string }, enabled?: () => boolean): Promise<BrowserResult>;
  cancel(pageId: string, approval: { approvalId: string; subject: string }, enabled?: () => boolean): Promise<{ cancelled?: boolean; error?: string }>;
  close(pageId: string): Promise<unknown>;
  frame?(pageId: string): Promise<BrowserFrameResult>;
  interact?(pageId: string, input: BrowserInteractInput): Promise<BrowserFrameResult>;
  diagnostics?(pageId: string, opts?: { failedOnly?: boolean; clear?: boolean }): Promise<BrowserDiagnosticsData>;
}
export function screenshotBlob(value: string): Blob {
  const pngPrefix = 'data:image/png;base64,';
  const jpegPrefix = 'data:image/jpeg;base64,';
  const isPng = value.startsWith(pngPrefix);
  const isJpeg = value.startsWith(jpegPrefix);
  if (!isPng && !isJpeg) throw new Error('Invalid screenshot');
  const prefix = isPng ? pngPrefix : jpegPrefix;
  const encoded = value.slice(prefix.length);
  if (encoded.length > 900 * 1024 * 4 / 3) throw new Error('Invalid screenshot');
  const raw = atob(encoded);
  if (btoa(raw) !== encoded) throw new Error('Invalid screenshot');
  if (isPng && !raw.startsWith('\x89PNG\r\n\x1a\n')) throw new Error('Invalid screenshot');
  if (isJpeg && !raw.startsWith('\xff\xd8\xff')) throw new Error('Invalid screenshot');
  return new Blob([Uint8Array.from(raw, char => char.charCodeAt(0))], { type: isPng ? 'image/png' : 'image/jpeg' });
}
export class BrowserSessionRegistry {
  private entries = new Map<string, BrowserTab>();
  private listeners = new Set<() => void>();
  private selection = new Map<string, string>();
  private removed = new Set<string>();
  private workspaceEpochs = new Map<string, number>();
  private closing = new Set<string>();
  private failedClosures = new Set<string>();
  private cleanupInFlight = new Set<string>();
  get cleanupPending() { return this.failedClosures.size > 0; }
  retryCleanup() { for (const id of this.failedClosures) if (!this.cleanupInFlight.has(id)) { this.closing.delete(id); this.closeId(id); } }
  private enabled = false;
  private epoch = 0;
  private restoring?: Promise<void>;
  constructor(private api: BrowserApi, private urls = { create: (blob: Blob) => URL.createObjectURL(blob), revoke: (url: string) => URL.revokeObjectURL(url) }) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private changed() { for (const listener of this.listeners) listener(); }
  tabs(workspace: string) {
    return [...this.entries.values()].filter(tab => tab.workspaceId === workspace || (!this.api.remote && tab.source === 'agent'));
  }
  selected(workspace: string) {
    const list = this.tabs(workspace);
    const chosenId = this.selection.get(workspace);
    return (chosenId ? list.find(tab => tab.pageId === chosenId) : undefined) ?? list.find(tab => tab.active) ?? list.at(-1);
  }
  select(tab: BrowserTab, workspace?: string) {
    const key = tab.workspaceId || workspace || '';
    if (key) this.selection.set(key, tab.pageId);
    this.changed();
  }
  setEnabled(value: boolean) { if (this.enabled === value) return; this.enabled = value; this.epoch++; this.restoring = undefined; if (!value) for (const tab of [...this.entries.values()]) this.close(tab); }
  restore() { if (!this.enabled) return Promise.resolve(); return this.restoring ??= this.restoreImpl(); }
  refresh() { if (!this.enabled) return Promise.resolve(); return this.restoreImpl(); }
  private async restoreImpl() {
    const epoch = this.epoch;
    const existing = [...this.entries.values()];
    const generations = new Map(this.workspaceEpochs);
    try {
      const response = await this.api.list(() => this.enabled && epoch === this.epoch);
      if (!this.enabled || epoch !== this.epoch) return;
      const live = new Set(response.tabs.map(tab => tab.pageId));
      // This endpoint is the complete bounded tab inventory, not a partial session index.
      for (const tab of existing) if (!live.has(tab.pageId) && this.entries.get(tab.pageId) === tab) this.close(tab);
      for (const tab of response.tabs.slice(0, 8)) {
        if (this.closing.has(tab.pageId)) continue;
        const current = this.entries.get(tab.pageId);
        if (current) {
          if (!current.busy && !current.pending) {
            if (tab.title) current.title = tab.title;
            if (tab.url) current.url = tab.url;
            current.active = tab.active;
            current.source = tab.source ?? current.source;
            current.pendingDialog = tab.pendingDialog ?? null;
          }
          continue;
        }
        if (tab.workspaceId && (this.removed.has(tab.workspaceId) || (generations.get(tab.workspaceId) ?? 0) !== (this.workspaceEpochs.get(tab.workspaceId) ?? 0))) {
          this.closeId(tab.pageId); continue;
        }
        this.entries.set(tab.pageId, { ...tab, pending: undefined, preview: undefined, busy: false });
      }
      this.changed();
    } catch { /* A list failure cannot trigger a replacement browser or navigation. */ }
  }
  async create(workspace: string, sessionId: string, remote = false) {
    if (!this.enabled || (remote && !this.api.remote) || !workspace || !sessionId || this.entries.size >= 8) return;
    const epoch = this.epoch, workspaceEpoch = this.workspaceEpochs.get(workspace) ?? 0;
    this.removed.delete(workspace); // Only explicit creation re-adds a removed workspace.
    const tab = await this.api.open(sessionId, () => this.enabled && epoch === this.epoch && workspaceEpoch === (this.workspaceEpochs.get(workspace) ?? 0) && !this.removed.has(workspace));
    if (!this.enabled || epoch !== this.epoch || workspaceEpoch !== (this.workspaceEpochs.get(workspace) ?? 0) || this.removed.has(workspace) || tab.workspaceId !== workspace) { this.closeId(tab.pageId); return; }
    this.entries.set(tab.pageId, tab); this.select(tab); return tab;
  }
  async act(tab: BrowserTab, action: BrowserAction, approved = false) {
    if (!this.enabled || tab.disposed || tab.busy || this.entries.get(tab.pageId) !== tab) return;
    const pending = tab.pending;
    if (approved && (!pending || JSON.stringify(pending.action) !== JSON.stringify(action))) return;
    tab.busy = true; tab.error = ''; tab.pending = undefined; tab.running = action.action; this.changed();
    try {
      const result = await this.api.action(tab.pageId, { ...action, ...(approved ? { approvalId: pending!.approvalId } : {}) }, () => this.enabled && !tab.disposed && this.entries.get(tab.pageId) === tab);
      if (!this.enabled || tab.disposed) return;
      if (result.approvalRequired && result.approvalId && result.subject) { tab.pending = { action: { ...action }, approvalId: result.approvalId, subject: result.subject }; pushLog(tab, { action: { ...action }, status: 'awaiting' }); }
      else {
        if (!result.ok) throw new Error(result.error || 'Browser action failed');
        if (result.imageDataUrl) {
          const next = this.urls.create(screenshotBlob(result.imageDataUrl));
          if (tab.preview) this.urls.revoke(tab.preview);
          tab.preview = next; tab.capturedAt = Date.now();
        } else if (['navigate', 'refresh', 'back', 'forward', 'resize', 'click', 'fill'].includes(action.action) && tab.preview) {
          this.urls.revoke(tab.preview); tab.preview = undefined;
        }
        tab.url = result.url ?? tab.url; tab.title = result.title ?? tab.title;
        tab.text = result.tree ?? result.text ?? '';
        if (result.telemetry) { tab.telemetry = result.telemetry; tab.pendingDialog = result.telemetry.pendingDialog ?? null; }
        // A new page invalidates every ref; a click or fill may have.
        if (action.action === 'navigate' || action.action === 'refresh' || action.action === 'back' || action.action === 'forward') { tab.tree = undefined; tab.treeStale = false; }
        else if (action.action === 'click' || action.action === 'fill') tab.treeStale = Boolean(tab.tree);
        if (result.tree !== undefined) { tab.tree = result.tree; tab.treeStale = false; tab.textKind = 'tree'; }
        if (result.text !== undefined) { tab.pageText = result.text; tab.links = linksOf(result.links); if (action.action === 'inspect' || !tab.tree) tab.textKind = 'text'; }
        if (action.action === 'diagnostics') {
          tab.diagnostics = { consoleLogs: result.consoleLogs, pageErrors: result.pageErrors, network: result.network, downloads: result.downloads };
        }
        pushLog(tab, { action: { ...action }, status: 'done' });
      }
    } catch (error) {
      if (!tab.disposed) { tab.error = error instanceof Error ? error.message : String(error); pushLog(tab, { action: { ...action }, status: 'failed', detail: tab.error }); }
    }
    finally { tab.busy = false; tab.running = undefined; this.changed(); }
  }
  async cancel(tab: BrowserTab) {
    if (!this.enabled || tab.disposed || tab.busy || !tab.pending || this.entries.get(tab.pageId) !== tab) return;
    const pending = tab.pending;
    // Disable approval immediately, but do not claim server revocation until acknowledged.
    tab.pending = undefined; tab.busy = true; tab.error = ''; this.changed();
    try {
      const result = await this.api.cancel(tab.pageId, { approvalId: pending.approvalId, subject: pending.subject }, () => this.enabled && !tab.disposed && this.entries.get(tab.pageId) === tab);
      if (!tab.disposed && result.cancelled) pushLog(tab, { action: { ...pending.action }, status: 'cancelled' });
      if (!tab.disposed && !result.cancelled) tab.error = result.error || 'Cancellation not confirmed. The action may already have been submitted; cancellation cannot undo its effects.';
    } catch {
      if (!tab.disposed) tab.error = 'Cancellation not confirmed. Do not reuse the old approval. No browser action was retried.';
    } finally { tab.busy = false; this.changed(); }
  }
  private closeId(id: string) {
    if (this.closing.has(id)) return;
    this.closing.add(id); this.cleanupInFlight.add(id);
    void this.api.close(id).then(() => { this.failedClosures.delete(id); })
      // One that is not there any more is closed; in the desktop app the tab itself goes first.
      .catch((error: unknown) => { if (/not found/i.test(String(error))) this.failedClosures.delete(id); else this.failedClosures.add(id); })
      .finally(() => { this.cleanupInFlight.delete(id); this.changed(); });
  }
  async fetchFrame(tab: BrowserTab): Promise<BrowserFrameResult | null> {
    if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab || !this.api.frame) return null;
    try {
      const res = await this.api.frame(tab.pageId);
      if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab || !res?.ok) return null;
      if (res.url) tab.url = res.url;
      if (res.title !== undefined) tab.title = res.title || tab.title;
      if (res.telemetry) { tab.telemetry = res.telemetry; tab.pendingDialog = res.telemetry.pendingDialog ?? null; }
      tab.lastIndicator = res.lastIndicator ?? null;
      if (res.imageDataUrl) {
        const next = this.urls.create(screenshotBlob(res.imageDataUrl));
        if (tab.preview) this.urls.revoke(tab.preview);
        tab.preview = next; tab.capturedAt = Date.now();
      }
      this.changed();
      return res;
    } catch { return null; }
  }
  async interact(tab: BrowserTab, input: BrowserInteractInput): Promise<BrowserFrameResult | null> {
    if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab || !this.api.interact) return null;
    try {
      const res = await this.api.interact(tab.pageId, input);
      if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab) return null;
      if (!res?.ok) { tab.error = (res as { error?: string })?.error || 'Interaction failed'; this.changed(); return res ?? null; }
      tab.error = '';
      if (res.url) tab.url = res.url;
      if (res.title !== undefined) tab.title = res.title || tab.title;
      if (res.telemetry) { tab.telemetry = res.telemetry; tab.pendingDialog = res.telemetry.pendingDialog ?? null; }
      if (res.imageDataUrl) {
        const next = this.urls.create(screenshotBlob(res.imageDataUrl));
        if (tab.preview) this.urls.revoke(tab.preview);
        tab.preview = next; tab.capturedAt = Date.now();
      }
      this.changed();
      return res;
    } catch (error) {
      if (!tab.disposed) { tab.error = error instanceof Error ? error.message : String(error); this.changed(); }
      return null;
    }
  }
  async fetchDiagnostics(tab: BrowserTab, opts?: { failedOnly?: boolean; clear?: boolean }): Promise<BrowserDiagnosticsData | null> {
    if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab || !this.api.diagnostics) return null;
    try {
      const res = await this.api.diagnostics(tab.pageId, opts);
      if (!this.enabled || tab.disposed || this.entries.get(tab.pageId) !== tab || !res?.ok) return null;
      tab.diagnostics = res;
      this.changed();
      return res;
    } catch { return null; }
  }
  close(tab: BrowserTab) { if (tab.disposed) return; tab.disposed = true; tab.pending = undefined; if (tab.preview) this.urls.revoke(tab.preview); tab.preview = undefined; this.entries.delete(tab.pageId); this.closeId(tab.pageId); this.changed(); }
  removeWorkspace(workspace: string) { this.workspaceEpochs.set(workspace, (this.workspaceEpochs.get(workspace) ?? 0) + 1); this.removed.add(workspace); for (const tab of this.tabs(workspace)) this.close(tab); }
}
