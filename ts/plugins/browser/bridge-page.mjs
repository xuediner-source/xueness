// Page-level helpers for the trusted browser worker (bridge.mjs). Never evaluates
// model-provided script unless policy `allowEvaluate` is explicitly opted in.
import { captureAnnotatedScreenshot, captureLiveFrame, inspectPageContent, runDiagnostics } from './bridge-inspect.mjs';

export const SNAPSHOT_MAX_NODES = 200;
export const SNAPSHOT_MAX_DEPTH = 24;
export const SNAPSHOT_MAX_NAME = 120;
export const SNAPSHOT_MAX_VALUE = 200;
export const SNAPSHOT_SCAN = 5000;
export const SNAPSHOT_REF = /^(?:f\d+)?e\d+$/;
const SNAPSHOT_ROLE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const FIND_MAX_MATCHES = 20;
const MAX_FORM_FIELDS = 20;
export const MAX_WAIT_SECONDS = 20;
export const ACTION_TIMEOUT_MS = 5000;

const INTERACTIVE = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem']);
const CONTEXT = new Set(['heading', 'dialog', 'alertdialog', 'alert']);
const VALUE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
export const SENSITIVE_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(?:-month|-year)?)(?:\s|$)/i;
export const KEY = /^(?:(?:Control|Shift|Alt|Meta)\+){0,3}(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2])|Enter|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Space)$/;

function clip(value, limit) {
  if (typeof value !== 'string' || !value) return '';
  const text = (value.length > 2000 ? value.slice(0, 2000) : value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) : text;
}

function childrenOf(node, role) {
  if (Array.isArray(node.children)) return node.children;
  return role && role !== 'text' && !VALUE_ROLES.has(role) && typeof node.text === 'string' && node.text.trim() ? [node.text] : [];
}

function walkFind(input, ref) {
  const stack = Array.isArray(input) ? [...input] : [];
  let walked = 0;
  while (stack.length && walked++ < SNAPSHOT_SCAN) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    if (node.ref === ref) return node;
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return null;
}

export function limitAccessibilityTree(input, { interactive = false, root, masked = new Set(), maxNodes = SNAPSHOT_MAX_NODES } = {}) {
  const nodes = [];
  let nodeCount = 0, totalNodes = 0, walked = 0, truncated = false;
  let source = input;
  if (root !== undefined) {
    const found = walkFind(input, root);
    if (!found) return { nodes, nodeCount, totalNodes, truncated: false, rootMissing: true };
    source = [found];
  }
  const stack = [];
  if (!Array.isArray(source)) truncated = true;
  else for (let index = source.length - 1; index >= 0; index -= 1) stack.push([source[index], 0, nodes]);
  while (stack.length) {
    if (walked >= SNAPSHOT_SCAN) { truncated = true; break; }
    const [raw, depth, bucket] = stack.pop();
    walked += 1;
    let node = raw;
    if (typeof raw === 'string') {
      if (!raw.trim() || interactive) continue;
      node = { role: 'text', name: raw };
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const role = typeof node.role === 'string' && SNAPSHOT_ROLE.test(node.role) ? node.role : '';
    const name = clip(node.name || (role === 'text' ? node.text : ''), SNAPSHOT_MAX_NAME);
    const ref = typeof node.ref === 'string' && SNAPSHOT_REF.test(node.ref) ? node.ref : '';
    const children = childrenOf(node, role);
    const redundantWrapper = (role === 'generic' || role === 'none' || role === 'presentation')
      && !name && !ref && node.disabled !== true && node.checked === undefined && node.selected !== true && node.expanded === undefined;
    const skipped = !role || (role === 'text' && !name) || redundantWrapper || (interactive && !INTERACTIVE.has(role) && !CONTEXT.has(role));
    if (skipped) {
      if (children.length && depth < SNAPSHOT_MAX_DEPTH) for (let index = children.length - 1; index >= 0; index -= 1) stack.push([children[index], depth, bucket]);
      else if (children.length) truncated = true;
      continue;
    }
    totalNodes += 1;
    const emit = bucket && depth <= SNAPSHOT_MAX_DEPTH && nodeCount < maxNodes;
    let childBucket = null;
    if (!emit) truncated = true;
    else {
      const slim = { role };
      if (name) slim.name = name;
      if (ref) slim.ref = ref;
      if (node.disabled === true) slim.disabled = true;
      if (node.checked === true || node.checked === 'mixed') slim.checked = node.checked;
      if (node.selected === true) slim.selected = true;
      if (node.expanded === true || node.expanded === false) slim.expanded = node.expanded;
      if (Number.isInteger(node.level) && node.level >= 1 && node.level <= 9) slim.level = node.level;
      if (VALUE_ROLES.has(role) && typeof node.text === 'string' && node.text) {
        if (!ref || masked.has(ref)) slim.masked = true;
        else slim.value = clip(node.text, SNAPSHOT_MAX_VALUE);
      }
      if (role === 'link' && typeof node.url === 'string' && /^https?:\/\//i.test(node.url)) slim.url = node.url.slice(0, 300);
      slim._children = [];
      bucket.push(slim);
      nodeCount += 1;
      childBucket = slim._children;
    }
    if (depth >= SNAPSHOT_MAX_DEPTH) { if (children.length) truncated = true; continue; }
    const next = emit ? childBucket : null;
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push([children[index], depth + 1, next]);
  }
  const attach = (list) => { for (const item of list) { const kids = item._children; delete item._children; if (kids && kids.length) { item.children = kids; attach(kids); } } };
  attach(nodes);
  return { nodes, nodeCount, totalNodes, truncated };
}

function valueRefs(input) {
  const refs = [];
  const stack = Array.isArray(input) ? [...input] : [];
  let walked = 0;
  while (stack.length && walked++ < SNAPSHOT_SCAN && refs.length < 80) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    if (VALUE_ROLES.has(node.role) && typeof node.text === 'string' && node.text && typeof node.ref === 'string' && SNAPSHOT_REF.test(node.ref)) refs.push(node.ref);
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return refs;
}

function checkFrameFocusScript(patternSource) {
  const pattern = new RegExp(patternSource, 'i');
  let el = document.activeElement;
  let depth = 0;
  while (el && depth++ < 16) {
    if (el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
      continue;
    }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      try {
        if (el.contentDocument && el.contentDocument.activeElement) {
          el = el.contentDocument.activeElement;
          continue;
        }
      } catch {
        return { sensitive: false, crossOriginFrame: true };
      }
      break;
    }
    break;
  }
  if (!el || el === document.body || el === document.documentElement) {
    return { sensitive: false, crossOriginFrame: false };
  }
  const target = el.tagName === 'LABEL' && el.control ? el.control : el;
  const type = String((target?.getAttribute && target.getAttribute('type')) || target?.type || '').toLowerCase();
  const autocomplete = String((target?.getAttribute && target.getAttribute('autocomplete')) || '');
  return { sensitive: type === 'password' || pattern.test(autocomplete), crossOriginFrame: false };
}

export async function isSensitive(locator) {
  try {
    if (typeof locator.evaluate === 'function') {
      return await locator.evaluate((el, patternSource) => {
        const pattern = new RegExp(patternSource, 'i');
        const target = el?.tagName === 'LABEL' && el.control ? el.control : el;
        const t = String((target?.getAttribute && target.getAttribute('type')) || target?.type || '').toLowerCase();
        const ac = String((target?.getAttribute && target.getAttribute('autocomplete')) || '');
        return t === 'password' || pattern.test(ac);
      }, SENSITIVE_AUTOCOMPLETE.source, { timeout: 2000 });
    }
    const [type, autocomplete] = await Promise.all([
      locator.getAttribute('type', { timeout: 2000 }),
      locator.getAttribute('autocomplete', { timeout: 2000 }),
    ]);
    return String(type ?? '').toLowerCase() === 'password' || SENSITIVE_AUTOCOMPLETE.test(autocomplete ?? '');
  } catch { return true; }
}

export async function isFocusedSensitive(page) {
  try {
    if (typeof page.evaluate !== 'function') {
      if (typeof page.locator === 'function') {
        const focused = page.locator(':focus').first();
        if (await focused.count().catch(() => 0) > 0) return await isSensitive(focused);
      }
      return false;
    }
    const main = await page.evaluate(checkFrameFocusScript, SENSITIVE_AUTOCOMPLETE.source);
    if (main?.sensitive) return true;
    if (main?.crossOriginFrame && typeof page.frames === 'function') {
      const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
      for (const frame of page.frames()) {
        if (frame === mainFrame) continue;
        try {
          const child = await frame.evaluate(checkFrameFocusScript, SENSITIVE_AUTOCOMPLETE.source);
          if (child?.sensitive) return true;
        } catch {
          return true;
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}

export async function pageSnapshot(page, options = {}) {
  const raw = await page.ariaSnapshotJSON({ mode: 'ai', timeout: 15000 });
  const refs = valueRefs(raw);
  const masked = new Set();
  const BATCH = 16;
  for (let i = 0; i < refs.length; i += BATCH) {
    const slice = refs.slice(i, i + BATCH);
    const results = await Promise.all(slice.map((ref) => isSensitive(page.locator('aria-ref=' + ref))));
    for (let j = 0; j < slice.length; j += 1) {
      if (results[j]) masked.add(slice[j]);
    }
  }
  return limitAccessibilityTree(raw, { ...options, masked });
}

export function findMatches(input, query, { max = FIND_MAX_MATCHES } = {}) {
  const needle = query.toLowerCase();
  const matches = [];
  let total = 0, walked = 0, truncated = false;
  const stack = [];
  if (Array.isArray(input)) for (let index = input.length - 1; index >= 0; index -= 1) stack.push([input[index], []]);
  while (stack.length) {
    if (walked++ >= SNAPSHOT_SCAN) { truncated = true; break; }
    const [raw, path] = stack.pop();
    const node = typeof raw === 'string' ? { role: 'text', name: raw } : raw;
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const role = typeof node.role === 'string' && SNAPSHOT_ROLE.test(node.role) ? node.role : '';
    const name = clip(node.name || (role === 'text' ? node.text : ''), SNAPSHOT_MAX_NAME);
    const ref = typeof node.ref === 'string' && SNAPSHOT_REF.test(node.ref) ? node.ref : '';
    if (role && name && name.toLowerCase().includes(needle)) {
      total += 1;
      if (matches.length < max) matches.push({ path: path.slice(-3), role, name, ...(ref ? { ref } : {}) });
    }
    const label = role && role !== 'generic' && role !== 'text' ? (name ? `${role} "${name.slice(0, 60)}"` : role) : '';
    const children = childrenOf(node, role);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push([children[index], label ? [...path, label + (ref ? ` [ref=${ref}]` : '')] : path]);
  }
  return { matches, total, truncated: truncated || total > matches.length };
}

export function targetOf(page, command, prefix = '') {
  const refKey = prefix ? `${prefix}Ref` : 'ref';
  const selKey = prefix ? `${prefix}Selector` : 'selector';
  if (command[refKey] !== undefined) {
    if (typeof command[refKey] !== 'string' || !SNAPSHOT_REF.test(command[refKey])) throw new Error('invalid ref');
    return page.locator('aria-ref=' + command[refKey]);
  }
  if (typeof command[selKey] === 'string' && command[selKey]) return page.locator(command[selKey]).first();
  throw new Error('target required');
}

export function actionReason(error) {
  const message = error instanceof Error ? error.message : '';
  if (/intercepts pointer events/i.test(message)) return 'target is covered by another element; dismiss it and take a new snapshot';
  if (/did not find some options/i.test(message)) return 'option not found';
  if (/not a checkbox or radio|not a <select>|not an <input>|does not have a role allowing/i.test(message)) return 'action does not fit this element';
  if (/element is not visible|element is hidden|outside of the viewport/i.test(message)) return 'target is not visible';
  if (/element is not enabled|element is disabled/i.test(message)) return 'target is disabled';
  if (/resolved to 0 elements|No node found|Unable to find|aria-ref.*not found/i.test(message)) return 'ref not found; take a new snapshot';
  if (error instanceof Error && error.name === 'TimeoutError') return /aria-ref=/.test(message) && !/locator resolved to/.test(message) ? 'ref not found; take a new snapshot' : 'action timed out';
  return null;
}
export const ACTION_REASONS = new Set(['target is covered by another element; dismiss it and take a new snapshot', 'target is not visible', 'target is disabled',
  'ref not found; take a new snapshot', 'option not found', 'action does not fit this element', 'action timed out']);

export async function settled(tab, tabs, run, { quietMs = 500, maxMs = 3000 } = {}) {
  const { page } = tab;
  const inflight = new Set();
  let navigated = false;
  const onRequest = (request) => inflight.add(request);
  const onDone = (request) => inflight.delete(request);
  const onNavigated = (frame) => { if (frame === page.mainFrame()) navigated = true; };
  page.on('request', onRequest); page.on('requestfinished', onDone); page.on('requestfailed', onDone); page.on('framenavigated', onNavigated);
  const dialogWait = tabs.waitForDialog(tab);
  const dialogPromise = typeof dialogWait?.then === 'function' ? dialogWait : dialogWait.promise;
  const cancelDialogWait = typeof dialogWait?.cancel === 'function' ? dialogWait.cancel : () => {};
  try {
    const runPromise = Promise.resolve().then(run);
    // Avoid unhandled rejection if a JS dialog pauses Playwright's call and returns early.
    runPromise.catch(() => {});
    const outcome = await Promise.race([
      runPromise.then((value) => ({ kind: 'value', value })),
      dialogPromise.then((dialog) => (dialog ? { kind: 'dialog', dialog } : { kind: 'closed' })),
    ]);
    cancelDialogWait();
    if (outcome.kind === 'dialog' || tab.pendingDialog) return { dialogOpened: true };
    if (outcome.kind === 'closed') return undefined;
    let loaded = false;
    const deadline = Date.now() + maxMs;
    let quietSince = inflight.size ? 0 : Date.now();
    while (Date.now() < deadline && !tab.pendingDialog) {
      if (navigated && !loaded) { loaded = true; await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {}); }
      if (inflight.size === 0) { quietSince ||= Date.now(); if (Date.now() - quietSince >= quietMs) break; }
      else quietSince = 0;
      await page.waitForTimeout(100);
    }
    return outcome.value;
  } finally {
    cancelDialogWait();
    page.off('request', onRequest); page.off('requestfinished', onDone); page.off('requestfailed', onDone); page.off('framenavigated', onNavigated);
  }
}

export async function fillField(locator, text, guard = true) {
  if (guard && await isSensitive(locator)) throw new Error('credential field: ask the user to type it themselves');
  await locator.fill(text, { timeout: ACTION_TIMEOUT_MS });
}

export async function fillForm(page, fields) {
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > MAX_FORM_FIELDS) throw new Error('invalid form fields');
  let done = 0;
  for (const field of fields) {
    const locator = targetOf(page, { ref: field.ref });
    try {
      if (field.type === 'textbox') await fillField(locator, String(field.value));
      else if (field.type === 'checkbox' || field.type === 'radio') await locator.setChecked(field.value === 'true', { timeout: ACTION_TIMEOUT_MS });
      else if (field.type === 'combobox') await locator.selectOption(String(field.value), { timeout: ACTION_TIMEOUT_MS });
      else throw new Error('invalid form fields');
    } catch (error) {
      error.filled = done;
      throw error;
    }
    done += 1;
  }
  return done;
}

export async function pressKey(page, key, locator) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('invalid key');
  const name = key.replace(/(^|\+)Space$/, '$1 ');
  if (locator) await locator.press(name, { timeout: ACTION_TIMEOUT_MS });
  else await page.keyboard.press(name);
}

export async function waitFor(page, command) {
  const seconds = Number.isFinite(command.seconds) ? Math.min(Math.max(command.seconds, 0.1), MAX_WAIT_SECONDS) : null;
  const timeout = (seconds ?? 10) * 1000;
  if (typeof command.text === 'string' && command.text) await page.getByText(command.text).first().waitFor({ state: 'visible', timeout });
  else if (typeof command.textGone === 'string' && command.textGone) await page.getByText(command.textGone).first().waitFor({ state: 'hidden', timeout });
  else if (command.ref !== undefined || command.selector !== undefined) {
    const state = command.state === 'hidden' ? 'hidden' : 'visible';
    await targetOf(page, command).waitFor({ state, timeout });
  } else if (typeof command.url === 'string' && command.url) {
    await page.waitForURL((u) => u.href.includes(command.url), { timeout });
  } else if (seconds !== null) await page.waitForTimeout(seconds * 1000);
  else throw new Error('wait needs text, textGone, target, url or seconds');
}

export const CHANGES = new Set(['navigate', 'back', 'forward', 'reload', 'click', 'hover', 'scroll', 'drag', 'fill', 'type', 'fill_form', 'select', 'press', 'dialog', 'upload', 'resize', 'wait']);
const ALL_ACTIONS = new Set(['navigate', 'refresh', 'reload', 'inspect', 'snapshot', 'click', 'hover', 'scroll', 'drag', 'fill', 'type',
  'screenshot', 'close', 'fill_form', 'select', 'press', 'back', 'forward', 'wait', 'find', 'tabs', 'dialog', 'upload', 'resize', 'diagnostics', 'evaluate', 'frame', 'interact']);

async function recordIndicator(tab, locator, point, type, label) {
  try {
    let x = point?.x, y = point?.y;
    if ((x === undefined || y === undefined) && locator) {
      const box = await locator.boundingBox({ timeout: 1000 }).catch(() => null);
      if (box) { x = Math.round(box.x + box.width / 2); y = Math.round(box.y + box.height / 2); }
    }
    if (Number.isFinite(x) && Number.isFinite(y)) {
      tab.lastIndicator = { x, y, type, label: clip(label || '', 40), at: Date.now() };
    }
  } catch {}
}

async function resolvePoint(page, command, prefix = '') {
  const xKey = prefix ? `${prefix}X` : 'x', yKey = prefix ? `${prefix}Y` : 'y';
  if (command[`${prefix}Ref`] !== undefined || command[`${prefix}Selector`] !== undefined || (!prefix && (command.ref !== undefined || command.selector !== undefined))) {
    const loc = targetOf(page, command, prefix);
    await loc.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS }).catch(() => {});
    const box = await loc.boundingBox({ timeout: ACTION_TIMEOUT_MS });
    if (!box) throw new Error('target is not visible');
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), locator: loc };
  }
  if (Number.isFinite(command[xKey]) && Number.isFinite(command[yKey])) return { x: Math.round(command[xKey]), y: Math.round(command[yKey]), locator: null };
  throw new Error('target required');
}

export function createActor({ tabs, allowedUrl, allowEvaluate = false }) {
  async function assertPageAllowed(page) {
    const currentUrl = page.url();
    if (currentUrl && currentUrl !== 'about:blank' && !await allowedUrl(currentUrl).catch(() => false)) {
      await page.goto('about:blank', { timeout: 5000 }).catch(() => {});
      throw new Error('public HTTPS URL required');
    }
    return currentUrl;
  }
  return async function act(command) {
    if (!command || !ALL_ACTIONS.has(command.action)) throw new Error('invalid action');
    const action = command.action;
    if (action === 'tabs') {
      const op = command.op || 'list';
      if (op === 'list') return { ok: true, tabs: await tabs.listTabs(), activeTabId: tabs.activePageId };
      if (op === 'new') {
        const created = await tabs.newTab({ url: command.url || undefined, source: command.source === 'model' ? 'agent' : 'panel' });
        return { ok: true, tabId: created.pageId, tabs: await tabs.listTabs(), activeTabId: tabs.activePageId };
      }
      if (op === 'select') {
        const selected = tabs.selectTab(command.tabId);
        return { ok: true, tabId: selected.pageId, url: selected.page.url().slice(0, 4096), title: (await selected.page.title().catch(() => '')).slice(0, 500), tabs: await tabs.listTabs(), activeTabId: tabs.activePageId };
      }
      if (op === 'close') {
        await tabs.closeTab(command.tabId || tabs.activePageId);
        return { ok: true, tabs: await tabs.listTabs(), activeTabId: tabs.activePageId };
      }
      throw new Error('invalid action');
    }
    if (action === 'close') {
      await tabs.closeTab(command.tabId || command.pageId || 'legacy');
      return { ok: true };
    }
    if (action === 'navigate' && !await allowedUrl(command.url)) throw new Error('public HTTPS URL required');
    const tab = await tabs.ensureForCommand(command);
    const { page } = tab;
    try {
      if (action === 'navigate') {
        if (!await allowedUrl(command.url)) throw new Error('public HTTPS URL required');
        await settled(tab, tabs, () => page.goto(command.url, { waitUntil: 'domcontentloaded', timeout: 20000 }));
      } else if (!/^https?:\/\//.test(page.url()) && page.url() !== 'about:blank') {
        throw new Error('navigate to a public HTTPS page first');
      } else if (action === 'refresh' || action === 'reload') {
        if (page.url() !== 'about:blank' && !await allowedUrl(page.url())) throw new Error('public HTTPS URL required');
        await settled(tab, tabs, async () => {
          if (command.ignoreCache === true) {
            try {
              tab.cdp ||= await page.context().newCDPSession(page);
              const loaded = page.waitForEvent('domcontentloaded', { timeout: 20000 }).catch(() => {});
              await tab.cdp.send('Page.reload', { ignoreCache: true });
              await loaded;
              return;
            } catch {}
          }
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
        });
      } else if (action === 'back') {
        const res = await settled(tab, tabs, () => page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }));
        if (res === null && !/^https?:\/\//.test(page.url())) throw new Error('no earlier page');
      } else if (action === 'forward') {
        const res = await settled(tab, tabs, () => page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }));
        if (res === null && !/^https?:\/\//.test(page.url())) throw new Error('no forward page');
      } else if (action === 'click') {
        const clickOpts = {
          timeout: ACTION_TIMEOUT_MS,
          ...(command.button ? { button: command.button } : {}),
          ...(command.clickCount ? { clickCount: command.clickCount } : {}),
          ...(Array.isArray(command.modifiers) && command.modifiers.length ? { modifiers: command.modifiers } : {}),
        };
        if (command.ref !== undefined || command.selector !== undefined) {
          const target = targetOf(page, command);
          await recordIndicator(tab, target, null, 'click', command.ref || command.selector);
          await settled(tab, tabs, () => target.click(clickOpts));
        } else if (Number.isFinite(command.x) && Number.isFinite(command.y)) {
          await recordIndicator(tab, null, { x: command.x, y: command.y }, 'click', `${command.x},${command.y}`);
          await settled(tab, tabs, () => page.mouse.click(command.x, command.y, clickOpts));
        } else throw new Error('target required');
      } else if (action === 'hover') {
        if (command.ref !== undefined || command.selector !== undefined) {
          const target = targetOf(page, command);
          await recordIndicator(tab, target, null, 'hover', command.ref || command.selector);
          await settled(tab, tabs, () => target.hover({ timeout: ACTION_TIMEOUT_MS }));
        } else if (Number.isFinite(command.x) && Number.isFinite(command.y)) {
          await recordIndicator(tab, null, { x: command.x, y: command.y }, 'hover', `${command.x},${command.y}`);
          await settled(tab, tabs, () => page.mouse.move(command.x, command.y));
        } else throw new Error('target required');
      } else if (action === 'scroll') {
        const vp = page.viewportSize() || { width: 1280, height: 800 };
        let dx = Number.isFinite(command.deltaX) ? command.deltaX : 0;
        let dy = Number.isFinite(command.deltaY) ? command.deltaY : 0;
        if (command.direction) {
          const amt = Number.isFinite(command.amount) ? command.amount : 0.85;
          const stepY = Math.round(vp.height * amt), stepX = Math.round(vp.width * amt);
          if (command.direction === 'down') dy = stepY;
          else if (command.direction === 'up') dy = -stepY;
          else if (command.direction === 'right') dx = stepX;
          else if (command.direction === 'left') dx = -stepX;
        }
        if (command.scrollIntoView === true && (command.ref !== undefined || command.selector !== undefined)) {
          const target = targetOf(page, command);
          await settled(tab, tabs, () => target.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS }));
        } else if (command.ref !== undefined || command.selector !== undefined) {
          const pt = await resolvePoint(page, command);
          await page.mouse.move(pt.x, pt.y);
          await settled(tab, tabs, () => page.mouse.wheel(dx, dy));
        } else {
          await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2));
          await settled(tab, tabs, () => page.mouse.wheel(dx, dy));
        }
      } else if (action === 'drag') {
        const from = await resolvePoint(page, command, '');
        const to = await resolvePoint(page, command, 'to');
        await recordIndicator(tab, null, to, 'drag', 'drag');
        await settled(tab, tabs, async () => {
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          try { await page.mouse.move(to.x, to.y, { steps: 10 }); } finally { await page.mouse.up(); }
        });
      } else if (action === 'fill') {
        const target = targetOf(page, command);
        await recordIndicator(tab, target, null, 'fill', command.ref || command.selector);
        await settled(tab, tabs, async () => {
          await fillField(target, command.text, command.source === 'model');
          if (command.submit === true) await target.press('Enter', { timeout: ACTION_TIMEOUT_MS });
        });
      } else if (action === 'type') {
        const hasTarget = command.ref !== undefined || command.selector !== undefined;
        const target = hasTarget ? targetOf(page, command) : null;
        if (command.source === 'model') {
          if (target && await isSensitive(target)) throw new Error('credential field: ask the user to type it themselves');
          if (!target && await isFocusedSensitive(page)) throw new Error('credential field: ask the user to type it themselves');
        }
        if (target) await recordIndicator(tab, target, null, 'type', command.ref || command.selector);
        const delay = Number.isFinite(command.delayMs) ? Math.min(200, Math.max(0, command.delayMs)) : 12;
        await settled(tab, tabs, async () => {
          if (target) {
            if (command.clear === true) await target.fill('', { timeout: ACTION_TIMEOUT_MS });
            else await target.click({ timeout: ACTION_TIMEOUT_MS });
            if (command.source === 'model' && await isFocusedSensitive(page)) throw new Error('credential field: ask the user to type it themselves');
            await target.pressSequentially(command.text, { delay, timeout: Math.max(ACTION_TIMEOUT_MS, command.text.length * delay + 3000) });
            if (command.submit === true) await target.press('Enter', { timeout: ACTION_TIMEOUT_MS });
          } else {
            await page.keyboard.type(command.text, { delay });
            if (command.submit === true) await page.keyboard.press('Enter');
          }
        });
      } else if (action === 'fill_form') {
        await settled(tab, tabs, () => fillForm(page, command.fields));
      } else if (action === 'select') {
        if (!Array.isArray(command.values) || !command.values.length || command.values.some(value => typeof value !== 'string')) throw new Error('invalid action');
        await settled(tab, tabs, () => targetOf(page, command).selectOption(command.values, { timeout: ACTION_TIMEOUT_MS }));
      } else if (action === 'press') {
        const target = command.ref !== undefined || command.selector !== undefined ? targetOf(page, command) : null;
        if (command.source === 'model') {
          if (target && await isSensitive(target)) throw new Error('credential field: ask the user to type it themselves');
          if (await isFocusedSensitive(page)) throw new Error('credential field: ask the user to type it themselves');
        }
        await settled(tab, tabs, () => pressKey(page, command.key, target));
      } else if (action === 'dialog') {
        if (!tab.pendingDialog) throw new Error('no dialog is open');
        const pending = tab.pendingDialog;
        tab.pendingDialog = null;
        if (command.decision === 'accept') await pending.dialog.accept(typeof command.promptText === 'string' ? command.promptText : undefined);
        else await pending.dialog.dismiss();
        await page.waitForTimeout(150);
      } else if (action === 'upload') {
        if (!Array.isArray(command.paths) || !command.paths.length) throw new Error('invalid upload path');
        const target = targetOf(page, command);
        await settled(tab, tabs, () => target.setInputFiles(command.paths, { timeout: ACTION_TIMEOUT_MS }));
      } else if (action === 'resize') {
        const w = Math.trunc(command.width), h = Math.trunc(command.height);
        if (!Number.isInteger(w) || !Number.isInteger(h) || w < 320 || w > 3840 || h < 320 || h > 2160) throw new Error('viewport must be 320..3840 by 320..2160');
        await page.setViewportSize({ width: w, height: h });
      } else if (action === 'wait') {
        try { await waitFor(page, command); }
        catch (error) { if (error instanceof Error && error.name === 'TimeoutError') throw new Error('text did not change in time'); throw error; }
      } else if (action === 'screenshot') {
        if (command.output) throw new Error('file screenshot output unsupported');
      } else if (action === 'frame') {
        const currentUrl = await assertPageAllowed(page);
        const frame = await captureLiveFrame(tab);
        const telemetry = await tabs.telemetry(tab);
        return {
          ok: true, tabId: tab.pageId, url: currentUrl.slice(0, 4096), title: (await page.title().catch(() => '')).slice(0, 500),
          ...frame, telemetry, lastIndicator: tab.lastIndicator, untrusted: true,
        };
      } else if (action === 'interact') {
        const kind = command.kind;
        if (kind === 'click') await page.mouse.click(command.x, command.y, { button: command.button || 'left' });
        else if (kind === 'wheel') { await page.mouse.move(command.x || 100, command.y || 100); await page.mouse.wheel(command.deltaX || 0, command.deltaY || 0); }
        else if (kind === 'key') await pressKey(page, command.key, null);
        else if (kind === 'type') await page.keyboard.type(String(command.text || ''), { delay: 8 });
        else if (kind === 'back') await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        else if (kind === 'forward') await page.goForward({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        else if (kind === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        else if (kind === 'resize') await page.setViewportSize({ width: Math.trunc(command.width), height: Math.trunc(command.height) });
        else if (kind === 'dialog') {
          if (tab.pendingDialog) {
            const p = tab.pendingDialog; tab.pendingDialog = null;
            if (command.decision === 'accept') await p.dialog.accept(typeof command.promptText === 'string' ? command.promptText : undefined);
            else await p.dialog.dismiss();
          }
        } else throw new Error('invalid action');
        await page.waitForTimeout(120);
        const currentUrl = await assertPageAllowed(page);
        const frame = await captureLiveFrame(tab);
        const telemetry = await tabs.telemetry(tab);
        return { ok: true, tabId: tab.pageId, url: currentUrl.slice(0, 4096), title: (await page.title().catch(() => '')).slice(0, 500), ...frame, telemetry, untrusted: true };
      }
    } catch (error) {
      const reason = actionReason(error);
      if (reason && error instanceof Error && error.message !== reason && !REASONS.has(error.message)) {
        const failure = new Error(reason);
        if (Number.isInteger(error.filled)) failure.filled = error.filled;
        throw failure;
      }
      throw error;
    }

    const current = await assertPageAllowed(page);
    const title = tab.pendingDialog ? '' : (await page.title().catch(() => '')).slice(0, 500);
    const telemetry = await tabs.telemetry(tab);
    const openedTabs = tabs.drainOpened();
    const extra = { tabId: tab.pageId, telemetry, ...(openedTabs.length ? { openedTabs } : {}) };

    if (action === 'diagnostics') {
      const diag = runDiagnostics(tab, { failedOnly: command.failedOnly === true, clear: command.clear === true });
      return { ok: true, url: current.slice(0, 4096), title, ...diag, ...extra, untrusted: true };
    }
    if (action === 'evaluate') {
      if (!allowEvaluate) throw new Error('evaluate disabled by browser settings');
      if (tab.pendingDialog) throw new Error('dismiss or accept open dialog first');
      if (typeof command.expression !== 'string' || !command.expression.trim() || command.expression.length > 4000) throw new Error('invalid action');
      let evalTimer;
      const value = await Promise.race([
        page.evaluate((expr) => {
          const fn = (0, eval)(`(${expr})`);
          return typeof fn === 'function' ? fn() : fn;
        }, command.expression),
        new Promise((_, reject) => { evalTimer = setTimeout(() => reject(new Error('evaluate timed out')), 5000); }),
      ]).finally(() => { clearTimeout(evalTimer); });
      let serialized = '';
      try { serialized = value === undefined ? 'undefined' : JSON.stringify(value, null, 2); } catch { serialized = String(value); }
      return { ok: true, url: current.slice(0, 4096), title, value: serialized.slice(0, 16000), truncated: serialized.length > 16000, ...extra, untrusted: true };
    }
    if (command.after === 'snapshot' && CHANGES.has(action)) {
      if (tab.pendingDialog) {
        return { ok: true, url: current.slice(0, 4096), title, after: true, nodes: [], nodeCount: 0, totalNodes: 0, truncated: false, ...extra, untrusted: true };
      }
      const limited = await pageSnapshot(page, { maxNodes: 120 });
      return { ok: true, url: current.slice(0, 4096), title, after: true,
        nodes: limited.nodes, nodeCount: limited.nodeCount, totalNodes: limited.totalNodes, truncated: limited.truncated, ...extra, untrusted: true };
    }
    if (action === 'find') {
      if (typeof command.query !== 'string' || !command.query.trim() || command.query.length > 200) throw new Error('invalid action');
      const raw = await page.ariaSnapshotJSON({ mode: 'ai', timeout: 15000 });
      const found = findMatches(raw, command.query.trim());
      return { ok: true, url: current.slice(0, 4096), title, ...found, ...extra, untrusted: true };
    }
    if (action === 'screenshot') {
      const maxPngBytes = Number.isSafeInteger(command.maxPngBytes)
        ? Math.min(Math.max(command.maxPngBytes, 1), 900 * 1024) : 450 * 1024;
      const locator = command.ref !== undefined || command.selector !== undefined ? targetOf(page, command) : null;
      const shot = await captureAnnotatedScreenshot(page, { annotate: command.annotate === true, fullPage: command.fullPage === true, locator, maxBytes: maxPngBytes });
      return { ok: true, url: current.slice(0, 4096), title, ...shot, ...extra, untrusted: true };
    }
    if (action === 'snapshot') {
      if (command.ref !== undefined && (typeof command.ref !== 'string' || !/^(?:f\d+)?e\d+$/.test(command.ref))) throw new Error('invalid ref');
      const limited = await pageSnapshot(page, { interactive: command.interactive === true, root: command.ref });
      if (limited.rootMissing) throw new Error('ref not found; take a new snapshot');
      return { ok: true, url: current.slice(0, 4096), title,
        nodes: limited.nodes, nodeCount: limited.nodeCount, totalNodes: limited.totalNodes,
        truncated: limited.truncated, ...extra, untrusted: true };
    }
    const { text, links } = await inspectPageContent(page);
    return { ok: true, url: current.slice(0, 4096), title, text, links, ...extra, untrusted: true };
  };
}

const LOAD_PROBLEMS = [
  [/ERR_CONNECTION_REFUSED/u, 'page refused the connection'], [/ERR_NAME_NOT_RESOLVED|ERR_DNS_|ERR_NAME_RESOLUTION/u, 'page address not found'],
  [/ERR_TOO_MANY_REDIRECTS/u, 'page redirects in a circle'], [/ERR_CERT_|ERR_SSL_|ERR_BAD_SSL/u, 'page has no valid certificate'],
  [/ERR_(?:CONNECTION_)?TIMED_OUT/u, 'page load timed out'], [/ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|HTTP2_\w+|QUIC_\w+)/u, 'page closed the connection'],
  [/ERR_(?:PROXY|TUNNEL)_\w+/u, 'proxy did not let the page through'], [/ERR_(?:INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_ACCESS_DENIED|ADDRESS_UNREACHABLE)/u, 'page cannot be reached from this computer'],
  [/ERR_(?:BLOCKED_BY_\w+|INVALID_\w+|UNSAFE_\w+|FILE_NOT_FOUND|FAILED|UNKNOWN_URL_SCHEME)/u, 'page could not be loaded'],
];
/** Chromium's code behind a page that did not load, in words; null for every other error. */
export function loadProblem(message) { return LOAD_PROBLEMS.find(([pattern]) => pattern.test(String(message)))?.[1] ?? null; }

export const REASONS = new Set(['public HTTPS URL required', 'navigate to a public HTTPS page first', 'page unavailable', 'fakeip DNS answer blocked',
  'screenshot exceeds the size limit', 'file screenshot output unsupported', 'invalid action', 'invalid page id', 'invalid upload path',
  'invalid ref', 'target required', 'invalid key', 'invalid form fields', 'wait needs text, textGone, target, url or seconds', 'text did not change in time',
  'credential field: ask the user to type it themselves', 'no earlier page', 'no forward page', 'no dialog is open', 'dismiss or accept open dialog first',
  'evaluate disabled by browser settings', 'evaluate timed out', 'viewport must be 320..3840 by 320..2160', 'at most eight browser tabs may be open', ...ACTION_REASONS]);

export function failureReply(error) {
  const reason = error instanceof Error && REASONS.has(error.message) ? error.message
    : error instanceof Error && error.name === 'TimeoutError' ? 'page load timed out' : loadProblem(error instanceof Error ? error.message : '') ?? 'browser action failed';
  const filled = error instanceof Error && Number.isInteger(error.filled) ? { filled: error.filled } : {};
  return { ok: false, error: reason, ...filled };
}
