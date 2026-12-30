// Read the title bar CSS tokens; expose only fixed desktop storage, project, and in-app browser actions.
const { contextBridge, ipcRenderer } = require('electron');

if (window.top === window) {
  const TAB_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
  const DEVTOOLS_MODES = new Set(['right', 'bottom', 'undocked', 'detach']);
  const cleanTabId = value => (typeof value === 'string' && TAB_ID_RE.test(value) ? value : undefined);
  const cleanUrl = value => (typeof value === 'string' && value.length <= 4096 ? value : undefined);
  const cleanBounds = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const x = Number(value.x), y = Number(value.y), width = Number(value.width), height = Number(value.height);
    if (![x, y, width, height].every(Number.isFinite)) return null;
    return { x, y, width, height };
  };
  const iabListeners = new Set();
  const handleIabState = (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    for (const listener of [...iabListeners]) {
      try { listener(payload); } catch { /* Isolate renderer listener faults. */ }
    }
  };
  let iabSubscribed = false;
  window.addEventListener('pagehide', () => {
    iabListeners.clear();
    if (iabSubscribed) {
      iabSubscribed = false;
      ipcRenderer.removeListener('xueness:iab:state', handleIabState);
    }
  }, { once: true });

  const setBounds = bounds => {
    const clean = cleanBounds(bounds);
    if (!clean) return Promise.resolve({ ok: false, error: 'invalid bounds' });
    return ipcRenderer.invoke('xueness:iab:set-bounds', clean);
  };

  const inAppBrowser = Object.freeze({
    listTabs() { return ipcRenderer.invoke('xueness:iab:list-tabs'); },
    createTab(opts) {
      const payload = {};
      if (opts && typeof opts === 'object') {
        const tabId = cleanTabId(opts.tabId);
        const url = cleanUrl(opts.url);
        if (tabId) payload.tabId = tabId;
        if (url !== undefined) payload.url = url;
        if (opts.source === 'panel' || opts.source === 'agent') payload.source = opts.source;
        if (typeof opts.activate === 'boolean') payload.activate = opts.activate;
      }
      return ipcRenderer.invoke('xueness:iab:create-tab', payload);
    },
    activateTab(tabId) {
      const id = cleanTabId(tabId);
      if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:activate-tab', id);
    },
    closeTab(tabId) {
      const id = cleanTabId(tabId);
      if (tabId !== undefined && !id) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:close-tab', id);
    },
    navigate(opts) {
      if (typeof opts === 'string') {
        const url = cleanUrl(opts);
        if (!url) return Promise.resolve({ ok: false, error: 'public HTTPS URL required' });
        return ipcRenderer.invoke('xueness:iab:navigate', { url });
      }
      if (!opts || typeof opts !== 'object') return Promise.resolve({ ok: false, error: 'invalid navigation request' });
      const url = cleanUrl(opts.url);
      if (!url) return Promise.resolve({ ok: false, error: 'public HTTPS URL required' });
      const tabId = cleanTabId(opts.tabId);
      if (opts.tabId !== undefined && !tabId) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:navigate', tabId ? { tabId, url } : { url });
    },
    goBack(tabId) {
      const id = cleanTabId(tabId);
      if (tabId !== undefined && !id) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:go-back', id);
    },
    goForward(tabId) {
      const id = cleanTabId(tabId);
      if (tabId !== undefined && !id) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:go-forward', id);
    },
    reload(opts) {
      if (typeof opts === 'string') {
        const id = cleanTabId(opts);
        if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
        return ipcRenderer.invoke('xueness:iab:reload', { tabId: id, ignoreCache: false });
      }
      const payload = { ignoreCache: Boolean(opts && typeof opts === 'object' && opts.ignoreCache === true) };
      if (opts && typeof opts === 'object' && opts.tabId !== undefined) {
        const id = cleanTabId(opts.tabId);
        if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
        payload.tabId = id;
      }
      return ipcRenderer.invoke('xueness:iab:reload', payload);
    },
    setBounds,
    syncBounds: setBounds,
    setVisible(visible, tabId) {
      const payload = { visible: Boolean(visible) };
      if (tabId !== undefined) {
        const id = cleanTabId(tabId);
        if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
        payload.tabId = id;
      }
      return ipcRenderer.invoke('xueness:iab:set-visible', payload);
    },
    openDevTools(opts) {
      if (typeof opts === 'string') {
        const id = cleanTabId(opts);
        if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
        return ipcRenderer.invoke('xueness:iab:open-devtools', { tabId: id });
      }
      const payload = {};
      if (opts && typeof opts === 'object') {
        if (opts.tabId !== undefined) {
          const id = cleanTabId(opts.tabId);
          if (!id) return Promise.resolve({ ok: false, error: 'invalid page id' });
          payload.tabId = id;
        }
        if (typeof opts.mode === 'string' && DEVTOOLS_MODES.has(opts.mode)) payload.mode = opts.mode;
      }
      return ipcRenderer.invoke('xueness:iab:open-devtools', payload);
    },
    closeDevTools(tabId) {
      const id = cleanTabId(tabId);
      if (tabId !== undefined && !id) return Promise.resolve({ ok: false, error: 'invalid page id' });
      return ipcRenderer.invoke('xueness:iab:close-devtools', id);
    },
    onStateChange(listener) {
      if (typeof listener !== 'function') return () => {};
      if (!iabSubscribed) {
        iabSubscribed = true;
        ipcRenderer.on('xueness:iab:state', handleIabState);
      }
      iabListeners.add(listener);
      return () => {
        iabListeners.delete(listener);
        if (iabListeners.size === 0 && iabSubscribed) {
          iabSubscribed = false;
          ipcRenderer.removeListener('xueness:iab:state', handleIabState);
        }
      };
    },
  });

  contextBridge.exposeInMainWorld('xuenessDesktop', Object.freeze({ inAppBrowser }));
}

if (window.top === window) {
  contextBridge.exposeInMainWorld('xuenessDesktopProjects', Object.freeze({
    openDirectory(root) { return ipcRenderer.invoke('xueness:open-project', root); },
    revealFile(root, file) { return ipcRenderer.invoke('xueness:reveal-file', root, file); },
    openFile(root, file) { return ipcRenderer.invoke('xueness:open-file', root, file); },
  }));
  // The words of a menu for text fields: what a click there does is what the keyboard shortcut does.
  contextBridge.exposeInMainWorld('xuenessDesktopEdit', Object.freeze({
    run(command) { return ipcRenderer.invoke('xueness:edit', command); },
  }));
  contextBridge.exposeInMainWorld('xuenessDesktopStorage', Object.freeze({
    getItem(key) {
      const value = ipcRenderer.sendSync('xueness:desktop-storage:get', key);
      return typeof value === 'string' ? value : null;
    },
    setItem(key, value) {
      if (ipcRenderer.sendSync('xueness:desktop-storage:set', key, value) !== true) {
        throw new Error('Desktop storage is unavailable');
      }
    },
    removeItem(key) {
      if (ipcRenderer.sendSync('xueness:desktop-storage:remove', key) !== true) {
        throw new Error('Desktop storage is unavailable');
      }
    },
  }));

  // The button that lets the person say what the computer should do; the bar itself is a window of its own.
  contextBridge.exposeInMainWorld('xuenessDesktopTalk', Object.freeze({ open() { ipcRenderer.send('xueness:talk-open'); } }));

  const hasNativeChrome = process.platform === 'win32' || process.platform === 'darwin';
  const observeTheme = () => {
    const root = document.documentElement;
    // Scheme title bar height depends on the window width (wide layout only).
    const wide = hasNativeChrome && typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 901px)') : null;
    let previous = '';
    let previousPolicy;
    let previousTrayState = '';
    let previousNotifyRequest = '';
    let previousLocale;
    let rafId = null;
    const sync = () => {
      if (hasNativeChrome) {
        const style = getComputedStyle(root);
        // A scheme may paint the wide-window title bar differently from
        // --bg-window (Claudex appearance: --xn-native-titlebar-color / -height).
        const isWide = !wide || wide.matches;
        const chromeColor = isWide ? style.getPropertyValue('--xn-native-titlebar-color').trim() : '';
        const color = /^#[0-9a-f]{6}$/i.test(chromeColor) ? chromeColor : style.getPropertyValue('--bg-window').trim();
        const symbolColor = style.getPropertyValue('--fg').trim();
        const height = isWide && style.getPropertyValue('--xn-native-titlebar-height').trim() === '44px' ? 44 : undefined;
        if (/^#[0-9a-f]{6}$/i.test(color) && /^#[0-9a-f]{6}$/i.test(symbolColor)) {
          const signature = `${color}:${symbolColor}:${height || ''}`;
          if (signature !== previous) {
            previous = signature;
            ipcRenderer.send('xueness:window-colors', height ? { color, symbolColor, height } : { color, symbolColor });
          }
        }
      }
      const policy = root.getAttribute('data-xn-desktop-enabled');
      if ((policy === 'true' || policy === 'false') && policy !== previousPolicy) {
        previousPolicy = policy;
        ipcRenderer.send('xueness:desktop-background', policy === 'true');
      }
      const trayState = root.getAttribute('data-xn-desktop-tray-state');
      if (trayState && trayState.length < 1024 && trayState !== previousTrayState) {
        try {
          const parsed = JSON.parse(trayState);
          ipcRenderer.send('xueness:desktop-tray-state', parsed);
          if ((parsed.locale === 'zh' || parsed.locale === 'en') && parsed.locale !== previousLocale) {
            previousLocale = parsed.locale;
            ipcRenderer.send('xueness:desktop-locale', parsed.locale);
          }
          previousTrayState = trayState;
        } catch { /* Ignore incomplete state mutations. */ }
      }
      // Notification requests are one-shot values published by the desktop
      // notifications bridge. Forward them only while the desktop plugin is
      // effective (`data-xn-desktop-enabled`), so a disabled plugin also stops
      // the preload side of the trigger path.
      const notifyRequest = root.getAttribute('data-xn-desktop-notify-request');
      if (notifyRequest && notifyRequest.length < 2048 && notifyRequest !== previousNotifyRequest) {
        previousNotifyRequest = notifyRequest;
        if (root.getAttribute('data-xn-desktop-enabled') === 'true') {
          try { ipcRenderer.send('xueness:desktop-notify', JSON.parse(notifyRequest)); }
          catch { /* Ignore incomplete state mutations. */ }
        }
      }
    };
    const scheduleSync = () => {
      if (rafId !== null) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          sync();
        });
      } else {
        sync();
      }
    };
    const observer = new MutationObserver(scheduleSync);
    const attributeFilter = hasNativeChrome
      ? ['class', 'style', 'data-xn-palette', 'data-xn-desktop-enabled', 'data-xn-desktop-tray-state', 'data-xn-desktop-notify-request']
      : ['data-xn-desktop-enabled', 'data-xn-desktop-tray-state', 'data-xn-desktop-notify-request'];
    observer.observe(root, { attributes: true, attributeFilter });
    wide?.addEventListener?.('change', scheduleSync);
    sync();
    const command = (_event, action) => {
      if (!action || typeof action !== 'object') return;
      if (action.kind === 'panel' && ['geodesic', 'voice'].includes(action.panel)) window.dispatchEvent(new CustomEvent('xueness:desktop-command', { detail: { kind: 'panel', panel: action.panel } }));
      else if (action.kind === 'new' || (action.kind === 'session' && typeof action.id === 'string' && /^[a-f0-9]{32}$/.test(action.id))) {
        window.dispatchEvent(new CustomEvent('xueness:desktop-command', { detail: action.kind === 'new' ? { kind: 'new' } : { kind: 'session', id: action.id } }));
      }
    };
    ipcRenderer.on('xueness:desktop-command', command);
    window.addEventListener('pagehide', () => {
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      observer.disconnect(); wide?.removeEventListener?.('change', scheduleSync);
      ipcRenderer.removeListener('xueness:desktop-command', command);
    }, { once: true });
  };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', observeTheme, { once: true });
  else observeTheme();
}
