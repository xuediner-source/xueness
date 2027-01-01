/**
 * Trusted page-side scripts for Electron's In-App Browser (IAB) that are not part of an action: the plain text of a page,
 * and the labels drawn over it for a picture. Reading and using elements is the desktop's page engine.
 */
import type { PageView } from "../bridge-tree.mjs";

type Row = Record<string, unknown>;
const MARKED = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem"]);
const MAX_MARKS = 80;
export interface Mark { ref: string; x: number; y: number; width: number; height: number }

/** What can be used in the part of the page that is in view, with the refs the model already knows it by. */
export function marksOf(nodes: unknown, view: PageView): Mark[] {
  const marks: Mark[] = [], stack: unknown[] = Array.isArray(nodes) ? [...nodes].reverse() : [];
  while (stack.length && marks.length < MAX_MARKS) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    const row = node as Row, box = row.box as Row | undefined;
    if (typeof row.ref === "string" && box && (MARKED.has(String(row.role)) || row.cursor === "pointer")) {
      const [x, y, width, height] = [Number(box.x), Number(box.y), Number(box.width), Number(box.height)];
      if (width >= 4 && height >= 4 && x < view.width && y < view.height && x + width > 0 && y + height > 0) marks.push({ ref: row.ref, x, y, width, height });
    }
    if (Array.isArray(row.children)) stack.push(...[...row.children].reverse());
  }
  return marks;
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

/** Draws the marks over the page; an empty list takes them away again. */
export function overlayScript(marks: readonly Mark[]): string {
  return `(() => {
    document.querySelectorAll('[data-xueness-som]').forEach((n) => n.remove());
    const marks = ${JSON.stringify(marks)};
    if (!marks.length) return 0;
    const pal = ['#e11d48','#2563eb','#059669','#d97706','#7c3aed','#0891b2'];
    const host = document.createElement('div');
    host.setAttribute('data-xueness-som', '1'); host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });
    marks.forEach((r, idx) => {
      const c = pal[idx % pal.length], box = document.createElement('div'), tag = document.createElement('span');
      Object.assign(box.style, { position: 'fixed', left: r.x+'px', top: r.y+'px', width: r.width+'px', height: r.height+'px', border: '2px solid '+c, boxSizing: 'border-box', borderRadius: '3px' });
      tag.textContent = r.ref;
      Object.assign(tag.style, { position: 'absolute', left: '-1px', top: r.y >= 18 ? '-17px' : '0px', padding: '0 4px', background: c, color: '#fff', font: '600 11px/16px monospace', borderRadius: '2px' });
      box.appendChild(tag); host.appendChild(box);
    });
    document.documentElement.appendChild(host);
    return marks.length;
  })()`;
}
