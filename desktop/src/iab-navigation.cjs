'use strict';
const { resolve } = require('node:path');
const { URL } = require('node:url');
const { IabError, clampInt } = require('./iab-shared.cjs');
const { isAllowedIabUrl } = require('./iab-policy.cjs');
const { navCanGoBack, navCanGoForward, navGoBack, navGoForward, withTimeout } = require('./iab-helpers.cjs');

function createNavigation({ state, actions, getOrigin, lookupImpl, defaultViewport, tabs, cachedLookup, currentPolicy }) {
  async function collectTelemetry(tab) {
    const wc = tab.webContents;
    const vp = tab.customViewport || tab.lastBounds || state.bounds || defaultViewport;
    let scroll = { scrollX: 0, scrollY: 0, maxScrollX: 0, maxScrollY: 0, scrollPercentY: 0 };
    if (wc && !wc.isDestroyed?.() && !tab.pendingDialog && tab.debuggerAttached) {
      try {
        const contextId = await actions.ensureIsolatedWorld(tab);
        const evalRes = await actions.sendCdp(tab, 'Runtime.evaluate', {
          contextId,
          expression: `(() => {
            const doc = document.documentElement;
            const maxScrollX = Math.max(0, (doc?.scrollWidth || 0) - window.innerWidth);
            const maxScrollY = Math.max(0, (doc?.scrollHeight || 0) - window.innerHeight);
            const scrollX = Math.round(window.scrollX || 0);
            const scrollY = Math.round(window.scrollY || 0);
            const scrollPercentY = maxScrollY > 0 ? Math.min(100, Math.round((scrollY / maxScrollY) * 100)) : 0;
            return { scrollX, scrollY, maxScrollX, maxScrollY, scrollPercentY };
          })()`,
          returnByValue: true,
        }, 1500);
        const val = evalRes?.result?.value;
        if (val && typeof val === 'object' && Number.isFinite(val.scrollY)) scroll = val;
      } catch { /* page still loading or unavailable */ }
    }
    return {
      viewportWidth: vp.width || 1280,
      viewportHeight: vp.height || 800,
      ...scroll,
      canGoBack: navCanGoBack(wc),
      canGoForward: navCanGoForward(wc),
      activeTabId: tab.tabId,
      tabCount: tabs.size,
      ...(tab.document ? { document: tab.document } : {}),
      ...(tab.pendingDialog ? { pendingDialog: { ...tab.pendingDialog } } : {}),
    };
  }

  async function navigateTab(tabId, url, { timeoutMs = 20000, source = 'panel', skipUrlCheck = false, bare = false } = {}) {
    if (!skipUrlCheck) {
      const check = await isAllowedIabUrl(url, {
        policy: currentPolicy(),
        backendOrigin: getOrigin?.(),
        bridgeOrigin: state.bridgeUrl,
        lookupImpl: cachedLookup,
      });
      if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
    }

    let tab = tabId ? tabs.get(tabId) : (state.activeTabId ? tabs.get(state.activeTabId) : null);
    if (!tab || tab.webContents?.isDestroyed?.()) {
      const created = await actions.createTab({
        tabId: tabId || undefined,
        source: source === 'agent' ? 'agent' : 'panel',
        activate: true,
      });
      tab = tabs.get(created.tabId);
    } else {
      if (source !== 'agent' || actions.mayComeForward(tab)) state.activeTabId = tab.tabId;
      tab.controlMode = source === 'agent' ? 'agent' : 'human';
      actions.syncNativePresentation();
    }

    // A tab that never loaded anything has no page process yet, and DevTools commands to it wait for ever.
    if (!tab.webContents.getURL?.()) await withTimeout(Promise.resolve(tab.webContents.loadURL('about:blank')), 5000, 'page load timed out').catch(() => {});
    // Attach debugger best-effort before load so Network/Console diagnostics capture the initial request.
    await actions.ensureDebugger(tab).catch(() => {});
    const waiter = actions.waitForLoadSettle(tab, timeoutMs, { acceptInPage: true });
    let aborted = false;
    // The document is there long before the last picture and the last advertisement are.
    const wc = tab.webContents; let parsed;
    tab.unreachable = false;
    const readable = new Promise(done => { parsed = () => { if (!tab.unreachable) done('parsed'); }; wc.on?.('dom-ready', parsed); });
    let early = false;
    try {
      const loading = Promise.resolve(wc.loadURL(url));
      loading.catch(() => {});
      early = await withTimeout(Promise.race([loading, readable]), clampInt(timeoutMs, 20000, 1000, 45000), 'page load timed out') === 'parsed';
    } catch (err) {
      if (err?.code === 'ERR_ABORTED' || err?.errno === -3) aborted = true;
      else { waiter.cancel(); throw err; }
    } finally { wc.removeListener?.('dom-ready', parsed); }
    if (aborted || (!early && tab.webContents.isLoading?.() === true)) {
      await waiter.promise;
    } else {
      waiter.cancel();
    }
    // An action looks at the page itself when it has settled.
    if (bare) { actions.emitState('tab-updated', tab); return null; }
    const serialized = actions.serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    const openedTabs = actions.drainOpened(tab);
    actions.emitState('tab-updated', tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      tab: serialized,
      telemetry,
      ...(openedTabs.length ? { openedTabs } : {}),
    };
  }

  async function goBackTab(tabId, { timeoutMs = 15000 } = {}) {
    const tab = actions.requireTab(tabId);
    if (!navCanGoBack(tab.webContents)) throw new IabError('no earlier page', 400);
    const waiter = actions.waitForLoadSettle(tab, timeoutMs, { acceptInPage: true, startGraceMs: 150 });
    navGoBack(tab.webContents);
    await waiter.promise;
    const serialized = actions.serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    actions.emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry };
  }

  async function goForwardTab(tabId, { timeoutMs = 15000 } = {}) {
    const tab = actions.requireTab(tabId);
    if (!navCanGoForward(tab.webContents)) throw new IabError('no forward page', 400);
    const waiter = actions.waitForLoadSettle(tab, timeoutMs, { acceptInPage: true, startGraceMs: 150 });
    navGoForward(tab.webContents);
    await waiter.promise;
    const serialized = actions.serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    actions.emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry };
  }

  async function reloadTab(tabId, { ignoreCache = false, timeoutMs = 20000 } = {}) {
    const tab = actions.requireTab(tabId);
    const currentUrl = tab.webContents.getURL?.() || tab.url;
    if (currentUrl && currentUrl !== 'about:blank') {
      const check = await isAllowedIabUrl(currentUrl, {
        policy: currentPolicy(),
        backendOrigin: getOrigin?.(),
        bridgeOrigin: state.bridgeUrl,
        lookupImpl: cachedLookup,
      });
      if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
    }
    const waiter = actions.waitForLoadSettle(tab, timeoutMs, { startGraceMs: 150 });
    let usedCdp = false;
    try {
      await actions.sendCdp(tab, 'Page.reload', { ignoreCache: Boolean(ignoreCache) }, timeoutMs);
      usedCdp = true;
    } catch { /* fallback to Electron reload methods */ }
    if (!usedCdp) {
      if (ignoreCache && typeof tab.webContents.reloadIgnoringCache === 'function') {
        tab.webContents.reloadIgnoringCache();
      } else {
        tab.webContents.reload?.();
      }
    }
    await waiter.promise;
    const serialized = actions.serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    actions.emitState('tab-updated', tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      ignoreCache: Boolean(ignoreCache),
      tab: serialized,
      telemetry,
    };
  }

  return { collectTelemetry, navigateTab, goBackTab, goForwardTab, reloadTab };
}

module.exports = { createNavigation };
