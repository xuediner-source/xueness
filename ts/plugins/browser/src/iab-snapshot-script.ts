/**
 * Trusted page-side snapshot, Shadow DOM / same-origin iframe inspection, and
 * Set-of-Mark annotation overlay scripts for Electron's In-App Browser (IAB).
 */
import { IAB_SCRIPT_HELPERS } from "./iab-scripts.ts";

export function snapshotScript(opts: { interactive?: boolean; root?: string; maxNodes?: number } = {}): string {
  return `(() => {
    ${IAB_SCRIPT_HELPERS}
    const interactive = ${opts.interactive === true ? "true" : "false"};
    const rootRef = ${opts.root ? JSON.stringify(opts.root) : "null"};
    const maxNodes = ${Math.min(200, Math.max(10, opts.maxNodes ?? 200))};
    const MAX_SCAN = 5000;
    const INTERACTIVE = new Set(['button','link','textbox','searchbox','checkbox','radio','combobox','listbox','option','menuitem','tab','switch','slider','spinbutton']);
    const CONTEXT = new Set(['heading','dialog','alertdialog','alert']);
    const VALUE_ROLES = new Set(['textbox','searchbox','combobox','spinbutton','slider']);
    const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SVG','META','LINK']);
    const clip = (v, n) => String(v || '').replace(/\\s+/g, ' ').trim().slice(0, n);
    const roleOf = (el) => {
      const explicit = (el.getAttribute('role') || '').trim().toLowerCase();
      if (explicit && /^[a-z][a-z0-9_-]{0,63}$/.test(explicit)) return explicit;
      const tag = el.tagName;
      if (tag === 'A' && el.hasAttribute('href')) return 'link';
      if (tag === 'BUTTON') return 'button';
      if (tag === 'SELECT') return 'combobox';
      if (tag === 'TEXTAREA') return 'textbox';
      if (tag === 'OPTION') return 'option';
      if (tag === 'DIALOG') return 'dialog';
      if (/^H[1-6]$/.test(tag)) return 'heading';
      if (tag === 'INPUT') {
        const t = String(el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'hidden') return '';
        if (t === 'button' || t === 'submit' || t === 'reset') return 'button';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'search') return 'searchbox';
        if (t === 'range') return 'slider';
        if (t === 'number') return 'spinbutton';
        return 'textbox';
      }
      if (el.isContentEditable) return 'textbox';
      if (tag === 'NAV') return 'navigation';
      if (tag === 'MAIN') return 'main';
      if (tag === 'FORM') return 'form';
      return '';
    };
    const nameOf = (el, role) => {
      const aria = el.getAttribute('aria-label');
      if (aria) return clip(aria, 120);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const root = el.getRootNode?.() || document;
        const txt = labelledBy.split(/\\s+/).map((id) => root.getElementById?.(id)?.textContent || '').join(' ');
        if (txt.trim()) return clip(txt, 120);
      }
      if (el.labels && el.labels.length) {
        const txt = [...el.labels].map((l) => l.innerText || l.textContent || '').join(' ');
        if (txt.trim()) return clip(txt, 120);
      }
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        const ph = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
        return clip(role === 'button' ? (el.value || ph) : ph, 120);
      }
      if (VALUE_ROLES.has(role)) return clip(el.getAttribute('title') || '', 120);
      return clip(el.innerText || el.textContent || el.getAttribute('title') || '', 120);
    };
    let startRoot = document.body;
    if (rootRef) {
      const found = refMap.get(rootRef);
      if (!found || !found.isConnected) return { nodes: [], nodeCount: 0, totalNodes: 0, truncated: false, rootMissing: true };
      startRoot = found;
    } else {
      refMap.clear();
    }
    let nextRef = rootRef ? refMap.size + 1 : 1;
    let walked = 0, nodeCount = 0, totalNodes = 0, truncated = false;
    const build = (el, depth) => {
      const out = [];
      if (!el || depth > 24 || walked >= MAX_SCAN) { if (walked >= MAX_SCAN) truncated = true; return out; }
      const visitNode = (node) => {
        if (!node || walked >= MAX_SCAN) { if (walked >= MAX_SCAN) truncated = true; return; }
        walked += 1;
        if (node.nodeType === 3) {
          if (interactive) return;
          const t = clip(node.nodeValue, 120);
          if (!t) return;
          totalNodes += 1;
          if (nodeCount < maxNodes) { nodeCount += 1; out.push({ role: 'text', name: t }); }
          else truncated = true;
          return;
        }
        if (node.nodeType !== 1 || SKIP.has(node.tagName) || !isVisible(node)) return;
        const role = roleOf(node);
        const keep = role && (!interactive || INTERACTIVE.has(role) || CONTEXT.has(role));
        if (keep) {
          totalNodes += 1;
          if (nodeCount >= maxNodes) { truncated = true; return; }
          const ref = 'e' + String(nextRef++);
          refMap.set(ref, node);
          const item = { role, ref };
          const name = nameOf(node, role);
          if (name) item.name = name;
          if (node.disabled === true || node.getAttribute('aria-disabled') === 'true') item.disabled = true;
          if (role === 'checkbox' || role === 'radio' || role === 'switch') {
            const ariaChk = node.getAttribute('aria-checked');
            if (ariaChk === 'mixed') item.checked = 'mixed';
            else if (ariaChk === 'true' || node.checked === true) item.checked = true;
          }
          if (node.selected === true || node.getAttribute('aria-selected') === 'true') item.selected = true;
          const exp = node.getAttribute('aria-expanded');
          if (exp === 'true') item.expanded = true;
          else if (exp === 'false') item.expanded = false;
          if (role === 'heading') {
            const lvl = Number(node.getAttribute('aria-level') || (/^H([1-6])$/.exec(node.tagName)?.[1] ?? 0));
            if (lvl >= 1 && lvl <= 9) item.level = lvl;
          }
          if (VALUE_ROLES.has(role)) {
            const rawVal = node.tagName === 'SELECT' ? (node.options?.[node.selectedIndex]?.text || node.value || '') : (node.value ?? node.textContent ?? '');
            if (String(rawVal || '')) {
              if (isElSensitive(node)) item.masked = true;
              else item.value = clip(rawVal, 200);
            }
          }
          if (role === 'link' && typeof node.href === 'string' && /^https?:\\/\\//i.test(node.href)) item.url = node.href.slice(0, 300);
          nodeCount += 1;
          const kids = !INTERACTIVE.has(role) || role === 'combobox' || role === 'listbox' ? build(node, depth + 1) : [];
          if (kids.length) item.children = kids;
          out.push(item);
          return;
        }
        for (const kid of build(node, depth)) out.push(kid);
      };
      if (el.shadowRoot) for (const child of el.shadowRoot.childNodes) visitNode(child);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try { if (el.contentDocument?.body) visitNode(el.contentDocument.body); } catch {}
      }
      for (const child of el.childNodes) visitNode(child);
      return out;
    };
    const nodes = startRoot ? build(startRoot, 0) : [];
    return { nodes, nodeCount, totalNodes, truncated };
  })()`;
}

export function inspectScript(): string {
  return `(() => {
    const MAX_TEXT = 16000, MAX_LINKS = 40;
    const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SVG']);
    const chunks = [], links = [], seen = new Set();
    let textLen = 0;
    const pushText = (raw) => {
      if (textLen >= MAX_TEXT) return;
      const clean = String(raw || '').replace(/\\s+/g, ' ').trim();
      if (!clean) return;
      const piece = clean.slice(0, MAX_TEXT - textLen);
      chunks.push(piece); textLen += piece.length + 1;
    };
    const walk = (node, depth) => {
      if (!node || depth > 24 || (textLen >= MAX_TEXT && links.length >= MAX_LINKS)) return;
      if (node.nodeType === 3) { pushText(node.nodeValue); return; }
      if (node.nodeType === 1) {
        if (SKIP.has(node.tagName)) return;
        const st = (node.ownerDocument?.defaultView || window).getComputedStyle(node);
        if (st.display === 'none' || st.visibility === 'hidden') return;
        if (node.tagName === 'A' && links.length < MAX_LINKS) {
          const href = (node.getAttribute('href') || '').slice(0, 2048);
          if (href) {
            const text = String(node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200);
            const k = text + '\\0' + href;
            if (!seen.has(k)) { seen.add(k); links.push({ text, href }); }
          }
        }
        if (node.shadowRoot) for (const c of node.shadowRoot.childNodes) walk(c, depth + 1);
        if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
          try { if (node.contentDocument?.body) walk(node.contentDocument.body, depth + 1); } catch {}
        }
      }
      if (node.childNodes) for (const c of node.childNodes) walk(c, depth + 1);
    };
    if (document.body) walk(document.body, 0);
    return { text: chunks.join('\\n').slice(0, MAX_TEXT), links };
  })()`;
}

export function somOverlayScript(enable: boolean): string {
  if (!enable) return `(() => { document.querySelectorAll('[data-xueness-som]').forEach((n) => n.remove()); return 0; })()`;
  return `(() => {
    const sel = 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="radio"],[role="combobox"],[tabindex]:not([tabindex="-1"])';
    const pal = ['#e11d48','#2563eb','#059669','#d97706','#7c3aed','#0891b2'];
    const host = document.createElement('div');
    host.setAttribute('data-xueness-som', '1');
    Object.assign(host.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });
    const found = [], seen = new Set();
    const walk = (root, ox, oy, depth) => {
      if (!root || depth > 8 || found.length >= 60) return;
      let nodes = []; try { nodes = [...root.querySelectorAll(sel)]; } catch {}
      for (const el of nodes) {
        if (found.length >= 60 || seen.has(el)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        const left = r.left + ox, top = r.top + oy;
        if (r.width < 4 || r.height < 4 || top + r.height < 0 || top > window.innerHeight || left + r.width < 0 || left > window.innerWidth) continue;
        const s = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') continue;
        found.push({ left, top, width: r.width, height: r.height });
      }
      let all = []; try { all = [...root.querySelectorAll('*')]; } catch {}
      for (const el of all) {
        if (found.length >= 60) return;
        if (el.shadowRoot) walk(el.shadowRoot, ox, oy, depth + 1);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          try { if (el.contentDocument) { const fr = el.getBoundingClientRect(); walk(el.contentDocument, ox + fr.left, oy + fr.top, depth + 1); } } catch {}
        }
      }
    };
    walk(document, 0, 0, 0);
    found.forEach((r, idx) => {
      const c = pal[idx % pal.length];
      const box = document.createElement('div');
      Object.assign(box.style, { position: 'fixed', left: Math.round(r.left)+'px', top: Math.round(r.top)+'px', width: Math.round(r.width)+'px', height: Math.round(r.height)+'px', border: '2px solid '+c, boxSizing: 'border-box', borderRadius: '3px' });
      const tag = document.createElement('span');
      tag.textContent = String(idx + 1);
      Object.assign(tag.style, { position: 'absolute', left: '-1px', top: r.top >= 18 ? '-17px' : '0px', padding: '0 4px', background: c, color: '#fff', font: '600 11px/16px monospace', borderRadius: '2px' });
      box.appendChild(tag); host.appendChild(box);
    });
    document.documentElement.appendChild(host);
    return found.length;
  })()`;
}
