// Screenshot capture (SoM-annotated, full-page, element-scoped, adaptive JPEG fallback),
// Shadow DOM / same-origin iframe inspection, fast live viewport frames, and diagnostics.

const SOM_ATTR = 'data-xueness-som';

function buildSomScript(attr) {
  const selector = 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="radio"],[role="combobox"],[tabindex]:not([tabindex="-1"])';
  const palette = ['#e11d48', '#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2'];
  const container = document.createElement('div');
  container.setAttribute(attr, '1');
  Object.assign(container.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });
  const found = [];
  const seen = new Set();
  const collect = (root, ox, oy, depth) => {
    if (!root || depth > 8 || found.length >= 60) return;
    let nodes = [];
    try { nodes = [...root.querySelectorAll(selector)]; } catch {}
    for (const el of nodes) {
      if (found.length >= 60) return;
      if (seen.has(el)) continue;
      seen.add(el);
      const rect = el.getBoundingClientRect();
      const left = rect.left + ox, top = rect.top + oy, right = rect.right + ox, bottom = rect.bottom + oy;
      if (rect.width < 4 || rect.height < 4 || bottom < 0 || top > window.innerHeight || right < 0 || left > window.innerWidth) continue;
      const win = el.ownerDocument?.defaultView || window;
      const style = win.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      found.push({ left, top, width: rect.width, height: rect.height });
    }
    let all = [];
    try { all = [...root.querySelectorAll('*')]; } catch {}
    for (const el of all) {
      if (found.length >= 60) return;
      if (el.shadowRoot) collect(el.shadowRoot, ox, oy, depth + 1);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try {
          if (el.contentDocument) {
            const fRect = el.getBoundingClientRect();
            collect(el.contentDocument, ox + fRect.left, oy + fRect.top, depth + 1);
          }
        } catch {}
      }
    }
  };
  collect(document, 0, 0, 0);
  let count = 0;
  for (const rect of found) {
    count += 1;
    const color = palette[(count - 1) % palette.length];
    const box = document.createElement('div');
    Object.assign(box.style, {
      position: 'fixed', left: `${Math.round(rect.left)}px`, top: `${Math.round(rect.top)}px`,
      width: `${Math.round(rect.width)}px`, height: `${Math.round(rect.height)}px`,
      border: `2px solid ${color}`, boxSizing: 'border-box', borderRadius: '3px',
    });
    const tag = document.createElement('span');
    tag.textContent = String(count);
    Object.assign(tag.style, {
      position: 'absolute', left: '-1px', top: rect.top >= 18 ? '-17px' : '0px',
      padding: '0 4px', background: color, color: '#fff', font: '600 11px/16px monospace', borderRadius: '2px',
    });
    box.appendChild(tag);
    container.appendChild(box);
  }
  document.documentElement.appendChild(container);
  return count;
}

function clearSomScript(attr) {
  document.querySelectorAll(`[${attr}]`).forEach((node) => node.remove());
}

function inspectDomScript() {
  const MAX_TEXT = 16000;
  const MAX_LINKS = 40;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);
  const chunks = [];
  let textLen = 0;
  const links = [];
  const seenHref = new Set();
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return true;
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };
  const pushText = (raw) => {
    if (textLen >= MAX_TEXT) return;
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const remain = MAX_TEXT - textLen;
    const piece = cleaned.length > remain ? cleaned.slice(0, remain) : cleaned;
    chunks.push(piece);
    textLen += piece.length + 1;
  };
  const walk = (node, depth) => {
    if (!node || depth > 24 || (textLen >= MAX_TEXT && links.length >= MAX_LINKS)) return;
    if (node.nodeType === 3) {
      pushText(node.nodeValue);
      return;
    }
    if (node.nodeType === 1) {
      if (SKIP.has(node.tagName) || !isVisible(node)) return;
      if (node.tagName === 'A' && links.length < MAX_LINKS) {
        const rawHref = node.getAttribute('href') || '';
        if (rawHref) {
          const href = rawHref.slice(0, 2048);
          const label = String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
          const key = `${label}\0${href}`;
          if (!seenHref.has(key)) {
            seenHref.add(key);
            links.push({ text: label, href });
          }
        }
      }
      if (node.shadowRoot) {
        for (const child of node.shadowRoot.childNodes) walk(child, depth + 1);
      }
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
        try {
          if (node.contentDocument?.body) walk(node.contentDocument.body, depth + 1);
        } catch {}
      }
    }
    if (node.childNodes) {
      for (const child of node.childNodes) walk(child, depth + 1);
    }
  };
  if (document.body) walk(document.body, 0);
  return { text: chunks.join('\n').slice(0, MAX_TEXT), links };
}

export async function inspectPageContent(page) {
  try {
    const data = await page.evaluate(inspectDomScript);
    if (data && typeof data.text === 'string' && Array.isArray(data.links)) return data;
  } catch {}
  const text = (await page.locator('body').innerText().catch(() => '')).slice(0, 16000);
  const anchors = await page.locator('a[href]').all().catch(() => []);
  const links = [];
  for (const link of anchors.slice(0, 40)) {
    links.push({
      text: (await link.innerText().catch(() => '')).slice(0, 200),
      href: ((await link.getAttribute('href').catch(() => '')) || '').slice(0, 2048),
    });
  }
  return { text, links };
}

export async function captureAnnotatedScreenshot(page, { annotate = false, fullPage = false, locator = null, maxBytes = 450 * 1024 } = {}) {
  const limit = fullPage ? Math.max(maxBytes, 900 * 1024) : maxBytes;
  if (annotate && !locator) {
    await page.evaluate(buildSomScript, SOM_ATTR).catch(() => 0);
  }
  try {
    const cap = async (opts) => locator ? locator.screenshot({ ...opts, timeout: 10000 }) : page.screenshot({ ...opts, fullPage: Boolean(fullPage), timeout: 12000 });
    let bytes = await cap({ type: 'png' });
    let mimeType = 'image/png';
    if (bytes.length > limit) {
      for (const quality of [80, 65, 50]) {
        bytes = await cap({ type: 'jpeg', quality });
        mimeType = 'image/jpeg';
        if (bytes.length <= limit) break;
      }
    }
    if (bytes.length > limit && fullPage && !locator) {
      bytes = await page.screenshot({ type: 'jpeg', quality: 65, fullPage: false, timeout: 10000 });
      mimeType = 'image/jpeg';
    }
    if (bytes.length > limit) throw new Error('screenshot exceeds the size limit');
    return {
      mimeType,
      imageDataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
    };
  } finally {
    if (annotate && !locator) {
      await page.evaluate(clearSomScript, SOM_ATTR).catch(() => {});
    }
  }
}

export async function captureLiveFrame(tab) {
  let b64 = '';
  try {
    tab.cdp ||= await tab.page.context().newCDPSession(tab.page);
    const res = await tab.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 68 });
    b64 = typeof res?.data === 'string' ? res.data : '';
  } catch {
    const bytes = await tab.page.screenshot({ type: 'jpeg', quality: 68, fullPage: false, timeout: 6000 });
    b64 = bytes.toString('base64');
  }
  return {
    mimeType: 'image/jpeg',
    imageDataUrl: `data:image/jpeg;base64,${b64}`,
  };
}

export function runDiagnostics(tab, { failedOnly = false, clear = false } = {}) {
  const consoleLogs = failedOnly
    ? tab.consoleLogs.filter((entry) => entry.level === 'error' || entry.level === 'warning')
    : [...tab.consoleLogs];
  const pageErrors = [...tab.pageErrors];
  const network = failedOnly
    ? tab.network.filter((entry) => entry.failed === true || (typeof entry.status === 'number' && entry.status >= 400))
    : [...tab.network];
  const downloads = [...tab.downloads];
  if (clear) {
    tab.consoleLogs.length = 0;
    tab.pageErrors.length = 0;
    tab.network.length = 0;
  }
  return { consoleLogs, pageErrors, network, downloads };
}
