'use strict';
const { TAB_ID_RE, DEVTOOLS_MODES, IabError } = require('./iab-shared.cjs');
const { normalizeBounds } = require('./iab-helpers.cjs');

function createControls({ state, actions, tabs }) {
  function getDiagnostics(tabId, { failedOnly = false, clear = false } = {}) {
    const tab = actions.requireTab(tabId);
    const consoleLogs = failedOnly
      ? tab.consoleLogs.filter(entry => entry.level === 'error' || entry.level === 'warning')
      : [...tab.consoleLogs];
    const pageErrors = [...tab.pageErrors];
    const network = failedOnly ? tab.network.filter(entry => entry.failed) : [...tab.network];
    const downloads = [...tab.downloads];
    if (clear) {
      tab.consoleLogs.length = 0;
      tab.pageErrors.length = 0;
      tab.network.length = 0;
    }
    const serialized = actions.serializeTab(tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      consoleLogs,
      pageErrors,
      network,
      downloads,
    };
  }

  async function resizeTab(tabId, body = {}) {
    const tab = actions.requireTab(tabId);
    if (body.clear === true) {
      tab.customViewport = null;
      await actions.sendCdp(tab, 'Emulation.clearDeviceMetricsOverride', {}).catch(() => {});
    } else {
      const width = Math.trunc(Number(body.width));
      const height = Math.trunc(Number(body.height));
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || width > 3840 || height < 320 || height > 2160) {
        throw new IabError('viewport must be 320..3840 by 320..2160', 400);
      }
      tab.customViewport = { width, height };
      await actions.sendCdp(tab, 'Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 500,
      }).catch(() => {});
      if (tab.stagedIn) actions.placeOnStage(tab, { width, height });
      else if (!state.visible) tab.view.setBounds?.({ x: 0, y: 0, width, height });
    }
    const telemetry = await actions.collectTelemetry(tab);
    return { ok: true, tabId: tab.tabId, telemetry };
  }

  function setBounds(nextBounds) {
    const normalized = normalizeBounds(nextBounds);
    if (!normalized) return { ok: false, error: 'invalid bounds' };
    state.bounds = normalized;
    actions.syncNativePresentation();
    return { ok: true, bounds: { ...state.bounds } };
  }

  function setVisible(nextVisible, tabId) {
    if (typeof nextVisible !== 'boolean') return { ok: false, error: 'invalid visibility' };
    if (typeof tabId === 'string' && tabId) {
      if (!TAB_ID_RE.test(tabId) || !tabs.has(tabId)) return { ok: false, error: 'page unavailable' };
      state.activeTabId = tabId;
    }
    state.visible = nextVisible;
    actions.syncNativePresentation();
    actions.emitState('visibility-changed');
    return { ok: true, visible: state.visible, activeTabId: state.activeTabId };
  }

  function openDevTools(opts) {
    const tabId = typeof opts === 'string' ? opts : opts?.tabId;
    const mode = typeof opts === 'object' && DEVTOOLS_MODES.has(opts?.mode) ? opts.mode : 'detach';
    const tab = actions.requireTab(tabId);
    tab.webContents.openDevTools?.({ mode });
    tab.devToolsOpen = true;
    actions.emitState('tab-updated', tab);
    return { ok: true, open: true };
  }

  function closeDevTools(tabId) {
    const tab = actions.requireTab(tabId);
    tab.webContents.closeDevTools?.();
    tab.devToolsOpen = false;
    actions.emitState('tab-updated', tab);
    return { ok: true, open: false };
  }

  function setControlMode(tabId, mode) {
    if (mode !== 'human' && mode !== 'agent') throw new IabError('invalid control mode', 400);
    const tab = actions.requireTab(tabId);
    tab.controlMode = mode;
    if (mode === 'human') actions.dropCursor(tab);
    actions.emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, tab: actions.serializeTab(tab) };
  }

  return { getDiagnostics, resizeTab, setBounds, setVisible, openDevTools, closeDevTools, setControlMode };
}

module.exports = { createControls };
