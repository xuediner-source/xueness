// Page-level helpers for the trusted browser worker (bridge.mjs). They take a
// Playwright page and never send model-provided script to it: targets are
// aria refs from Playwright's own snapshot or Playwright locators, and the only
// page work is Playwright's own snapshot, locator and keyboard calls.

// Numeric caps match snapshot.ts. The worker only narrows the aria JSON; the
// plugin applies the same node/depth/name caps again and the character budget.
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

/** Roles a person can act on; the interactive filter keeps these plus a few landmarks for context. */
const INTERACTIVE = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem']);
const CONTEXT = new Set(['heading', 'dialog', 'alertdialog', 'alert']);
/** Roles whose current value is shown (`= "…"`), except for masked credential fields. */
const VALUE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
/** Credential and payment fields: never filled by the model, never shown with a value. */
export const SENSITIVE_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(?:-month|-year)?)(?:\s|$)/i;
/** Named keys the model may press, optionally after modifiers (Control+Enter, Shift+Tab). */
export const KEY = /^(?:(?:Control|Shift|Alt|Meta)\+){0,3}(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2])|Enter|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Space)$/;

function clip(value, limit) {
  if (typeof value !== 'string' || !value) return '';
  const text = (value.length > 2000 ? value.slice(0, 2000) : value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) : text;
}

/**
 * A node's children. Playwright puts the text of an element whose only content is text (a paragraph, a
 * cell, a list item) in `text`; it becomes one text child here, except on fields, where `text` is the value.
 */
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

/**
 * Narrow Playwright's aria JSON to the slim nodes the plugin formats. `interactive`
 * keeps only actionable roles and landmarks (other nodes are unwrapped, their
 * children rise to the nearest kept ancestor); `root` scopes to one ref's subtree;
 * `masked` refs never carry a value.
 */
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
    const children = childrenOf(node, role);
    const skipped = !role || (role === 'text' && !name) || (interactive && !INTERACTIVE.has(role) && !CONTEXT.has(role));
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
      const ref = typeof node.ref === 'string' && SNAPSHOT_REF.test(node.ref) ? node.ref : '';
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
      if (role === 'link' && typeof node.url === 'string' && /^https:\/\//i.test(node.url)) slim.url = node.url.slice(0, 300);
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

/** Refs of value-bearing fields in the raw tree (the ones a mask decision is needed for). */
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

/** A password, one-time-code or payment-card field. Unreadable attributes count as sensitive. */
export async function isSensitive(locator) {
  try {
    const [type, autocomplete] = await Promise.all([locator.getAttribute('type', { timeout: 2000 }), locator.getAttribute('autocomplete', { timeout: 2000 })]);
    return String(type ?? '').toLowerCase() === 'password' || SENSITIVE_AUTOCOMPLETE.test(autocomplete ?? '');
  } catch { return true; }
}

/** Snapshot with values, minus the values of credential fields. */
export async function pageSnapshot(page, options = {}) {
  const raw = await page.ariaSnapshotJSON({ mode: 'ai', timeout: 15000 });
  const masked = new Set();
  for (const ref of valueRefs(raw)) if (await isSensitive(page.locator('aria-ref=' + ref))) masked.add(ref);
  return limitAccessibilityTree(raw, { ...options, masked });
}

/** Case-insensitive search of the whole tree (names, link text, roles), with the path above each match. */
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

/** The element a command names: an aria ref from the latest snapshot, or a Playwright locator. */
export function targetOf(page, command) {
  if (command.ref !== undefined) {
    if (typeof command.ref !== 'string' || !SNAPSHOT_REF.test(command.ref)) throw new Error('invalid ref');
    return page.locator('aria-ref=' + command.ref);
  }
  if (typeof command.selector === 'string' && command.selector) return page.locator(command.selector).first();
  throw new Error('target required');
}

/** Fixed, model-safe reasons for Playwright action failures (their messages can carry page text). */
export function actionReason(error) {
  // Playwright's message ends with a call log ("waiting for locator('aria-ref=e5')", "locator resolved to …",
  // the retry reasons); the most specific reason in it wins.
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

/**
 * Run one action, then wait until the page settles: a main-frame navigation it
 * started reaches DOMContentLoaded (≤10 s), and no request it started is still
 * in flight for 500 ms (≤3 s overall, so polling or streaming pages still return).
 */
export async function settled(page, run, { quietMs = 500, maxMs = 3000 } = {}) {
  const inflight = new Set();
  let navigated = false;
  const onRequest = (request) => inflight.add(request);
  const onDone = (request) => inflight.delete(request);
  const onNavigated = (frame) => { if (frame === page.mainFrame()) navigated = true; };
  page.on('request', onRequest); page.on('requestfinished', onDone); page.on('requestfailed', onDone); page.on('framenavigated', onNavigated);
  try {
    const value = await run();
    let loaded = false;
    const deadline = Date.now() + maxMs;
    let quietSince = inflight.size ? 0 : Date.now();
    while (Date.now() < deadline) {
      if (navigated && !loaded) { loaded = true; await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {}); }
      if (inflight.size === 0) { quietSince ||= Date.now(); if (Date.now() - quietSince >= quietMs) break; }
      else quietSince = 0;
      await page.waitForTimeout(100);
    }
    return value;
  } finally {
    page.off('request', onRequest); page.off('requestfinished', onDone); page.off('requestfailed', onDone); page.off('framenavigated', onNavigated);
  }
}

/** Fill a text field; for the model (`guard`) never a credential field. */
export async function fillField(locator, text, guard = true) {
  if (guard && await isSensitive(locator)) throw new Error('credential field: ask the user to type it themselves');
  await locator.fill(text, { timeout: ACTION_TIMEOUT_MS });
}

/** `fields` is the checked list from the plugin: [{ ref, type, value }]. Stops at the first failure. */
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

/** Press one allowed key, on a target or on whatever has focus. */
export async function pressKey(page, key, locator) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('invalid key');
  const name = key.replace(/(^|\+)Space$/, '$1 ');
  if (locator) await locator.press(name, { timeout: ACTION_TIMEOUT_MS });
  else await page.keyboard.press(name);
}

/** Wait for text to appear or disappear, or for a fixed time; bounded. */
export async function waitFor(page, command) {
  const seconds = Number.isFinite(command.seconds) ? Math.min(Math.max(command.seconds, 0.1), MAX_WAIT_SECONDS) : null;
  if (typeof command.text === 'string' && command.text) await page.getByText(command.text).first().waitFor({ state: 'visible', timeout: (seconds ?? 10) * 1000 });
  else if (typeof command.textGone === 'string' && command.textGone) await page.getByText(command.textGone).first().waitFor({ state: 'hidden', timeout: (seconds ?? 10) * 1000 });
  else if (seconds !== null) await page.waitForTimeout(seconds * 1000);
  else throw new Error('wait needs text, textGone or seconds');
}

// Actions after which the model path (`after: "snapshot"`) gets the settled page's snapshot.
export const CHANGES = new Set(['navigate', 'click', 'fill', 'fill_form', 'select', 'press', 'back', 'wait']);

/**
 * The worker's action dispatcher over one browser context. `publicHttps` is the worker's network policy
 * (the context's route filter enforces it for every request as well).
 */
export function createActor({ context, publicHttps, maxPages = 8 }) {
  const pages = new Map();
  return async function act(command) {
    const actions = new Set(['navigate', 'refresh', 'inspect', 'snapshot', 'click', 'fill', 'screenshot', 'close', 'fill_form', 'select', 'press', 'back', 'wait', 'find']);
    if (!command || !actions.has(command.action)) throw new Error('invalid action');
    const pageId = command.pageId || 'legacy';
    if (typeof pageId !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(pageId)) throw new Error('invalid page id');
    if (command.action === 'close') {
      const existing = pages.get(pageId);
      if (existing) await existing.close();
      pages.delete(pageId);
      return { ok: true };
    }
    if (command.action === 'navigate' && !await publicHttps(command.url)) throw new Error('public HTTPS URL required');
    let page = pages.get(pageId);
    if (!page) {
      if (command.action !== 'navigate' || pages.size >= maxPages) throw new Error('page unavailable');
      page = await context.newPage();
      page.setDefaultTimeout(15000);
      pages.set(pageId, page);
    }
    const action = command.action;
    try {
      if (action === 'navigate') {
        if (!await publicHttps(command.url)) throw new Error('public HTTPS URL required');
        await settled(page, () => page.goto(command.url, { waitUntil: 'domcontentloaded', timeout: 20000 }));
      } else if (!page.url().startsWith('https://')) {
        throw new Error('navigate to a public HTTPS page first');
      } else if (action === 'refresh') {
        if (!await publicHttps(page.url())) throw new Error('public HTTPS URL required');
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
      } else if (action === 'click') {
        await settled(page, () => targetOf(page, command).click({ timeout: ACTION_TIMEOUT_MS }));
      } else if (action === 'fill') {
        const target = targetOf(page, command);
        // Model calls never fill credential fields; the person's own side-panel fill may.
        await settled(page, async () => { await fillField(target, command.text, command.source === 'model'); if (command.submit === true) await target.press('Enter', { timeout: ACTION_TIMEOUT_MS }); });
      } else if (action === 'fill_form') {
        await settled(page, () => fillForm(page, command.fields));
      } else if (action === 'select') {
        if (!Array.isArray(command.values) || !command.values.length || command.values.some(value => typeof value !== 'string')) throw new Error('invalid action');
        await settled(page, () => targetOf(page, command).selectOption(command.values, { timeout: ACTION_TIMEOUT_MS }));
      } else if (action === 'press') {
        const target = command.ref !== undefined || command.selector !== undefined ? targetOf(page, command) : null;
        await settled(page, () => pressKey(page, command.key, target));
      } else if (action === 'back') {
        const response = await settled(page, () => page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }));
        if (response === null && !page.url().startsWith('https://')) throw new Error('no earlier page');
      } else if (action === 'wait') {
        try { await waitFor(page, command); }
        catch (error) { if (error instanceof Error && error.name === 'TimeoutError') throw new Error('text did not change in time'); throw error; }
      } else if (action === 'screenshot') {
        if (command.output) throw new Error('file screenshot output unsupported');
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
    const current = page.url();
    if (command.after === 'snapshot' && CHANGES.has(action)) {
      const limited = await pageSnapshot(page, { maxNodes: 120 });
      return { ok: true, url: current.slice(0, 4096), title: (await page.title()).slice(0, 500), after: true,
        nodes: limited.nodes, nodeCount: limited.nodeCount, totalNodes: limited.totalNodes, truncated: limited.truncated, untrusted: true };
    }
    if (action === 'find') {
      if (typeof command.query !== 'string' || !command.query.trim() || command.query.length > 200) throw new Error('invalid action');
      const raw = await page.ariaSnapshotJSON({ mode: 'ai', timeout: 15000 });
      const found = findMatches(raw, command.query.trim());
      return { ok: true, url: current.slice(0, 4096), title: (await page.title()).slice(0, 500), ...found, untrusted: true };
    }
    if (command.action === 'screenshot') {
      const maxPngBytes = Number.isSafeInteger(command.maxPngBytes)
        ? Math.min(Math.max(command.maxPngBytes, 1), 450 * 1024) : 450 * 1024;
      const bytes = await page.screenshot({ type: 'png', fullPage: false });
      if (bytes.length > maxPngBytes) throw new Error('screenshot exceeds the size limit');
      return { ok: true, url: current.slice(0, 4096), title: (await page.title()).slice(0, 500),
        mimeType: 'image/png', imageDataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        untrusted: true };
    }
    if (command.action === 'snapshot') {
      // Static Playwright aria snapshot. Model script is never sent to the page.
      // mode "ai" registers interactable refs for the existing locator('aria-ref=…') path.
      if (command.ref !== undefined && (typeof command.ref !== 'string' || !/^(?:f\d+)?e\d+$/.test(command.ref))) throw new Error('invalid ref');
      const limited = await pageSnapshot(page, { interactive: command.interactive === true, root: command.ref });
      if (limited.rootMissing) throw new Error('ref not found; take a new snapshot');
      return { ok: true, url: current.slice(0, 4096), title: (await page.title()).slice(0, 500),
        nodes: limited.nodes, nodeCount: limited.nodeCount, totalNodes: limited.totalNodes,
        truncated: limited.truncated, untrusted: true };
    }
    const text = (await page.locator('body').innerText()).slice(0, 16000);
    const anchors = await page.locator('a[href]').all();
    const links = [];
    for (const link of anchors.slice(0, 40)) {
      links.push({ text: (await link.innerText()).slice(0, 200),
        href: ((await link.getAttribute('href')) || '').slice(0, 2048) });
    }
    return { ok: true, url: current.slice(0, 4096), title: (await page.title()).slice(0, 500), text, links,
      untrusted: true };
  };
}

// The worker's own fixed refusal reasons may pass through; anything else (driver
// or page errors, which can carry page text or paths) stays generic.
export const REASONS = new Set(['public HTTPS URL required', 'navigate to a public HTTPS page first', 'page unavailable', 'fakeip DNS answer blocked',
  'screenshot exceeds the size limit', 'file screenshot output unsupported', 'invalid action', 'invalid page id',
  'invalid ref', 'target required', 'invalid key', 'invalid form fields', 'wait needs text, textGone or seconds', 'text did not change in time',
  'credential field: ask the user to type it themselves', 'no earlier page', ...ACTION_REASONS]);

/** The reply line for a failed command: a fixed reason, plus how many form fields were filled before it. */
export function failureReply(error) {
  const reason = error instanceof Error && REASONS.has(error.message) ? error.message
    : error instanceof Error && error.name === 'TimeoutError' ? 'page load timed out' : 'browser action failed';
  const filled = error instanceof Error && Number.isInteger(error.filled) ? { filled: error.filled } : {};
  return { ok: false, error: reason, ...filled };
}
