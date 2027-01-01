'use strict';
const http = require('node:http');
const { URL } = require('node:url');
const { isOwnedUrl } = require('./security.cjs');
const { TAB_ID_RE, IPC_CHANNELS, IabError, ownerOf } = require('./iab-shared.cjs');
const { safeTokenEqual, readJsonBody, sendJson } = require('./iab-helpers.cjs');

function createBridge({ state, actions, ipcMain, getWindow, getOrigin, token, tabs, registeredIpc }) {
  // ---- Renderer IPC registration ----
  function installIpc() {
    if (!ipcMain || typeof ipcMain.handle !== 'function') return;
    const isTrustedMainFrame = event => {
      if (state.disposed) return false;
      const win = getWindow?.();
      return Boolean(
        win && !win.isDestroyed?.()
        && event?.sender === win.webContents
        && event?.senderFrame === win.webContents.mainFrame
        && isOwnedUrl(event.senderFrame?.url, getOrigin?.())
      );
    };
    const register = (channel, handler) => {
      ipcMain.handle(channel, async (event, arg) => {
        if (!isTrustedMainFrame(event)) return { ok: false, error: 'unavailable' };
        try { return await handler(arg); }
        catch (err) { return { ok: false, error: err instanceof IabError ? err.message : 'operation failed' }; }
      });
      registeredIpc.push(channel);
    };

    register(IPC_CHANNELS.listTabs, () => ({ ok: true, tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId, visible: state.visible }));
    register(IPC_CHANNELS.createTab, opts => actions.createTab(opts && typeof opts === 'object' ? { ...opts, source: opts.source === 'agent' ? 'agent' : 'panel' } : { source: 'panel' }));
    register(IPC_CHANNELS.activateTab, tabId => actions.activateTab(tabId, { controlMode: 'human' }));
    register(IPC_CHANNELS.closeTab, tabId => actions.closeTab(tabId));
    register(IPC_CHANNELS.navigate, opts => {
      if (typeof opts === 'string') return actions.navigateTab(undefined, opts, { source: 'panel' });
      if (!opts || typeof opts !== 'object') throw new IabError('invalid navigation request', 400);
      return actions.navigateTab(opts.tabId, opts.url, { source: 'panel' });
    });
    register(IPC_CHANNELS.goBack, tabId => actions.goBackTab(tabId));
    register(IPC_CHANNELS.goForward, tabId => actions.goForwardTab(tabId));
    register(IPC_CHANNELS.reload, opts => {
      if (typeof opts === 'string') return actions.reloadTab(opts, { ignoreCache: false });
      return actions.reloadTab(opts?.tabId, { ignoreCache: opts?.ignoreCache === true });
    });
    register(IPC_CHANNELS.setBounds, rect => actions.setBounds(rect));
    register(IPC_CHANNELS.setVisible, opts => {
      if (typeof opts === 'boolean') return actions.setVisible(opts);
      return actions.setVisible(opts?.visible, opts?.tabId);
    });
    register(IPC_CHANNELS.openDevTools, opts => actions.openDevTools(opts));
    register(IPC_CHANNELS.closeDevTools, tabId => actions.closeDevTools(tabId));
  }

  // ---- Loopback HTTP/CDP control bridge ----
  async function handleHttpRequest(req, res) {
    if (state.disposed) { sendJson(res, 503, { ok: false, error: 'shutting down' }); return; }
    if (req.headers.origin !== undefined) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
    const host = String(req.headers.host || '').toLowerCase();
    if (state.bridgeHost && host !== state.bridgeHost && host !== '127.0.0.1') {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ') || !safeTokenEqual(auth.slice(7), token)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    let parsedUrl;
    try { parsedUrl = new URL(req.url || '/', state.bridgeUrl || 'http://127.0.0.1'); }
    catch { sendJson(res, 400, { ok: false, error: 'invalid url' }); return; }
    const method = (req.method || 'GET').toUpperCase();
    const parts = parsedUrl.pathname.split('/').filter(Boolean);

    try {
      if (parts.length === 1 && parts[0] === 'health' && method === 'GET') {
        sendJson(res, 200, { ok: true, ready: true, engine: 'electron-iab', tabCount: tabs.size, activeTabId: state.activeTabId, visible: state.visible });
        return;
      }
      if (parts.length === 1 && parts[0] === 'tabs') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, tabs: actions.listSerializedTabs(), activeTabId: state.activeTabId, visible: state.visible });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const result = await actions.createTab({
            tabId: typeof body.tabId === 'string' ? body.tabId : undefined,
            url: typeof body.url === 'string' ? body.url : undefined,
            source: body.source === 'panel' ? 'panel' : 'agent',
            activate: body.activate !== false,
            owner: ownerOf(body.owner),
          });
          sendJson(res, 200, result);
          return;
        }
        sendJson(res, 405, { ok: false, error: 'method not allowed' });
        return;
      }
      if (parts[0] === 'tabs' && parts.length >= 2) {
        let tabId;
        try { tabId = decodeURIComponent(parts[1]); }
        catch { throw new IabError('invalid page id', 400); }
        if (!TAB_ID_RE.test(tabId)) throw new IabError('invalid page id', 400);

        if (parts.length === 2 && method === 'DELETE') {
          sendJson(res, 200, actions.closeTab(tabId));
          return;
        }
        if (parts.length === 3) {
          const op = parts[2];
          if (op === 'diagnostics' && method === 'GET') {
            const failedOnly = parsedUrl.searchParams.get('failedOnly') === 'true';
            const clear = parsedUrl.searchParams.get('clear') === 'true';
            sendJson(res, 200, actions.getDiagnostics(tabId, { failedOnly, clear }));
            return;
          }
          if (op === 'telemetry' && method === 'GET') {
            const tab = actions.requireTab(tabId);
            const serialized = actions.serializeTab(tab);
            const telemetry = await actions.collectTelemetry(tab);
            sendJson(res, 200, { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry });
            return;
          }
          if (method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method not allowed' });
            return;
          }
          const body = await readJsonBody(req);
          if (op === 'activate') {
            sendJson(res, 200, actions.activateTab(tabId, { controlMode: body.controlMode }));
            return;
          }
          if (op === 'close') {
            sendJson(res, 200, actions.closeTab(tabId));
            return;
          }
          if (op === 'navigate') {
            sendJson(res, 200, await actions.navigateTab(tabId, body.url, {
              timeoutMs: body.timeoutMs,
              source: body.source === 'panel' ? 'panel' : 'agent',
            }));
            return;
          }
          if (op === 'back') {
            sendJson(res, 200, await actions.goBackTab(tabId, { timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'forward') {
            sendJson(res, 200, await actions.goForwardTab(tabId, { timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'reload') {
            sendJson(res, 200, await actions.reloadTab(tabId, { ignoreCache: body.ignoreCache === true, timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'screenshot') {
            sendJson(res, 200, await actions.captureScreenshot(tabId, body));
            return;
          }
          if (op === 'evaluate') {
            sendJson(res, 200, await actions.evaluateTab(tabId, body));
            return;
          }
          if (op === 'internal-eval') {
            sendJson(res, 200, await actions.internalEvaluateTab(tabId, body));
            return;
          }
          if (op === 'read') {
            sendJson(res, 200, await actions.readTab(tabId, { whole: body.whole === true }));
            return;
          }
          if (op === 'box') {
            sendJson(res, 200, await actions.boxOfElement(tabId, body));
            return;
          }
          if (op === 'input' || op === 'act') {
            const ac = new AbortController();
            const onAbort = () => {
              if (!res.writableEnded) ac.abort();
            };
            req.once('aborted', onAbort);
            res.once('close', onAbort);
            try {
              sendJson(res, 200, await (op === 'act' ? actions.actOnTab : actions.dispatchInput)(tabId, body, { signal: ac.signal }));
            } finally {
              req.removeListener('aborted', onAbort);
              res.removeListener('close', onAbort);
            }
            return;
          }
          if (op === 'cdp') {
            const tab = actions.requireTab(tabId);
            const result = await actions.sendBridgeCdp(tab.tabId, body.method, body.params ?? {}, body.timeoutMs);
            sendJson(res, 200, { ok: true, tabId: tab.tabId, result });
            return;
          }
          if (op === 'diagnostics') {
            sendJson(res, 200, actions.getDiagnostics(tabId, { failedOnly: body.failedOnly === true, clear: body.clear === true }));
            return;
          }
          if (op === 'resize') {
            sendJson(res, 200, await actions.resizeTab(tabId, body));
            return;
          }
          if (op === 'control') {
            sendJson(res, 200, actions.setControlMode(tabId, body.mode));
            return;
          }
        }
      }
      sendJson(res, 404, { ok: false, error: 'not found' });
    } catch (err) {
      const status = err instanceof IabError ? err.status : 500;
      // Chromium's own code for a page that did not load says what is wrong; nothing else of an unknown error is told.
      const message = err instanceof IabError ? err.message : /^ERR_[A-Z0-9_]+$/.test(String(err?.code)) ? err.code : 'browser bridge error';
      sendJson(res, status, { ok: false, error: message, ...(Number.isInteger(err?.filled) ? { filled: err.filled } : {}) });
    }
  }

  async function start() {
    if (state.disposed) throw new IabError('in-app browser disposed', 410);
    if (state.server && state.bridgeUrl) return { url: state.bridgeUrl, token };
    installIpc();
    state.server = http.createServer((req, res) => {
      void handleHttpRequest(req, res).catch(() => sendJson(res, 500, { ok: false, error: 'internal error' }));
    });
    state.server.keepAliveTimeout = 5000;
    state.server.headersTimeout = 10000;
    state.server.requestTimeout = 35000;
    await new Promise((resolveListen, rejectListen) => {
      state.server.once('error', rejectListen);
      state.server.listen(0, '127.0.0.1', () => {
        state.server.removeListener('error', rejectListen);
        resolveListen();
      });
    });
    const addr = state.server.address();
    if (!addr || typeof addr !== 'object' || !addr.port) {
      throw new Error('Failed to bind in-app browser loopback bridge');
    }
    state.bridgeHost = `127.0.0.1:${addr.port}`;
    state.bridgeUrl = `http://${state.bridgeHost}`;
    return { url: state.bridgeUrl, token };
  }

  return { installIpc, handleHttpRequest, start };
}

module.exports = { createBridge };
