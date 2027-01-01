'use strict';
const { URL } = require('node:url');
const { MAX_CONSOLE, MAX_RECENTLY_OPENED, MAX_URL_LENGTH, TAB_ID_RE, IabError, clip, pushRing } = require('./iab-shared.cjs');
const { checkQuickIabUrl, isAllowedIabUrl } = require('./iab-policy.cjs');
const { consoleLevelFromNumber } = require('./iab-helpers.cjs');

/** So long after its last step a tab counts as being worked in. */
const WATCHED_MS = 30_000;

function createTabs({ state, actions, WebContentsView, getOrigin, maxTabs, partition, lookupImpl, defaultViewport, tabs, wcToTabId, cachedLookup, currentPolicy }) {
  function nextTabId() {
    let candidate = `tab_${state.seq++}`;
    while (tabs.has(candidate)) candidate = `tab_${state.seq++}`;
    return candidate;
  }

  function requireTab(tabId) {
    const id = tabId || state.activeTabId;
    if (!id || typeof id !== 'string' || !TAB_ID_RE.test(id)) throw new IabError('invalid page id', 400);
    const tab = tabs.get(id);
    if (!tab || tab.webContents?.isDestroyed?.()) throw new IabError('page unavailable', 404);
    return tab;
  }

  function pruneRecentlyOpened(tabId) {
    if (!state.recentlyOpened.length) return;
    state.recentlyOpened = state.recentlyOpened.filter(entry => entry.tabId !== tabId);
  }

  function destroyTabInternal(tab) {
    if (!tab) return;
    actions.clearIsolatedWorld(tab);
    tabs.delete(tab.tabId);
    pruneRecentlyOpened(tab.tabId);
    if (state.attachedView === tab.view) actions.detachCurrentView();
    actions.leaveStage(tab);
    const wc = tab.webContents;
    if (wc && !wc.isDestroyed?.()) {
      try { if (wc.debugger?.isAttached?.()) wc.debugger.detach(); } catch { /* ignore */ }
      try { if (wc.isDevToolsOpened?.()) wc.closeDevTools(); } catch { /* ignore */ }
      try { wc.close?.({ waitForBeforeUnload: false }); } catch { /* ignore */ }
      try { if (!wc.isDestroyed?.()) wc.destroy?.(); } catch { /* ignore */ }
    }
    if (state.activeTabId === tab.tabId) {
      const remaining = [...tabs.keys()];
      state.activeTabId = remaining.length ? remaining[remaining.length - 1] : null;
    }
  }

  async function createTab({ tabId, url, source = 'panel', openerTabId = null, activate = true, owner = null } = {}) {
    if (state.disposed) throw new IabError('in-app browser disposed', 410);
    if (typeof WebContentsView !== 'function') throw new IabError('WebContentsView unavailable', 500);
    actions.configureSession();
    if (tabId !== undefined && tabId !== null && tabId !== '') {
      if (typeof tabId !== 'string' || !TAB_ID_RE.test(tabId)) throw new IabError('invalid page id', 400);
      const existing = tabs.get(tabId);
      if (existing && !existing.webContents?.isDestroyed?.()) {
        if (activate) { state.activeTabId = existing.tabId; actions.syncNativePresentation(); }
        if (url && url !== 'about:blank') return actions.navigateTab(existing.tabId, url, { source });
        return { ok: true, tabId: existing.tabId, tab: actions.serializeTab(existing), tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
      }
    }
    if (tabs.size + state.pendingCreates >= maxTabs) throw new IabError('at most eight browser tabs may be open', 409);
    state.pendingCreates += 1;
    let reserved = true;
    const releaseReservation = () => {
      if (reserved) {
        reserved = false;
        state.pendingCreates = Math.max(0, state.pendingCreates - 1);
      }
    };

    let tab;
    let id;
    const normalizedSource = source === 'agent' ? 'agent' : 'panel';
    try {
      if (url !== undefined && url !== '' && url !== 'about:blank') {
        const check = await isAllowedIabUrl(url, { policy: currentPolicy(), backendOrigin: getOrigin?.(), bridgeOrigin: state.bridgeUrl, lookupImpl: cachedLookup });
        if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
      }
      if (state.disposed) throw new IabError('in-app browser disposed', 410);
      if (typeof tabId === 'string' && tabId) {
        const existingAfterWait = tabs.get(tabId);
        if (existingAfterWait && !existingAfterWait.webContents?.isDestroyed?.()) {
          releaseReservation();
          if (activate) { state.activeTabId = existingAfterWait.tabId; actions.syncNativePresentation(); }
          if (url && url !== 'about:blank') return actions.navigateTab(existingAfterWait.tabId, url, { source: normalizedSource, skipUrlCheck: true });
          return { ok: true, tabId: existingAfterWait.tabId, tab: actions.serializeTab(existingAfterWait), tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
        }
      }

      id = (typeof tabId === 'string' && tabId) ? tabId : nextTabId();
      const policy = currentPolicy();
      const initW = state.bounds?.width || policy.viewportWidth || defaultViewport.width;
      const initH = state.bounds?.height || policy.viewportHeight || defaultViewport.height;
      const view = new WebContentsView({
        webPreferences: {
          partition,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          spellcheck: false,
          webviewTag: false,
          // The model goes on working in a tab the person does not look at.
          backgroundThrottling: false,
        },
      });
      view.setBounds?.({ x: 0, y: 0, width: initW, height: initH });
      view.setVisible?.(false);

      const wc = view.webContents;
      tab = {
        tabId: id,
        view,
        webContents: wc,
        source: normalizedSource,
        controlMode: normalizedSource === 'agent' ? 'agent' : 'human',
        openerTabId: typeof openerTabId === 'string' ? openerTabId : null,
        owner: normalizedSource === 'agent' ? owner : null,
        actedAt: 0,
        url: 'about:blank',
        title: '',
        isLoading: false,
        devToolsOpen: false,
        lastBounds: { x: 0, y: 0, width: initW, height: initH },
        customViewport: null,
        debuggerAttached: false,
        debuggerListenersInstalled: false,
        cdpDomainsEnabled: false,
        isolatedContextId: null,
        isolatedWorldPromise: null,
        isolatedWorldGen: 0,
        consoleLogs: [],
        pageErrors: [],
        document: null,
        network: [],
        pendingRequests: new Map(),
        downloads: [],
        pendingDialog: null,
      };
      tabs.set(id, tab);
      releaseReservation();
      if (wc && typeof wc === 'object') wcToTabId.set(wc, id);

      const guardNav = (event, targetUrl) => {
        const check = checkQuickIabUrl(targetUrl, {
          policy: currentPolicy(),
          backendOrigin: getOrigin?.(),
          bridgeOrigin: state.bridgeUrl,
        });
        if (!check.allowed) event?.preventDefault?.();
      };
      const guardFrameNav = (event, maybeUrl) => {
        const targetUrl = typeof maybeUrl === 'string' ? maybeUrl : event?.url;
        if (targetUrl === 'about:blank' || targetUrl === 'about:srcdoc') return;
        const check = checkQuickIabUrl(targetUrl, {
          policy: currentPolicy(),
          backendOrigin: getOrigin?.(),
          bridgeOrigin: state.bridgeUrl,
        });
        if (!check.allowed) event?.preventDefault?.();
      };
      wc?.on?.('will-attach-webview', event => event?.preventDefault?.());
      wc?.on?.('will-prevent-unload', event => event?.preventDefault?.());
      wc?.on?.('will-navigate', guardNav);
      wc?.on?.('will-redirect', guardNav);
      wc?.on?.('will-frame-navigate', guardFrameNav);
      wc?.setWindowOpenHandler?.(({ url: popupUrl }) => {
        if (!state.disposed && typeof popupUrl === 'string' && popupUrl && popupUrl !== 'about:blank' && (tabs.size + state.pendingCreates) < maxTabs) {
          const opening = isAllowedIabUrl(popupUrl, {
            policy: currentPolicy(),
            backendOrigin: getOrigin?.(),
            bridgeOrigin: state.bridgeUrl,
            lookupImpl: cachedLookup,
          }).then(async check => {
            if (!check.allowed || state.disposed || (tabs.size + state.pendingCreates) >= maxTabs) return;
            const opened = await createTab({ url: popupUrl, source: tab.source, openerTabId: tab.tabId, activate: true, owner: tab.owner });
            if (opened?.ok && opened.tab) {
              pushRing(state.recentlyOpened, { opener: tab.tabId, tabId: opened.tab.tabId, url: opened.tab.url, title: opened.tab.title }, MAX_RECENTLY_OPENED);
            }
          }).catch(() => {});
          // An action that opens a tab is done when the tab is there.
          const popups = (tab.popups ??= new Set());
          popups.add(opening); void opening.finally(() => popups.delete(opening));
        }
        return { action: 'deny' };
      });

      const notify = () => actions.emitState('tab-updated', tab);
      wc?.on?.('did-start-loading', () => { tab.isLoading = true; notify(); });
      // A page that became a download, or stayed where it was, is not waited for either.
      wc?.on?.('did-stop-loading', () => { tab.isLoading = false; tab.parsed = true; notify(); });
      wc?.on?.('dom-ready', () => { tab.parsed = true; });
      wc?.on?.('did-start-navigation', (event, _nextUrl, isInPlace, isMainFrame) => {
        const sameDoc = isInPlace === true || event?.isSameDocument === true;
        const main = isMainFrame !== false && event?.isMainFrame !== false;
        if (main && !sameDoc) { tab.navigations = (tab.navigations || 0) + 1; tab.parsed = false; actions.clearIsolatedWorld(tab); }
      });
      wc?.on?.('did-navigate', (_e, nextUrl) => {
        actions.clearIsolatedWorld(tab);
        if (typeof nextUrl === 'string') tab.url = clip(nextUrl, MAX_URL_LENGTH);
        notify();
      });
      wc?.on?.('did-navigate-in-page', (_e, nextUrl) => { if (typeof nextUrl === 'string') tab.url = clip(nextUrl, MAX_URL_LENGTH); notify(); });
      wc?.on?.('page-title-updated', (_e, title) => { if (typeof title === 'string') tab.title = clip(title, 300); notify(); });
      wc?.on?.('devtools-opened', () => { tab.devToolsOpen = true; notify(); });
      wc?.on?.('devtools-closed', () => { tab.devToolsOpen = false; notify(); });
      wc?.on?.('console-message', (event, level, message) => {
        if (tab.debuggerAttached) return;
        const lvl = typeof level === 'number' ? consoleLevelFromNumber(level) : consoleLevelFromNumber(event?.level);
        const text = typeof message === 'string' ? clip(message, 500) : clip(event?.message || '', 500);
        if (text) pushRing(tab.consoleLogs, { level: lvl, text, at: Date.now() }, MAX_CONSOLE);
      });
      wc?.once?.('destroyed', () => {
        actions.clearIsolatedWorld(tab);
        if (!tabs.has(id)) return;
        tabs.delete(id);
        pruneRecentlyOpened(id);
        if (state.attachedView === view) actions.detachCurrentView();
        if (state.activeTabId === id) {
          const keys = [...tabs.keys()];
          state.activeTabId = keys.length ? keys[keys.length - 1] : null;
        }
        actions.syncNativePresentation();
        actions.emitState('tabs-changed');
      });

      if ((activate && (normalizedSource !== 'agent' || mayComeForward(tab))) || !state.activeTabId) state.activeTabId = id;
      actions.syncNativePresentation();
    } finally {
      releaseReservation();
    }

    if (url && url !== 'about:blank') {
      await actions.navigateTab(id, url, { source: normalizedSource, skipUrlCheck: true });
    }
    actions.emitState('tabs-changed', tab);

    return { ok: true, tabId: id, tab: actions.serializeTab(tab), tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
  }

  function activateTab(tabId, { controlMode } = {}) {
    const tab = requireTab(tabId);
    state.activeTabId = tab.tabId;
    if (controlMode === 'human' || controlMode === 'agent') tab.controlMode = controlMode;
    actions.syncNativePresentation();
    actions.emitState('tabs-changed', tab);
    return { ok: true, tabId: tab.tabId, tab: actions.serializeTab(tab), tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
  }

  function closeTab(tabId) {
    const id = tabId || state.activeTabId;
    if (!id) return { ok: true, tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
    if (typeof id !== 'string' || !TAB_ID_RE.test(id)) throw new IabError('invalid page id', 400);
    const tab = tabs.get(id);
    if (tab) destroyTabInternal(tab);
    actions.syncNativePresentation();
    actions.emitState('tabs-changed');
    return { ok: true, tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId };
  }

  /** The tabs that were opened from this one since it was asked last. */
  function drainOpened(tab) {
    const mine = state.recentlyOpened.filter(entry => entry.opener === tab.tabId);
    if (mine.length) state.recentlyOpened = state.recentlyOpened.filter(entry => entry.opener !== tab.tabId);
    return mine.map(({ opener: _opener, ...entry }) => entry);
  }

  /**
   * Whether a tab the model works in may come to the front of the side panel. What a conversation is doing before the eyes of
   * the person is not swapped for the work of another one in the background; the panel itself goes where the person goes.
   */
  function mayComeForward(tab) {
    const shown = state.activeTabId ? tabs.get(state.activeTabId) : null;
    return !shown || shown === tab || !state.visible || !shown.owner || shown.owner === tab.owner || Date.now() - shown.actedAt > WATCHED_MS;
  }

  return { nextTabId, requireTab, pruneRecentlyOpened, destroyTabInternal, createTab, activateTab, closeTab, drainOpened, mayComeForward };
}

module.exports = { createTabs };
