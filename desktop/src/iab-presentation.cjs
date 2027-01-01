'use strict';
const fsp = require('node:fs/promises');
const { isAbsolute, relative, resolve } = require('node:path');
const { isOwnedUrl } = require('./security.cjs');
const { MAX_URL_LENGTH, IPC_CHANNELS, clip } = require('./iab-shared.cjs');
const { clampBoundsToWindow, navCanGoBack, navCanGoForward } = require('./iab-helpers.cjs');

const STAGE_MS = 20_000;
/** Rounds off the one dot of a staged tab that touches the window. */
const STAGE_RADIUS = 24;
/** Off every screen. */
const BACKSTAGE = -20_000;

function createPresentation({ state, actions, BaseWindow, getWindow, getOrigin, tabs, trackedWindows, downloadDir, trackedDownloadFiles, defaultViewport }) {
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
      ...(tab.owner ? { owner: tab.owner } : {}),
      ...(tab.step ? { step: tab.step, acting: tab.acting === true } : {}),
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
    // The model is working in it while the window is away; it comes back with the window.
    if (canShow && activeTab.stagedIn && activeTab.stagedIn === state.backstage && away(win)) return;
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
      leaveStage(activeTab);
      win.contentView?.addChildView?.(activeTab.view);
      state.attachedWindow = win;
      state.attachedView = activeTab.view;
    }
    activeTab.view.setBounds?.(clamped);
    activeTab.view.setVisible?.(true);
    activeTab.lastBounds = clamped;
  }

  /** A window that is minimized or hidden draws nothing, whatever lies in it. */
  const away = win => { try { return win.isMinimized?.() === true || win.isVisible?.() === false; } catch { return false; } };
  /** The place for it then: a window without a page of its own, far off every screen and never in the way of anything. */
  function backstage() {
    if (state.backstage && !state.backstage.isDestroyed()) return state.backstage;
    const own = new BaseWindow({ show: false, x: BACKSTAGE, y: BACKSTAGE, width: 2200, height: 1600, frame: false, focusable: false, skipTaskbar: true, hasShadow: false, resizable: false, minimizable: false, enableLargerThanScreen: true, hiddenInMissionControl: true, title: '' });
    own.setIgnoreMouseEvents?.(true);
    own.showInactive();
    state.backstage = own;
    return own;
  }
  function closeBackstage() {
    const own = state.backstage;
    state.backstage = null;
    try { if (own && !own.isDestroyed()) own.destroy(); } catch { /* already gone */ }
  }

  /**
   * A tab nobody looks at has no picture, and a page without a picture takes no clicks. While the model works in one, it lies in
   * the same window, up and left of it, and only the dot at its own lower right corner touches the window; the round corner takes
   * that dot away. A page without any part in the window counts as never drawn, and Chromium then paints it once a second, which
   * makes every click and every scroll wait. (Under the workbench page it would be seen: what is added to a window always lies
   * over its own page.) The same happens to everything in a window that is minimized or hidden, the tab in the side panel
   * included; then it lies in a window of its own off the screen until the other one is back.
   */
  function stageTab(tab) {
    if (state.disposed || !tab?.view) return;
    const main = getWindow?.();
    if (!main || main.isDestroyed?.() || typeof main.contentView?.addChildView !== 'function') return;
    const gone = typeof BaseWindow === 'function' && away(main);
    if (state.attachedView === tab.view) { if (!gone) return; detachCurrentView(); }
    clearTimeout(tab.stageTimer);
    const win = gone ? backstage() : main;
    if (tab.stagedIn !== win) {
      leaveStage(tab, win);
      const size = tab.customViewport || tab.lastBounds || state.bounds || defaultViewport;
      tab.stagedIn = win;
      placeOnStage(tab, size);
      win.contentView.addChildView(tab.view);
      tab.view.setVisible?.(true);
    }
    // Painting costs something; it ends a while after the last action.
    tab.stageTimer = setTimeout(() => leaveStage(tab), STAGE_MS);
    tab.stageTimer.unref?.();
  }
  function placeOnStage(tab, { width, height }) {
    const size = { width: Math.max(320, Math.round(width)), height: Math.max(320, Math.round(height)) }, own = tab.stagedIn === state.backstage;
    tab.view.setBorderRadius?.(own ? 0 : STAGE_RADIUS);
    // Several tabs lie a little apart, because one that is covered as a whole is not drawn either.
    const apart = own ? 8 * [...tabs.values()].filter(other => other !== tab && other.stagedIn === own).length : 0;
    tab.view.setBounds?.(own ? { x: apart, y: apart, ...size } : { x: 1 - size.width, y: 1 - size.height, ...size });
    tab.lastBounds = { x: 0, y: 0, ...size };
  }
  function leaveStage(tab, next = null) {
    clearTimeout(tab.stageTimer);
    const win = tab.stagedIn;
    if (!win) return;
    tab.stagedIn = null;
    if (state.attachedView !== tab.view && !win.isDestroyed?.() && !tab.webContents?.isDestroyed?.()) {
      try { tab.view.setVisible?.(false); tab.view.setBorderRadius?.(0); } catch { /* destroyed */ }
      try { win.contentView?.removeChildView?.(tab.view); } catch { /* already removed */ }
    }
    if (win === state.backstage && next !== win && ![...tabs.values()].some(other => other.stagedIn === win)) closeBackstage();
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
      if (state.hiddenByWindow || state.backstage) {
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
      // It must not keep the program alive once its last real window is closed.
      closeBackstage();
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

  return { isInsideDownloadDir, ensureDownloadDir, unlinkDownloadFile, serializeTab, listSerializedTabs, emitState, detachCurrentView, syncNativePresentation, stageTab, placeOnStage, leaveStage, closeBackstage, attachWindow };
}

module.exports = { createPresentation };
