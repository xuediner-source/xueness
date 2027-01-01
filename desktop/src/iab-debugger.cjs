'use strict';
const { resolve } = require('node:path');
const { MAX_CONSOLE, MAX_ERRORS, MAX_NETWORK, MAX_PENDING_NETWORK, CDP_METHOD_RE, BLOCKED_CDP_METHODS, ALLOWED_BRIDGE_CDP_METHODS, IabError, clip, pushRing, clampInt } = require('./iab-shared.cjs');
const { formatCdpArgs, withTimeout } = require('./iab-helpers.cjs');
const { noteDocumentEvent } = require('./iab-document.cjs');

function createDebugger({ state, actions, currentPolicy }) {
  function handleCdpEvent(tab, method, params, sessionId) {
    if (!params || typeof params !== 'object') return;
    // Electron gives an empty text for the page itself; frames of other sites have a session of their own.
    const session = sessionId || undefined;
    if (method === 'Input.dragIntercepted') { tab.onDrag?.(params.data); return; }
    if (method === 'Page.fileChooserOpened') { tab.fileChooser = { backendNodeId: params.backendNodeId, multiple: params.mode === 'selectMultiple', sessionId: session }; return; }
    if (actions.noteTargetEvent?.(tab, method, params, session)) return;
    // A page that could not be loaded is replaced by one of Chromium's own, which is parsed like any other.
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) { tab.unreachable = Boolean(params.frame.unreachableUrl); actions.forgetPage?.(tab); tab.fileChooser = null; }
    noteDocumentEvent(tab, method, params, tab.pendingRequests.get(params.requestId));
    if (method === 'Runtime.consoleAPICalled') {
      const level = typeof params.type === 'string' ? params.type : 'log';
      pushRing(tab.consoleLogs, { level, text: formatCdpArgs(params.args), at: Date.now() }, MAX_CONSOLE);
    } else if (method === 'Runtime.exceptionThrown') {
      const detail = params.exceptionDetails || {};
      const message = clip(detail.exception?.description || detail.text || 'Uncaught exception', 500);
      pushRing(tab.pageErrors, { message, at: Date.now() }, MAX_ERRORS);
    } else if (method === 'Log.entryAdded' && params.entry) {
      const entry = params.entry;
      const level = typeof entry.level === 'string' ? entry.level : 'info';
      const prefix = entry.source ? `[${entry.source}] ` : '';
      pushRing(tab.consoleLogs, { level, text: clip(`${prefix}${entry.text || ''}`, 500), at: Date.now() }, MAX_CONSOLE);
    } else if (method === 'Network.requestWillBeSent' && typeof params.requestId === 'string') {
      if (tab.pendingRequests.size >= MAX_PENDING_NETWORK) {
        const oldestKey = tab.pendingRequests.keys().next().value;
        if (oldestKey !== undefined) tab.pendingRequests.delete(oldestKey);
      }
      tab.pendingRequests.set(params.requestId, {
        method: String(params.request?.method || 'GET'),
        url: clip(String(params.request?.url || ''), 300),
        resourceType: String(params.type || 'Other'),
        // Named by the document itself, not added by a script of it.
        byDocument: params.initiator?.type === 'parser' || params.initiator?.type === 'preload',
        // Fetched ahead for a page that may be opened later.
        ahead: params.request?.initialPriority === 'VeryLow',
        startedAt: Date.now(),
        status: 0,
        statusText: '',
      });
    } else if (method === 'Network.responseReceived' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      if (rec) {
        rec.status = Number(params.response?.status) || 0;
        rec.statusText = String(params.response?.statusText || '');
        if (params.type) rec.resourceType = String(params.type);
      }
    } else if (method === 'Network.loadingFinished' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      tab.pendingRequests.delete(params.requestId);
      if (rec) {
        const status = rec.status || 200;
        pushRing(tab.network, {
          method: rec.method,
          url: rec.url,
          resourceType: rec.resourceType,
          status,
          ok: status > 0 && status < 400,
          failed: status >= 400,
          ...(status >= 400 && rec.statusText ? { errorText: clip(rec.statusText, 120) } : {}),
          durationMs: Math.max(0, Date.now() - rec.startedAt),
        }, MAX_NETWORK);
      }
    } else if (method === 'Network.loadingFailed' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      tab.pendingRequests.delete(params.requestId);
      if (rec) {
        pushRing(tab.network, {
          method: rec.method,
          url: rec.url,
          resourceType: rec.resourceType,
          status: rec.status || 0,
          ok: false,
          failed: true,
          errorText: clip(params.errorText || (params.canceled ? 'canceled' : 'failed'), 120),
          durationMs: Math.max(0, Date.now() - rec.startedAt),
        }, MAX_NETWORK);
      }
    } else if (method === 'Page.javascriptDialogOpening') {
      tab.pendingDialog = {
        type: String(params.type || 'alert'),
        message: clip(String(params.message || ''), 500),
        defaultValue: clip(String(params.defaultPrompt || ''), 300),
      };
      for (const waiting of tab.dialogWaiters ?? []) waiting();
      actions.emitState('tab-updated', tab);
    } else if (method === 'Page.javascriptDialogClosed') {
      tab.pendingDialog = null;
      actions.emitState('tab-updated', tab);
    } else if (method === 'Runtime.executionContextDestroyed') {
      if (tab.isolatedContextId !== null && params.executionContextId === tab.isolatedContextId) {
        tab.isolatedContextId = null;
        tab.isolatedWorldPromise = null;
      }
    } else if (method === 'Runtime.executionContextsCleared') {
      tab.isolatedContextId = null;
      tab.isolatedWorldPromise = null;
    }
  }

  function clearIsolatedWorld(tab) {
    if (!tab) return;
    tab.isolatedWorldGen = (tab.isolatedWorldGen || 0) + 1;
    tab.isolatedContextId = null;
    tab.isolatedWorldPromise = null;
  }

  async function ensureDebugger(tab) {
    const wc = tab?.webContents;
    if (!wc || wc.isDestroyed?.()) throw new IabError('page unavailable', 404);
    const dbg = wc.debugger;
    if (!dbg) throw new IabError('debugger unavailable', 500);
    if (!tab.debuggerAttached) {
      try {
        if (!dbg.isAttached?.()) dbg.attach('1.3');
        tab.debuggerAttached = true;
      } catch (err) {
        if (dbg.isAttached?.()) tab.debuggerAttached = true;
        else throw new IabError(`debugger attach failed: ${err?.message || err}`, 500);
      }
      if (!tab.debuggerListenersInstalled) {
        tab.debuggerListenersInstalled = true;
        dbg.on?.('detach', () => {
          tab.debuggerAttached = false;
          tab.cdpDomainsEnabled = false;
          clearIsolatedWorld(tab);
        });
        dbg.on?.('message', (_event, method, params, sessionId) => {
          handleCdpEvent(tab, method, params, sessionId);
        });
      }
    }
    if (!tab.cdpDomainsEnabled) {
      tab.cdpDomainsEnabled = true;
      await Promise.allSettled([
        dbg.sendCommand('Page.enable'),
        dbg.sendCommand('Runtime.enable'),
        dbg.sendCommand('Log.enable'),
        dbg.sendCommand('Network.enable', { maxPostDataSize: 0 }),
        // Pages of the model work while the person looks elsewhere; they shall not think nobody is there.
        dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }),
      ]);
      await actions.watchFrames?.(tab);
    }
    return dbg;
  }

  async function sendCdp(tab, method, params = {}, timeoutMs = 15000, sessionId = undefined) {
    if (typeof method !== 'string' || !CDP_METHOD_RE.test(method)) {
      throw new IabError('invalid cdp method', 400);
    }
    if (BLOCKED_CDP_METHODS.has(method)) {
      throw new IabError('cdp method blocked', 403);
    }
    if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
      throw new IabError('invalid cdp params', 400);
    }
    const dbg = await ensureDebugger(tab);
    const boundedMs = clampInt(timeoutMs, 15000, 500, 30000);
    return withTimeout(sessionId ? dbg.sendCommand(method, params || {}, sessionId) : dbg.sendCommand(method, params || {}), boundedMs, 'cdp command timed out');
  }

  async function sendBridgeCdp(tabId, method, params = {}, timeoutMs) {
    if (typeof method !== 'string' || !ALLOWED_BRIDGE_CDP_METHODS.has(method)) {
      throw new IabError('cdp method not allowed', 403);
    }
    if (method === 'Runtime.evaluate' && !currentPolicy({ fresh: true }).allowEvaluate) {
      throw new IabError('evaluate disabled by browser settings', 403);
    }
    const tab = actions.requireTab(tabId);
    return sendCdp(tab, method, params, timeoutMs);
  }

  async function ensureIsolatedWorld(tab) {
    if (Number.isInteger(tab.isolatedContextId)) return tab.isolatedContextId;
    if (tab.isolatedWorldPromise) return tab.isolatedWorldPromise;
    const gen = tab.isolatedWorldGen || 0;
    const pending = (async () => {
      const tree = await sendCdp(tab, 'Page.getFrameTree', {}, 5000);
      const frameId = tree?.frameTree?.frame?.id;
      if (typeof frameId !== 'string' || !frameId) {
        throw new IabError('main frame unavailable', 500);
      }
      const created = await sendCdp(tab, 'Page.createIsolatedWorld', {
        frameId,
        worldName: 'xueness-iab-isolated',
        grantUniveralAccess: false,
      }, 5000);
      const contextId = created?.executionContextId;
      if (!Number.isInteger(contextId)) {
        throw new IabError('isolated world unavailable', 500);
      }
      if ((tab.isolatedWorldGen || 0) === gen) {
        tab.isolatedContextId = contextId;
      }
      return contextId;
    })();
    tab.isolatedWorldPromise = pending;
    try {
      return await pending;
    } finally {
      if (tab.isolatedWorldPromise === pending) tab.isolatedWorldPromise = null;
    }
  }

  function waitForLoadSettle(tab, timeoutMs = 20000, { acceptInPage = false, startGraceMs = 0 } = {}) {
    const wc = tab.webContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.once !== 'function') {
      return { promise: Promise.resolve(), cancel: () => {} };
    }
    const boundedMs = clampInt(timeoutMs, 20000, 500, 45000);
    let settled = false;
    let resolveWait;
    let timer;
    let graceTimer;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      wc.removeListener?.('did-start-loading', onStart);
      wc.removeListener?.('dom-ready', done);
      wc.removeListener?.('did-finish-load', done);
      wc.removeListener?.('did-stop-loading', done);
      if (acceptInPage) wc.removeListener?.('did-navigate-in-page', done);
      wc.removeListener?.('did-fail-load', onFail);
      wc.removeListener?.('destroyed', done);
      resolveWait();
    };
    const onStart = () => { clearTimeout(graceTimer); };
    const onFail = (_e, errorCode) => {
      if (errorCode === -3) return; // Ignore ERR_ABORTED from redirect/SPA replace.
      done();
    };
    const promise = new Promise(r => {
      resolveWait = r;
      timer = setTimeout(done, boundedMs);
      if (startGraceMs > 0) {
        graceTimer = setTimeout(() => {
          if (wc.isLoading?.() !== true) done();
        }, startGraceMs);
      }
      wc.once('did-start-loading', onStart);
      wc.once('dom-ready', done);
      wc.once('did-finish-load', done);
      wc.once('did-stop-loading', done);
      if (acceptInPage) wc.once('did-navigate-in-page', done);
      wc.on?.('did-fail-load', onFail);
      wc.once('destroyed', done);
    });
    return { promise, cancel: done };
  }

  return { handleCdpEvent, clearIsolatedWorld, ensureDebugger, sendCdp, sendBridgeCdp, ensureIsolatedWorld, waitForLoadSettle };
}

module.exports = { createDebugger };
