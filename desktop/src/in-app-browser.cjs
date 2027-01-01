'use strict';
/**
 * Electron In-App Browser controller (Codex Desktop route).
 *
 * Manages native Electron 44 `WebContentsView` tabs inside an isolated
 * persistent session (`persist:xueness-iab`), synchronizes native bounds and
 * visibility with the workbench renderer over a narrow validated IPC bridge,
 * and exposes an authenticated loopback-only HTTP/CDP 1.3 control bridge so
 * the TypeScript `browser` plugin drives the exact same live tabs.
 *
 * All Electron constructors (`WebContentsView`, `session`, `ipcMain`) are
 * injected so tests can verify protocol, security, and lifecycle without a GUI.
 */
const { randomBytes } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { join } = require('node:path');
const { IAB_PARTITION, MAX_TABS_DEFAULT, IPC_CHANNELS, IabError } = require('./iab-shared.cjs');
const { readIabPolicy, checkQuickIabUrl, isAllowedIabUrl } = require('./iab-policy.cjs');
const { normalizeBounds, parseKeyChord } = require('./iab-helpers.cjs');
const { createPolicyCache, createDnsLookupCache } = require('./iab-cache.cjs');
const { createPresentation } = require('./iab-presentation.cjs');
const { createSession } = require('./iab-session.cjs');
const { createDebugger } = require('./iab-debugger.cjs');
const { createTabs } = require('./iab-tabs.cjs');
const { createNavigation } = require('./iab-navigation.cjs');
const { createInteraction } = require('./iab-interaction.cjs');
const { createControls } = require('./iab-controls.cjs');
const { createBridge } = require('./iab-bridge.cjs');
const { createEngine } = require('./iab-engine.cjs');
const { createSettle } = require('./iab-settle.cjs');
const { createActions } = require('./iab-actions.cjs');
const { createCursor } = require('./iab-cursor.cjs');

function createInAppBrowser({
  ipcMain = null,
  WebContentsView,
  BaseWindow = null,
  session = null,
  getWindow = () => null,
  getOrigin = () => undefined,
  dataDir = '',
  settingsDir = dataDir, // where the service saves browser-settings.json
  maxTabs = MAX_TABS_DEFAULT,
  partition = IAB_PARTITION,
  lookupImpl = lookup,
  defaultViewport = { width: 1280, height: 800 },
} = {}) {
  const token = randomBytes(32).toString('hex');
  const tabs = new Map();
  const wcToTabId = new WeakMap();
  const trackedWindows = new WeakSet();
  const policyCache = createPolicyCache(settingsDir);
  const dnsCache = createDnsLookupCache(lookupImpl);
  const cachedLookup = dnsCache.lookup;
  const downloadDir = dataDir ? join(dataDir, 'browser-profile', 'downloads') : '';
  const trackedDownloadFiles = new Set();
  const activeDownloads = new Set();
  const state = {
    downloadDirReady: false,
    downloadDirPromise: null,
    activeTabId: null,
    visible: false,
    hiddenByWindow: false,
    bounds: null,
    attachedWindow: null,
    attachedView: null,
    backstage: null,
    pendingCreates: 0,
    seq: 1,
    recentlyOpened: [],
    server: null,
    bridgeUrl: null,
    bridgeHost: null,
    sessionConfigured: false,
    iabSession: null,
    downloadListener: null,
    disposed: false,
    disposePromise: null,
  };

  const currentPolicy = opts => policyCache.get(opts);

  const registeredIpc = [];
  const actions = {};
  const context = { state, actions, ipcMain, WebContentsView, BaseWindow, session, getWindow, getOrigin, dataDir, maxTabs, partition, lookupImpl, defaultViewport, token, tabs, wcToTabId, trackedWindows, policyCache, dnsCache, cachedLookup, downloadDir, trackedDownloadFiles, activeDownloads, currentPolicy, registeredIpc };
  Object.assign(actions, createPresentation(context));
  Object.assign(actions, createSession(context));
  Object.assign(actions, createDebugger(context));
  Object.assign(actions, createTabs(context));
  Object.assign(actions, createNavigation(context));
  Object.assign(actions, createInteraction(context));
  Object.assign(actions, createControls(context));
  Object.assign(actions, createEngine(context));
  Object.assign(actions, createSettle(context));
  Object.assign(actions, createCursor(context));
  Object.assign(actions, createActions(context));
  Object.assign(actions, createBridge(context));

  function dispose() {
    if (state.disposePromise) return state.disposePromise;
    state.disposed = true;
    state.visible = false;
    state.hiddenByWindow = false;
    state.disposePromise = (async () => {
      policyCache.close();
      dnsCache.clear();
      state.recentlyOpened = [];
      for (const entry of [...activeDownloads]) {
        try { entry.item?.cancel?.(); } catch { /* ignore */ }
        if (entry.target) trackedDownloadFiles.add(entry.target);
      }
      activeDownloads.clear();
      if (ipcMain && typeof ipcMain.removeHandler === 'function') {
        for (const channel of registeredIpc.splice(0)) {
          try { ipcMain.removeHandler(channel); } catch { /* ignore */ }
        }
      }
      if (state.iabSession) {
        try { state.iabSession.webRequest?.onBeforeRequest?.(null); } catch { /* ignore */ }
        if (state.downloadListener) {
          try { state.iabSession.removeListener?.('will-download', state.downloadListener); } catch { /* ignore */ }
          state.downloadListener = null;
        }
      }
      actions.detachCurrentView();
      for (const tab of [...tabs.values()]) {
        actions.destroyTabInternal(tab);
      }
      tabs.clear();
      actions.closeBackstage();
      state.activeTabId = null;
      state.attachedWindow = null;
      state.attachedView = null;
      const toUnlink = [...trackedDownloadFiles];
      trackedDownloadFiles.clear();
      await Promise.allSettled(toUnlink.map(filePath => actions.unlinkDownloadFile(filePath)));
      if (state.server) {
        const current = state.server;
        state.server = null;
        state.bridgeUrl = null;
        state.bridgeHost = null;
        try { current.closeAllConnections?.(); } catch { /* ignore */ }
        await new Promise(done => {
          try { current.close(() => done()); }
          catch { done(); }
        });
      }
    })();
    return state.disposePromise;
  }

  return {
    get url() { return state.bridgeUrl; },
    get token() { return token; },
    get visible() { return state.visible; },
    get activeTabId() { return state.activeTabId; },
    start: actions.start,
    attachWindow: actions.attachWindow,
    dispose,
    listTabs: () => ({ ok: true, tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId, visible: state.visible }),
    createTab: actions.createTab,
    activateTab: actions.activateTab,
    closeTab: actions.closeTab,
    navigate: actions.navigateTab,
    goBack: actions.goBackTab,
    goForward: actions.goForwardTab,
    reload: actions.reloadTab,
    screenshot: actions.captureScreenshot,
    evaluate: actions.evaluateTab,
    internalEvaluate: actions.internalEvaluateTab,
    input: actions.dispatchInput,
    act: actions.actOnTab,
    read: actions.readTab,
    cdp: (tabId, method, params, timeoutMs) => actions.sendBridgeCdp(tabId, method, params, timeoutMs),
    diagnostics: actions.getDiagnostics,
    resize: actions.resizeTab,
    setBounds: actions.setBounds,
    setVisible: actions.setVisible,
    openDevTools: actions.openDevTools,
    closeDevTools: actions.closeDevTools,
    setControlMode: actions.setControlMode,
  };
}

module.exports = {
  createInAppBrowser,
  readIabPolicy,
  isAllowedIabUrl,
  checkQuickIabUrl,
  normalizeBounds,
  parseKeyChord,
  IAB_PARTITION,
  IPC_CHANNELS,
  IabError,
};
