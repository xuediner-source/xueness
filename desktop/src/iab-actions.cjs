'use strict';
/**
 * One action of the model on a tab, from start to end in one request: do it, wait until the page has answered, say where
 * the tab stands and, if asked, read the page again.
 */
const { IabError, clampInt, ownerOf } = require('./iab-shared.cjs');
const { createActing } = require('./iab-acting.cjs');

/** How long nothing may change before the page counts as done. Typing often starts something only after a moment. */
const QUIET_MS = { navigate: 120, back: 120, forward: 120, reload: 120, fill: 160, type: 160, fill_form: 160, select: 160, hover: 80, scroll: 80, wait: 40, resize: 80 };
/** What is typed or chosen is often answered only after a moment of rest, so these are watched for the whole time. */
const PATIENT = new Set(['fill', 'type', 'fill_form', 'select']);
/** What a page only answers once its scripts run. */
const NEEDS_SCRIPTS = new Set(['click', 'press', 'type', 'fill', 'fill_form', 'select', 'drag', 'upload', 'hover']);
/** Between two steps of a batch. */
const QUICK_MS = 30;
const MAY_ASK_FOR_FILES = new Set(['click', 'press', 'type', 'fill', 'fill_form']);

function createActions({ state, actions, defaultViewport }) {
  const act = createActing({ actions });
  const targetOf = (command, prefix = '') => {
    const name = part => (prefix ? prefix + part[0].toUpperCase() + part.slice(1) : part);
    if (typeof command[name('ref')] === 'string') return { ref: command[name('ref')] };
    if (typeof command[name('selector')] === 'string' && command[name('selector')]) return { selector: command[name('selector')] };
    return null;
  };
  const pointOf = (command, prefix = '') => {
    const x = command[prefix ? prefix + 'X' : 'x'], y = command[prefix ? prefix + 'Y' : 'y'];
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= 10000 && y <= 10000 ? { x: Math.round(x), y: Math.round(y) } : null;
  };
  const viewOf = tab => { const held = tab.customViewport || tab.lastBounds || state.bounds || defaultViewport; return { width: held.width || defaultViewport.width, height: held.height || defaultViewport.height }; };

  async function fillForm(tab, fields, guard) {
    if (!Array.isArray(fields) || !fields.length || fields.length > 20) throw new IabError('invalid form fields', 400);
    let filled = 0;
    for (const field of fields) {
      const target = { ref: String(field.ref) };
      try {
        if (field.type === 'textbox') await act.fill(tab, target, String(field.value ?? ''), guard);
        else if (field.type === 'checkbox' || field.type === 'radio') await act.check(tab, target, field.value === true || field.value === 'true');
        else if (field.type === 'combobox') await act.choose(tab, target, [String(field.value ?? '')]);
        else throw new IabError('invalid form fields', 400);
      } catch (error) { throw Object.assign(error, { filled }); }
      filled += 1;
      if (tab.pendingDialog) break;
    }
  }

  async function perform(tab, command, signal) {
    const guard = command.source === 'model', target = targetOf(command);
    switch (command.action) {
      case 'navigate': await actions.navigateTab(tab.tabId, command.url, { timeoutMs: 20_000, source: guard ? 'agent' : 'panel', bare: true }); return null;
      case 'back': await actions.goBackTab(tab.tabId, {}); return null;
      case 'forward': await actions.goForwardTab(tab.tabId, {}); return null;
      case 'reload': await actions.reloadTab(tab.tabId, { ignoreCache: command.ignoreCache === true }); return null;
      case 'click': {
        const options = { button: ['left', 'right', 'middle'].includes(command.button) ? command.button : 'left', clickCount: clampInt(command.clickCount, 1, 1, 3), modifiers: act.modifiers(command.modifiers) };
        if (target) return act.click(tab, target, options);
        const at = pointOf(command); if (!at) throw new IabError('target required', 400);
        actions.pointAt(tab, { ...at, kind: 'click' });
        await act.press(tab, at, options); return at;
      }
      case 'hover': {
        if (target) return act.hover(tab, target);
        const at = pointOf(command); if (!at) throw new IabError('target required', 400);
        actions.pointAt(tab, at);
        await act.point(tab, at.x, at.y); return at;
      }
      case 'scroll': {
        const view = viewOf(tab), pages = typeof command.amount === 'number' ? command.amount : 0.85;
        let deltaX = Number(command.deltaX) || 0, deltaY = Number(command.deltaY) || 0;
        if (command.direction === 'down' || command.direction === 'up') deltaY = Math.round(view.height * pages) * (command.direction === 'up' ? -1 : 1);
        if (command.direction === 'right' || command.direction === 'left') deltaX = Math.round(view.width * pages) * (command.direction === 'left' ? -1 : 1);
        return act.scroll(tab, target, { deltaX, deltaY, view, intoView: command.scrollIntoView === true && Boolean(target) });
      }
      case 'drag': {
        const from = target ?? pointOf(command), to = targetOf(command, 'to') ?? pointOf(command, 'to');
        if (!from || !to) throw new IabError('target required', 400);
        return act.drag(tab, from, to, viewOf(tab));
      }
      case 'fill': {
        if (!target) throw new IabError('target required', 400);
        const at = await act.fill(tab, target, String(command.text ?? ''), guard);
        if (command.submit === true) { actions.tagAtCursor(tab, 'Enter'); await act.key(tab, 'Enter'); }
        return at;
      }
      case 'type':
        await act.type(tab, target, { text: String(command.text ?? ''), clear: command.clear === true, delayMs: command.delayMs, guard, signal });
        if (command.submit === true && !tab.pendingDialog) await act.key(tab, 'Enter');
        return null;
      case 'fill_form': await fillForm(tab, command.fields, true); return null;
      case 'select': if (!target) throw new IabError('target required', 400); return act.choose(tab, target, (Array.isArray(command.values) ? command.values : []).map(String));
      case 'press':
        if (target) {
          const at = await act.ready(tab, target, { states: ['visible', 'enabled'], hit: false });
          if (guard && at.secret) throw new IabError('credential field: ask the user to type it themselves', 403);
          actions.pointAtElement(tab, at, 'move', '');
          await actions.engineCall(tab, at.world, '(injected, el) => injected.focusNode(el)', [{ handle: at.element }]);
        }
        await act.refuseSecret(tab, guard); actions.tagAtCursor(tab, String(command.key ?? '')); await act.key(tab, String(command.key ?? '')); return null;
      case 'dialog':
        if (!tab.pendingDialog) throw new IabError('no dialog is open', 400);
        await actions.sendCdp(tab, 'Page.handleJavaScriptDialog', { accept: command.decision === 'accept', ...(typeof command.promptText === 'string' ? { promptText: command.promptText } : {}) });
        for (let i = 0; i < 20 && tab.pendingDialog; i += 1) await new Promise(done => setTimeout(done, 10));
        return null;
      case 'upload': await act.upload(tab, target, (Array.isArray(command.paths) ? command.paths : []).map(String)); return null;
      case 'resize': await actions.resizeTab(tab.tabId, { width: command.width, height: command.height }); return null;
      case 'wait': await act.wait(tab, { ...command, ...(target ?? {}) }, signal); return null;
      default: throw new IabError('invalid action', 400);
    }
  }

  /** The page as one tree, or nothing while a dialog holds it. */
  async function treeOf(tab, whole) {
    if (tab.pendingDialog) return { nodes: [], masked: [], ...viewOf(tab) };
    await actions.ensureDebugger(tab);
    return actions.readTree(tab, { whole });
  }

  async function report(tab, tree, whole = false) {
    const serialized = actions.serializeTab(tab), openedTabs = actions.drainOpened(tab);
    const [telemetry, page] = await Promise.all([actions.collectTelemetry(tab), tree ? treeOf(tab, whole).catch(() => null) : null]);
    return {
      ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry,
      ...(openedTabs.length ? { openedTabs } : {}), ...(tab.fileChooser ? { fileChooser: { multiple: tab.fileChooser.multiple } } : {}), ...(page ? { tree: page } : {}),
    };
  }

  async function actOnTab(tabId, command = {}, { signal } = {}) {
    const tab = actions.requireTab(tabId), action = String(command.action || '');
    if (tab.pendingDialog && !['dialog', 'navigate', 'back', 'forward', 'reload'].includes(action)) throw new IabError('dismiss or accept open dialog first', 409);
    tab.modelActs = command.source === 'model';
    if (tab.modelActs) { tab.step = action; tab.acting = true; tab.actedAt = Date.now(); if (tab.source === 'agent') tab.owner ??= ownerOf(command.owner); }
    if (command.source === 'model') { tab.controlMode = 'agent'; actions.emitState('tab-updated', tab); }
    actions.stageTab(tab);
    if (!['navigate', 'back', 'forward', 'reload'].includes(action)) await actions.ensureDebugger(tab);
    if (NEEDS_SCRIPTS.has(action)) await actions.awakenPage(tab);
    const before = actions.markPage(tab), files = command.source === 'model' && MAY_ASK_FOR_FILES.has(action);
    // A file window of the system would stop everything and belongs to the person; the page's wish is reported instead.
    if (files) { tab.fileChooser = null; await actions.sendCdp(tab, 'Page.setInterceptFileChooserDialog', { enabled: true }, 3000).catch(() => {}); }
    let at;
    try {
      const work = perform(tab, command, signal);
      work.catch(() => {});
      at = action === 'dialog' ? await work : await actions.untilDialog(tab, work);
      // A batch goes on at once; the last step of it waits for the page as every single action does.
      await actions.settlePage(tab, before, { quiet: command.quick === true ? QUICK_MS : QUIET_MS[action] ?? 100, patient: PATIENT.has(action) && command.quick !== true, frame: at?.world?.seq ?? 0 });
    } finally {
      if (command.source === 'model') { tab.acting = false; actions.emitState('tab-updated', tab); }
      if (files) await actions.sendCdp(tab, 'Page.setInterceptFileChooserDialog', { enabled: false }, 3000).catch(() => {});
    }
    actions.keepCursor(tab);
    const told = await report(tab, command.tree === true);
    return at && Number.isFinite(at.x) ? { ...told, at: { x: Math.round(at.x), y: Math.round(at.y) } } : told;
  }

  async function readTab(tabId, { whole = false } = {}) {
    const tab = actions.requireTab(tabId);
    return report(tab, true, whole === true);
  }

  /** Where an element is, for a picture of it. */
  async function boxOfElement(tabId, command) {
    const tab = actions.requireTab(tabId), target = targetOf(command);
    if (!target) throw new IabError('target required', 400);
    await actions.ensureDebugger(tab);
    const at = await act.ready(tab, target, { states: ['visible'], hit: false });
    const dx = at.x - at.local.x, dy = at.y - at.local.y;
    return { ok: true, tabId: tab.tabId, clip: { x: Math.max(0, Math.round(at.box.x + dx)), y: Math.max(0, Math.round(at.box.y + dy)), width: Math.max(1, Math.round(at.box.width)), height: Math.max(1, Math.round(at.box.height)), scale: 1 } };
  }

  return { actOnTab, readTab, boxOfElement };
}

module.exports = { createActions };
