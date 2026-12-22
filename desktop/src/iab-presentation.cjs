'use strict';
const fsp = require('node:fs/promises');
const { isAbsolute, relative, resolve } = require('node:path');
const { isOwnedUrl } = require('./security.cjs');
const { MAX_URL_LENGTH, IPC_CHANNELS, clip } = require('./iab-shared.cjs');
const { clampBoundsToWindow, navCanGoBack, navCanGoForward } = require('./iab-helpers.cjs');

function createPresentation({ state, actions, getWindow, getOrigin, tabs, trackedWindows, downloadDir, trackedDownloadFiles }) {
  function isInsideDownloadDir(filePath) {
    if (!downloadDir || typeof filePath !== 'string' || !filePath) return false;
    const base = resolve(downloadDir);
    const target = resolve(filePath);
    const rel = relative(base, target);
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
  }

  function ensureDownloadDir() {
    if (!downloadDir) return Promise.reject(new Error('download dir unavailable'));
    if (state.downloadDirReady) return Promise.resolve(downloadDir);
    if (!state.downloadDirPromise) {
      state.downloadDirPromise = fsp.mkdir(downloadDir, { recursive: true, mode: 0o700 })
        .then(() => { state.downloadDirReady = true; return downloadDir; })
        .finally(() => { if (!state.downloadDirReady) state.downloadDirPromise = null; });
    }
    return state.downloadDirPromise;
  }

  async function unlinkDownloadFile(filePath) {
    if (!isInsideDownloadDir(filePath)) return;
    trackedDownloadFiles.delete(filePath);
    const delays = [0, 50, 150, 400];
    for (let i = 0; i < delays.length; i += 1) {
      if (delays[i] > 0) await new Promise(r => setTimeout(r, delays[i]));
      try {
        await fsp.rm(filePath, { force: true });
        return;
      } catch (err) {
        const code = err?.code;
        if (code === 'ENOENT') return;
        if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && i < delays.length - 1) {
          continue;
        }
        return;
      }
    }
  }

  function serializeTab(tab) {
    const wc = tab.webContents;
    let url = tab.url || '';
    let title = tab.title || '';
    let isLoading = Boolean(tab.isLoading);
    let devToolsOpen = Boolean(tab.devToolsOpen);
    if (wc && !wc.isDestroyed?.()) {
      try { url = clip(wc.getURL?.() ?? url, MAX_URL_LENGTH); } catch { /* keep cached */ }
      try { title = clip(wc.getTitle?.() ?? title, 300); } catch { /* keep cached */ }
      try { if (typeof wc.isLoading === 'function') isLoading = Boolean(wc.isLoading()); } catch { /* keep cached */ }
      try { if (typeof wc.isDevToolsOpened === 'function') devToolsOpen = Boolean(wc.isDevToolsOpened()); } catch { /* keep cached */ }
    }
    tab.url = url;
    tab.title = title;
    tab.isLoading = isLoading;
    tab.devToolsOpen = devToolsOpen;
    return {
      tabId: tab.tabId,
      url,
      title,
      active: tab.tabId === state.activeTabId,
      source: tab.source,
      canGoBack: navCanGoBack(wc),
      canGoForward: navCanGoForward(wc),
      isLoading,
      controlMode: tab.controlMode,
      ...(tab.openerTabId ? { openerTabId: tab.openerTabId } : {}),
      devToolsOpen,
    };
  }

  function listSerializedTabs() {
    const out = [];
    for (const tab of tabs.values()) {
      if (tab.webContents?.isDestroyed?.()) continue;
      out.push(serializeTab(tab));
    }
    return out;
  }

  function emitState(type, changedTab = null) {
    if (state.disposed) return;
    const win = getWindow?.();
    if (!win || win.isDestroyed?.()) return;
    const wc = win.webContents;
    if (!wc || wc.isDestroyed?.()) return;
    const origin = getOrigin?.();
    if (origin && !isOwnedUrl(wc.mainFrame?.url, origin)) return;
    const payload = {
      type,
      activeTabId: state.activeTabId,
      visible: state.visible,
      bounds: state.bounds ? { ...state.bounds } : null,
      tabs: listSerializedTabs(),
      ...(changedTab ? { tab: serializeTab(changedTab) } : {}),
    };
    try { wc.send(IPC_CHANNELS.state, payload); } catch { /* renderer navigated or closed */ }
  }

  function detachCurrentView() {
    if (!state.attachedView) return;
    try { state.attachedView.setVisible?.(false); } catch { /* destroyed */ }
    if (state.attachedWindow && !state.attachedWindow.isDestroyed?.()) {
      try { state.attachedWindow.contentView?.removeChildView?.(state.attachedView); } catch { /* already removed */ }
    }
    state.attachedView = null;
  }

  function syncNativePresentation() {
    if (state.disposed) return;
    const win = getWindow?.();
    if (state.attachedWindow && (state.attachedWindow !== win || state.attachedWindow.isDestroyed?.())) {
      if (state.attachedView && !state.attachedWindow.isDestroyed?.()) {
        try { state.attachedView.setVisible?.(false); } catch { /* ignore */ }
        try { state.attachedWindow.contentView?.removeChildView?.(state.attachedView); } catch { /* ignore */ }
      }
      state.attachedWindow = null;
      state.attachedView = null;
    }
    const activeTab = state.activeTabId ? tabs.get(state.activeTabId) : null;
    const canShow = Boolean(
      state.visible
      && !state.hiddenByWindow
      && win && !win.isDestroyed?.()
      && activeTab && activeTab.view && !activeTab.webContents?.isDestroyed?.()
      && state.bounds && state.bounds.width > 0 && state.bounds.height > 0
    );
    if (!canShow) {
      detachCurrentView();
      return;
    }
    const clamped = clampBoundsToWindow(state.bounds, win);
    if (clamped.width <= 0 || clamped.height <= 0) {
      detachCurrentView();
      return;
    }
    if (state.attachedView && state.attachedView !== activeTab.view) {
      detachCurrentView();
    }
    if (state.attachedView !== activeTab.view) {
      win.contentView?.addChildView?.(activeTab.view);
      state.attachedWindow = win;
      state.attachedView = activeTab.view;
    }
    activeTab.view.setBounds?.(clamped);
    activeTab.view.setVisible?.(true);
    activeTab.lastBounds = clamped;
  }

  function attachWindow(win) {
    if (!win || win.isDestroyed?.() || trackedWindows.has(win)) return;
    trackedWindows.add(win);
    const onHide = () => {
      if (state.attachedWindow === win || win === getWindow?.()) {
        state.hiddenByWindow = true;
        detachCurrentView();
      }
    };
    const onShow = () => {
      if (state.disposed || win.isDestroyed?.()) return;
      if (state.hiddenByWindow) {
        state.hiddenByWindow = false;
        syncNativePresentation();
      }
    };
    const onClosed = () => {
      win.removeListener?.('close', onHide);
      win.removeListener?.('hide', onHide);
      win.removeListener?.('show', onShow);
      win.removeListener?.('restore', onShow);
      state.hiddenByWindow = false;
      if (state.attachedWindow === win || win === getWindow?.()) {
        const wasVisible = state.visible;
        state.visible = false;
        detachCurrentView();
        if (state.attachedWindow === win) state.attachedWindow = null;
        if (wasVisible) emitState('visibility-changed');
      }
    };
    win.on?.('close', onHide);
    win.on?.('hide', onHide);
    win.on?.('show', onShow);
    win.on?.('restore', onShow);
    win.once?.('closed', onClosed);
  }

  return { isInsideDownloadDir, ensureDownloadDir, unlinkDownloadFile, serializeTab, listSerializedTabs, emitState, detachCurrentView, syncNativePresentation, attachWindow };
}

module.exports = { createPresentation };
