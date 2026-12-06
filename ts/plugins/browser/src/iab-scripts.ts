/**
 * Trusted page-side helper scripts for Electron's In-App Browser (IAB):
 * element ref resolution, Shadow DOM & same-origin iframe focus/credential
 * guards, form mutation helpers, and wait condition evaluators.
 */

const SENSITIVE_RE_SRC = "(?:^|\\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(?:-month|-year)?)(?:\\s|$)";

export const IAB_SCRIPT_HELPERS = `
const SENSITIVE_RE = new RegExp(${JSON.stringify(SENSITIVE_RE_SRC)}, 'i');
const refMap = (() => {
  if (!globalThis.__xuenessIabRefs || !(globalThis.__xuenessIabRefs instanceof Map)) {
    Object.defineProperty(globalThis, '__xuenessIabRefs', { value: new Map(), configurable: false, enumerable: false, writable: false });
  }
  return globalThis.__xuenessIabRefs;
})();
const isElSensitive = (el) => {
  if (!el || el.nodeType !== 1) return false;
  const target = el.tagName === 'LABEL' && el.control ? el.control : el;
  const t = String(target?.getAttribute?.('type') || target?.type || '').toLowerCase();
  const ac = String(target?.getAttribute?.('autocomplete') || '');
  return t === 'password' || SENSITIVE_RE.test(ac);
};
const isVisible = (el) => {
  if (!el || el.nodeType !== 1 || !el.isConnected) return false;
  const win = el.ownerDocument?.defaultView || window;
  const s = win.getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
const frameOffset = (el) => {
  let ox = 0, oy = 0, win = el?.ownerDocument?.defaultView;
  let guard = 0;
  while (win && win !== window && guard++ < 8) {
    try {
      const fe = win.frameElement;
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      ox += r.left; oy += r.top;
      win = fe.ownerDocument?.defaultView;
    } catch { break; }
  }
  return { ox, oy };
};
const deepQuery = (selector) => {
  const visit = (root, depth) => {
    if (!root || depth > 8) return null;
    try { const hit = root.querySelector(selector); if (hit) return hit; } catch {}
    let all = [];
    try { all = [...root.querySelectorAll('*')]; } catch {}
    for (const el of all) {
      if (el.shadowRoot) { const h = visit(el.shadowRoot, depth + 1); if (h) return h; }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try { if (el.contentDocument) { const h = visit(el.contentDocument, depth + 1); if (h) return h; } } catch {}
      }
    }
    return null;
  };
  return visit(document, 0);
};
const resolveEl = (ref, selector) => {
  if (ref) {
    const el = refMap.get(ref) || null;
    return el && el.isConnected ? el : null;
  }
  if (selector) return deepQuery(selector);
  return null;
};
const checkFocusSensitive = () => {
  let el = document.activeElement, depth = 0;
  while (el && depth++ < 16) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      try {
        if (el.contentDocument && el.contentDocument.activeElement) { el = el.contentDocument.activeElement; continue; }
      } catch { return { sensitive: true, crossOriginFrame: true }; }
      break;
    }
    break;
  }
  if (!el || el === document.body || el === document.documentElement) return { sensitive: false, crossOriginFrame: false };
  return { sensitive: isElSensitive(el), crossOriginFrame: false };
};
`;

export function focusedSensitiveScript(): string {
  return `(() => { ${IAB_SCRIPT_HELPERS} return checkFocusSensitive(); })()`;
}

export function resolveTargetScript(opts: { ref?: string; selector?: string; scroll?: boolean; focus?: boolean }): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const el = resolveEl(${opts.ref ? JSON.stringify(opts.ref) : "null"}, ${opts.selector ? JSON.stringify(opts.selector) : "null"});
    if (!el) return { found: false, focusedSensitive: checkFocusSensitive().sensitive };
    if (${opts.scroll ? "true" : "false"}) { try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {} }
    if (${opts.focus ? "true" : "false"}) { try { el.focus?.(); } catch {} }
    const vis = isVisible(el);
    const rect = el.getBoundingClientRect();
    const { ox, oy } = frameOffset(el);
    return {
      found: true, visible: vis,
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      sensitive: isElSensitive(el), focusedSensitive: checkFocusSensitive().sensitive,
      x: Math.round(rect.left + ox + rect.width / 2), y: Math.round(rect.top + oy + rect.height / 2),
      clip: { x: Math.max(0, Math.round(rect.left + ox)), y: Math.max(0, Math.round(rect.top + oy)), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)), scale: 1 },
      tagName: el.tagName,
    };
  })()`;
}

export function fillElementScript(opts: { ref?: string; selector?: string; text: string; guard: boolean }): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const el = resolveEl(${opts.ref ? JSON.stringify(opts.ref) : "null"}, ${opts.selector ? JSON.stringify(opts.selector) : "null"});
    if (!el) return { ok: false, error: 'ref not found; take a new snapshot' };
    if (!isVisible(el)) return { ok: false, error: 'target is not visible' };
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return { ok: false, error: 'target is disabled' };
    if (${opts.guard ? "true" : "false"} && isElSensitive(el)) return { ok: false, error: 'credential field: ask the user to type it themselves' };
    el.focus?.();
    if (${opts.guard ? "true" : "false"} && checkFocusSensitive().sensitive) return { ok: false, error: 'credential field: ask the user to type it themselves' };
    const value = ${JSON.stringify(opts.text)};
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value); else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    }
    if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true };
    }
    return { ok: false, error: 'action does not fit this element' };
  })()`;
}

export function setCheckedScript(opts: { ref?: string; selector?: string; checked: boolean }): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const el = resolveEl(${opts.ref ? JSON.stringify(opts.ref) : "null"}, ${opts.selector ? JSON.stringify(opts.selector) : "null"});
    if (!el) return { ok: false, error: 'ref not found; take a new snapshot' };
    if (el.tagName !== 'INPUT' || (el.type !== 'checkbox' && el.type !== 'radio')) return { ok: false, error: 'action does not fit this element' };
    el.checked = ${opts.checked ? "true" : "false"};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  })()`;
}

export function selectOptionScript(opts: { ref?: string; selector?: string; values: string[] }): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const el = resolveEl(${opts.ref ? JSON.stringify(opts.ref) : "null"}, ${opts.selector ? JSON.stringify(opts.selector) : "null"});
    if (!el) return { ok: false, error: 'ref not found; take a new snapshot' };
    if (el.tagName !== 'SELECT') return { ok: false, error: 'action does not fit this element' };
    const want = new Set(${JSON.stringify(opts.values)});
    let matched = 0;
    for (const opt of [...el.options]) {
      const hit = want.has(opt.value) || want.has(opt.label) || want.has((opt.textContent || '').trim());
      if (hit) matched += 1;
      if (el.multiple) opt.selected = hit;
      else if (hit && matched === 1) opt.selected = true;
    }
    if (!matched) return { ok: false, error: 'option not found' };
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  })()`;
}

export function waitConditionScript(opts: { text?: string; textGone?: string; ref?: string; selector?: string; state?: string; url?: string }): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const urlSub = ${opts.url ? JSON.stringify(opts.url) : "null"};
    if (urlSub) return location.href.includes(urlSub);
    const bodyText = document.body?.innerText || '';
    const txt = ${opts.text ? JSON.stringify(opts.text) : "null"};
    if (txt) return bodyText.includes(txt);
    const gone = ${opts.textGone ? JSON.stringify(opts.textGone) : "null"};
    if (gone) return !bodyText.includes(gone);
    const el = resolveEl(${opts.ref ? JSON.stringify(opts.ref) : "null"}, ${opts.selector ? JSON.stringify(opts.selector) : "null"});
    const vis = Boolean(el && isVisible(el));
    return ${opts.state === "hidden" ? "!vis" : "vis"};
  })()`;
}
