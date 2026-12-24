// Multi-tab manager, popup capture, dialog tracking, and bounded console/network/download
// ring buffers for the trusted browser worker. Never evaluates model-provided JavaScript.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { watchDocument } from './bridge-document.mjs';

const MAX_CONSOLE = 100;
const MAX_ERRORS = 50;
const MAX_NETWORK = 100;
const MAX_DOWNLOADS = 20;
const MAX_RECENTLY_OPENED = 20;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

function clip(value, max = 300) {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

function pushRing(list, item, cap) {
  list.push(item);
  if (list.length > cap) list.splice(0, list.length - cap);
}

function safeFilename(name) {
  const base = basename(String(name || 'download')).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return base && base !== '.' && base !== '..' ? base : 'download.bin';
}

export function createTabManager({ context, profile, allowedUrl, maxPages = 8 }) {
  const tabs = new Map();
  const downloadFiles = new Set();
  let activePageId = null;
  let seq = 1;
  let pendingTabs = 0;
  let recentlyOpened = [];
  let onContextPageHook = false;

  async function installRedirectGuard(page, existingCdp = null) {
    try {
      const cdp = existingCdp || await context.newCDPSession(page);
      cdp.on('Fetch.requestPaused', async (ev) => {
        const requestId = ev?.requestId;
        if (!requestId) return;
        const status = Number(ev?.responseStatusCode || 0);
        if (status >= 300 && status < 400) {
          const hdrs = Array.isArray(ev?.responseHeaders) ? ev.responseHeaders : [];
          const locHeader = hdrs.find((h) => String(h?.name || '').toLowerCase() === 'location');
          let permitted = false;
          if (locHeader && typeof locHeader.value === 'string' && locHeader.value.trim()) {
            try {
              const target = new URL(locHeader.value.trim(), ev.request?.url || 'about:blank');
              permitted = await allowedUrl(target.href).catch(() => false);
            } catch {
              permitted = false;
            }
          }
          if (!permitted) {
            await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
          }
        }
        await cdp.send('Fetch.continueResponse', { requestId }).catch(() => {});
      });
      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', requestStage: 'Response' }],
      }).catch(() => {});
      return cdp;
    } catch {
      return existingCdp;
    }
  }

  function detachCdp(tab) {
    const cdp = tab.cdp;
    tab.cdp = null;
    tab.cdpLogAttached = false;
    tab.cdpFetchAttached = false;
    if (cdp) void cdp.detach().catch(() => {});
  }

  function drainDialogWaiters(tab, value) {
    for (const waiter of tab.dialogWaiters.splice(0)) {
      try { waiter.resolve(value); } catch {}
    }
  }

  function recordDownload(tab, entry) {
    tab.downloads.push(entry);
    downloadFiles.add(entry.path);
    if (tab.downloads.length > MAX_DOWNLOADS) {
      const evicted = tab.downloads.splice(0, tab.downloads.length - MAX_DOWNLOADS);
      for (const item of evicted) {
        downloadFiles.delete(item.path);
        void rm(item.path, { force: true }).catch(() => {});
      }
    }
  }

  async function saveBoundedDownload(download, target) {
    const stream = await download.createReadStream();
    if (!stream) {
      await download.cancel().catch(() => {});
      return null;
    }
    let bytes = 0;
    let exceeded = false;
    const out = createWriteStream(target, { flags: 'wx', mode: 0o600 });
    try {
      await new Promise((resolveWrite, rejectWrite) => {
        const fail = (err) => {
          stream.destroy();
          out.destroy();
          rejectWrite(err);
        };
        stream.on('error', fail);
        out.on('error', fail);
        out.on('finish', resolveWrite);
        stream.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_DOWNLOAD_BYTES) {
            exceeded = true;
            fail(new Error('download exceeded size limit'));
            return;
          }
          if (!out.write(chunk)) {
            stream.pause();
            out.once('drain', () => stream.resume());
          }
        });
        stream.on('end', () => out.end());
      });
      return bytes;
    } catch {
      if (exceeded) await download.cancel().catch(() => {});
      await rm(target, { force: true }).catch(() => {});
      return null;
    }
  }

  function attachListeners(tab) {
    const { page } = tab;
    page.setDefaultTimeout(15000);
    const reqTimes = new WeakMap();

    page.on('console', (msg) => {
      const loc = typeof msg.location === 'function' ? msg.location() : null;
      const url = loc?.url ? clip(loc.url, 240) : '';
      const lineNumber = Number.isInteger(loc?.lineNumber) ? loc.lineNumber : undefined;
      pushRing(tab.consoleLogs, {
        level: msg.type(), text: clip(msg.text(), 500), at: Date.now(),
        ...(url ? { url } : {}),
        ...(lineNumber !== undefined ? { lineNumber } : {}),
      }, MAX_CONSOLE);
    });
    page.on('pageerror', (err) => {
      const stack = typeof err?.stack === 'string' ? clip(err.stack.split('\n').slice(0, 3).join(' | '), 360) : '';
      pushRing(tab.pageErrors, {
        message: clip(err?.message || String(err), 500), at: Date.now(),
        ...(stack ? { stack } : {}),
      }, MAX_ERRORS);
    });
    page.on('request', (req) => {
      reqTimes.set(req, Date.now());
    });
    page.on('requestfinished', async (req) => {
      const started = reqTimes.get(req) ?? Date.now();
      let status = 0, statusText = '', contentType = '';
      try {
        const res = await req.response();
        if (res) {
          status = res.status();
          statusText = clip(typeof res.statusText === 'function' ? res.statusText() : '', 80);
          const hdrs = typeof res.headers === 'function' ? res.headers() : null;
          if (hdrs && typeof hdrs['content-type'] === 'string') contentType = clip(hdrs['content-type'], 80);
        }
      } catch {}
      pushRing(tab.network, {
        method: req.method(), url: clip(req.url(), 300), resourceType: req.resourceType(),
        status, ok: status > 0 && status < 400, failed: status >= 400, durationMs: Math.max(0, Date.now() - started),
        ...(statusText ? { statusText } : {}),
        ...(contentType ? { contentType } : {}),
      }, MAX_NETWORK);
    });
    page.on('requestfailed', (req) => {
      const started = reqTimes.get(req) ?? Date.now();
      pushRing(tab.network, {
        method: req.method(), url: clip(req.url(), 300), resourceType: req.resourceType(),
        status: 0, ok: false, failed: true, errorText: clip(req.failure()?.errorText || 'failed', 120),
        durationMs: Math.max(0, Date.now() - started),
      }, MAX_NETWORK);
    });
    page.on('dialog', (dialog) => {
      tab.pendingDialog = {
        dialog,
        type: dialog.type(),
        message: clip(dialog.message(), 500),
        defaultValue: clip(dialog.defaultValue(), 300),
      };
      drainDialogWaiters(tab, tab.pendingDialog);
    });
    page.on('download', async (download) => {
      try {
        const dir = join(profile, 'downloads');
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const cleanName = safeFilename(download.suggestedFilename());
        const target = join(dir, `${Date.now()}-${randomUUID().slice(0, 8)}-${cleanName}`);
        const bytes = await saveBoundedDownload(download, target);
        if (bytes === null) return;
        recordDownload(tab, { filename: cleanName, path: target, bytes, at: Date.now() });
      } catch {}
    });
    page.on('popup', async (popup) => {
      if (tabs.size + pendingTabs >= maxPages) {
        await popup.close().catch(() => {});
        return;
      }
      pendingTabs += 1;
      let popupCdp = null;
      try {
        const initialUrl = popup.url();
        if (initialUrl && initialUrl !== 'about:blank' && !await allowedUrl(initialUrl).catch(() => false)) {
          await popup.close().catch(() => {});
          return;
        }
        popupCdp = await installRedirectGuard(popup);
        const currentUrl = popup.url();
        if (!currentUrl || currentUrl === 'about:blank') {
          await popup.waitForEvent('framenavigated', { timeout: 500 }).catch(() => {});
        }
        const url = popup.url();
        const permitted = !url || url === 'about:blank' || await allowedUrl(url).catch(() => false);
        if (!permitted) {
          if (popupCdp) await popupCdp.detach().catch(() => {});
          await popup.close().catch(() => {});
          return;
        }
        const id = `tab_${seq++}`;
        const child = createRecord(id, popup, tab.source, tab.pageId, popupCdp);
        tabs.set(id, child);
        activePageId = id;
        pushRing(recentlyOpened, { tabId: id, url: clip(url, 4096), title: clip(await popup.title().catch(() => ''), 300) }, MAX_RECENTLY_OPENED);
      } catch {
        if (popupCdp) await popupCdp.detach().catch(() => {});
        await popup.close().catch(() => {});
      } finally {
        pendingTabs = Math.max(0, pendingTabs - 1);
      }
    });
    page.on('close', () => {
      tab.pendingDialog = null;
      drainDialogWaiters(tab, null);
      detachCdp(tab);
      tabs.delete(tab.pageId);
      if (activePageId === tab.pageId) {
        const keys = [...tabs.keys()];
        activePageId = keys.length ? keys[keys.length - 1] : null;
      }
    });
  }

  function createRecord(pageId, page, source = 'agent', openerTabId = null, preattachedCdp = null) {
    const tab = {
      pageId,
      page,
      source,
      openerTabId,
      consoleLogs: [],
      pageErrors: [],
      network: [],
      downloads: [],
      pendingDialog: null,
      dialogWaiters: [],
      lastIndicator: null,
      cdp: preattachedCdp,
      cdpLogAttached: false,
      cdpFetchAttached: Boolean(preattachedCdp),
    };
    attachListeners(tab);
    watchDocument(tab);
    return tab;
  }

  if (!onContextPageHook) {
    onContextPageHook = true;
    context.on('page', () => { /* popups are handled per parent page; orphaned pages are ignored */ });
  }

  async function newTab({ pageId, url, source = 'agent' } = {}) {
    const id = pageId || `tab_${seq++}`;
    if (tabs.has(id)) return tabs.get(id);
    if (tabs.size + pendingTabs >= maxPages) throw new Error('at most eight browser tabs may be open');
    pendingTabs += 1;
    try {
      if (url !== undefined && url !== '' && url !== 'about:blank' && !await allowedUrl(url)) {
        throw new Error('public HTTPS URL required');
      }
      if (tabs.has(id)) return tabs.get(id);
      const page = await context.newPage();
      const cdp = await installRedirectGuard(page);
      const tab = createRecord(id, page, source, null, cdp);
      tabs.set(id, tab);
      activePageId = id;
      if (url && url !== 'about:blank') {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        if (page.url() !== 'about:blank' && !await allowedUrl(page.url()).catch(() => false)) {
          await page.goto('about:blank', { timeout: 5000 }).catch(() => {});
          throw new Error('public HTTPS URL required');
        }
      }
      return tab;
    } finally {
      pendingTabs = Math.max(0, pendingTabs - 1);
    }
  }

  async function ensureForCommand(command) {
    const requestedId = command.tabId || command.pageId || null;
    if (requestedId) {
      if (typeof requestedId !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(requestedId)) throw new Error('invalid page id');
      const existing = tabs.get(requestedId);
      if (existing) {
        activePageId = existing.pageId;
        return existing;
      }
      if (command.action === 'navigate') {
        return newTab({ pageId: requestedId, source: command.source === 'model' ? 'agent' : 'panel' });
      }
      throw new Error('page unavailable');
    }
    if (activePageId && tabs.has(activePageId)) return tabs.get(activePageId);
    const first = tabs.values().next().value;
    if (first) {
      activePageId = first.pageId;
      return first;
    }
    if (command.action === 'navigate') {
      return newTab({ pageId: command.source === 'model' ? `tab_${seq++}` : 'legacy', source: command.source === 'model' ? 'agent' : 'panel' });
    }
    throw new Error('page unavailable');
  }

  async function listTabs() {
    const out = [];
    for (const tab of tabs.values()) {
      if (tab.page.isClosed()) continue;
      const title = await tab.page.title().catch(() => '');
      out.push({
        tabId: tab.pageId,
        url: clip(tab.page.url(), 4096),
        title: clip(title, 300),
        active: tab.pageId === activePageId,
        source: tab.source,
        ...(tab.openerTabId ? { openerTabId: tab.openerTabId } : {}),
        ...(tab.pendingDialog ? { pendingDialog: { type: tab.pendingDialog.type, message: tab.pendingDialog.message } } : {}),
      });
    }
    return out;
  }

  function selectTab(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) throw new Error('page unavailable');
    activePageId = tab.pageId;
    return tab;
  }

  async function closeTab(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return;
    if (tab.pendingDialog) {
      try { await tab.pendingDialog.dialog.dismiss(); } catch {}
      tab.pendingDialog = null;
    }
    drainDialogWaiters(tab, null);
    detachCdp(tab);
    tabs.delete(tabId);
    await tab.page.close({ runBeforeUnload: false }).catch(() => {});
    if (activePageId === tabId) {
      const keys = [...tabs.keys()];
      activePageId = keys.length ? keys[keys.length - 1] : null;
    }
  }

  async function dispose() {
    for (const tab of [...tabs.values()]) {
      drainDialogWaiters(tab, null);
      detachCdp(tab);
    }
    tabs.clear();
    recentlyOpened = [];
    const files = [...downloadFiles];
    downloadFiles.clear();
    await Promise.allSettled(files.map((filePath) => rm(filePath, { force: true })));
  }

  function drainOpened() {
    if (!recentlyOpened.length) return [];
    const copy = [...recentlyOpened];
    recentlyOpened = [];
    return copy;
  }

  async function ensureCdp(tab) {
    if (!tab.cdp) {
      tab.cdp = await installRedirectGuard(tab.page);
      tab.cdpFetchAttached = Boolean(tab.cdp);
    } else if (!tab.cdpFetchAttached) {
      tab.cdpFetchAttached = true;
      await installRedirectGuard(tab.page, tab.cdp);
    }
    if (tab.cdp && !tab.cdpLogAttached) {
      tab.cdpLogAttached = true;
      tab.cdp.on('Log.entryAdded', (ev) => {
        const entry = ev?.entry;
        if (!entry) return;
        const level = entry.level === 'warning' ? 'warning' : entry.level === 'error' ? 'error' : String(entry.level || 'info');
        pushRing(tab.consoleLogs, {
          level,
          text: clip(entry.text || '', 500),
          source: clip(entry.source || 'browser', 40),
          ...(entry.url ? { url: clip(entry.url, 240) } : {}),
          ...(Number.isInteger(entry.lineNumber) ? { lineNumber: entry.lineNumber } : {}),
          at: Date.now(),
        }, MAX_CONSOLE);
      });
      await tab.cdp.send('Log.enable').catch(() => {});
    }
    return tab.cdp;
  }

  async function telemetry(tab) {
    const viewport = tab.page.viewportSize() || { width: 1280, height: 800 };
    let canGoBack = false, canGoForward = false;
    try {
      const cdp = await ensureCdp(tab);
      const nav = await cdp.send('Page.getNavigationHistory');
      const idx = Number.isInteger(nav?.currentIndex) ? nav.currentIndex : 0;
      const len = Array.isArray(nav?.entries) ? nav.entries.length : 1;
      canGoBack = idx > 0;
      canGoForward = idx + 1 < len;
    } catch {}
    let scroll = { scrollX: 0, scrollY: 0, maxScrollX: 0, maxScrollY: 0, scrollPercentY: 0 };
    if (!tab.pendingDialog) {
      scroll = await tab.page.evaluate(() => {
        const doc = document.documentElement;
        const maxScrollX = Math.max(0, (doc?.scrollWidth || 0) - window.innerWidth);
        const maxScrollY = Math.max(0, (doc?.scrollHeight || 0) - window.innerHeight);
        const scrollX = Math.round(window.scrollX);
        const scrollY = Math.round(window.scrollY);
        const scrollPercentY = maxScrollY > 0 ? Math.min(100, Math.round((scrollY / maxScrollY) * 100)) : 0;
        return { scrollX, scrollY, maxScrollX, maxScrollY, scrollPercentY };
      }).catch(() => scroll);
    }
    return {
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      ...scroll,
      canGoBack,
      canGoForward,
      activeTabId: tab.pageId,
      tabCount: tabs.size,
      ...(tab.document ? { document: tab.document } : {}),
      ...(tab.pendingDialog ? { pendingDialog: { type: tab.pendingDialog.type, message: tab.pendingDialog.message, defaultValue: tab.pendingDialog.defaultValue } } : {}),
    };
  }

  return {
    get activePageId() { return activePageId; },
    get size() { return tabs.size; },
    getTab(id) { return tabs.get(id) || null; },
    newTab,
    ensureForCommand,
    listTabs,
    selectTab,
    closeTab,
    dispose,
    drainOpened,
    telemetry,
    waitForDialog(tab) {
      if (tab.pendingDialog) return { promise: Promise.resolve(tab.pendingDialog), cancel: () => {} };
      let entry = null;
      const promise = new Promise((resolve) => {
        entry = { resolve };
        tab.dialogWaiters.push(entry);
      });
      const cancel = () => {
        if (!entry) return;
        const idx = tab.dialogWaiters.indexOf(entry);
        if (idx >= 0) tab.dialogWaiters.splice(idx, 1);
        entry = null;
      };
      return { promise, cancel };
    },
  };
}
