'use strict';
/**
 * The pointer a person sees in the side panel while the model works on a page: it glides to where the next step goes, an
 * electron runs round its tip and its orbit closes on a click, and a small tag says what else is done (a key, typing, which
 * way is scrolled). The same mark flies over the screen during computer use (computer-control-glow.html).
 *
 * It is drawn in the page's top layer, in a closed shadow tree of the engine's own world: the page cannot read it, clicks go
 * through it, and nothing waits for it. It is only drawn while the tab can be seen, and it is left out of pictures.
 */
const AHEAD_MS = 1500;
const STILL_SHOWN_MS = 20_000;
const DIM_MS = 6000;

const STYLE = `
:host{all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important}
.all{--light:84 156 255;position:absolute;inset:0;transition:opacity .4s}
.x,.y{position:absolute;left:0;top:0;width:0;height:0;will-change:transform}
svg{position:absolute;overflow:visible}
.arrow{left:-3.4px;top:-2.3px;width:31px;height:31px;transform-origin:3.4px 2.3px;filter:drop-shadow(0 1px 2px rgb(0 0 0/.4))}
.arrow path{fill:#16171a;stroke:#fff;stroke-width:1.5;stroke-linejoin:round}
.orbit{left:-32px;top:-32px;width:64px;height:64px;transform-origin:32px 32px}
.orbit g{transform:rotate(-24deg);transform-origin:32px 32px}
.orbit .halo{fill:none;stroke:rgb(255 255 255/.85);stroke-width:4}
.orbit .ring{fill:none;stroke:rgb(var(--light)/.95);stroke-width:1.8;filter:drop-shadow(0 0 3px rgb(var(--light)/.7))}
.orbit circle{fill:#fff;stroke:rgb(var(--light));stroke-width:2;offset-path:path("M8 32a24 10 0 1 0 48 0a24 10 0 1 0 -48 0");filter:drop-shadow(0 0 4px rgb(var(--light)))}
.box{position:absolute;box-sizing:border-box;border:1.5px solid rgb(var(--light)/.95);border-radius:6px;box-shadow:0 0 0 3px rgb(var(--light)/.2);opacity:0}
.tag{position:absolute;left:19px;top:21px;padding:2px 7px;border-radius:7px;background:#16171a;color:#fff;box-shadow:0 0 0 1px rgb(255 255 255/.75),0 2px 6px rgb(0 0 0/.3);font:600 11px/16px ui-monospace,Consolas,Menlo,monospace;white-space:nowrap;opacity:0}`;

// Runs in the page. `step`: where to (x, y), from where the first time, what is done there and round which box.
const DRAW = `(injected, step) => {
  let held = injected.xnCursor;
  if (!held || !held.host.isConnected) {
    const make = (name, attributes, ...inside) => {
      const el = name.startsWith('svg:') ? document.createElementNS('http://www.w3.org/2000/svg', name.slice(4)) : document.createElement(name);
      for (const key in attributes) el.setAttribute(key, attributes[key]);
      el.append(...inside); return el;
    };
    const host = make('xueness-cursor', { 'aria-hidden': 'true', popover: 'manual' }), root = host.attachShadow({ mode: 'closed' }), sheet = new CSSStyleSheet();
    sheet.replaceSync(${JSON.stringify(STYLE)}); root.adoptedStyleSheets = [sheet];
    const electron = make('svg:circle', { r: '3.4' }), ring = make('svg:svg', { viewBox: '0 0 64 64', class: 'orbit' }, make('svg:g', {}, ...['halo', 'ring'].map(name => make('svg:ellipse', { class: name, cx: '32', cy: '32', rx: '24', ry: '10' })), electron));
    const arrow = make('svg:svg', { viewBox: '0 0 27 27', class: 'arrow' }, make('svg:path', { d: 'M3 2v18.2l4.7-4.2 3 7 3.2-1.4-3-6.8 6.4-.3z' }));
    const tag = make('div', { class: 'tag' }), y = make('div', { class: 'y' }, ring, arrow, tag), x = make('div', { class: 'x' }, y), box = make('div', { class: 'box' }), all = make('div', { class: 'all' }, box, x);
    root.append(all); document.documentElement.append(host);
    held = injected.xnCursor = { host, all, x, y, ring, electron, arrow, tag, box, at: step.from, moves: [], effects: [] };
    all.animate([{ opacity: 0 }, { opacity: 1 }], 160);
  }
  // Above dialogs that were opened meanwhile.
  try { if (held.host.matches(':popover-open')) held.host.hidePopover(); held.host.showPopover(); } catch {}
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, place = el => new DOMMatrix(getComputedStyle(el).transform);
  const from = held.moves.length ? { x: place(held.x).m41, y: place(held.y).m42 } : held.at, far = Math.hypot(step.x - from.x, step.y - from.y);
  const time = calm || far < 2 || step.kind === 'keep' ? 0 : Math.min(420, 140 + far * .35);
  for (const old of [...held.moves, ...held.effects]) old.cancel();
  held.moves = []; held.effects = []; held.at = { x: step.x, y: step.y };
  held.x.style.transform = 'translateX(' + step.x + 'px)'; held.y.style.transform = 'translateY(' + step.y + 'px)';
  // The two directions ease a little differently, so the way is a curve as a hand draws it.
  if (time) held.moves = [held.x.animate([{ transform: 'translateX(' + from.x + 'px)' }, { transform: 'translateX(' + step.x + 'px)' }], { duration: time, easing: 'cubic-bezier(.3,.7,.2,1)' }),
    held.y.animate([{ transform: 'translateY(' + from.y + 'px)' }, { transform: 'translateY(' + step.y + 'px)' }], { duration: time, easing: 'cubic-bezier(.45,.2,.2,1)' })];
  const after = (el, frames, duration, delay = time) => held.effects.push(el.animate(frames, { duration, delay, fill: 'backwards' }));
  if (!calm && step.kind !== 'keep') after(held.electron, [{ offsetDistance: '0%' }, { offsetDistance: '200%' }], 1500, 0);
  if (step.kind === 'click') {
    after(held.ring, [{ transform: 'scale(1.9)', opacity: .15 }, { transform: 'scale(.5)', opacity: 1, offset: .55 }, { transform: 'scale(1)', opacity: 1 }], calm ? 1 : 460);
    after(held.arrow, [{ transform: 'scale(1)' }, { transform: 'scale(.78)', offset: .45 }, { transform: 'scale(1)' }], calm ? 1 : 260);
  }
  if (step.tag) { held.tag.textContent = step.tag; after(held.tag, [{ opacity: 0 }, { opacity: 1, offset: .1 }, { opacity: 1, offset: .8 }, { opacity: 0 }], 1300); }
  if (step.box) {
    Object.assign(held.box.style, { left: step.box.x - 3 + 'px', top: step.box.y - 3 + 'px', width: step.box.width + 6 + 'px', height: step.box.height + 6 + 'px' });
    after(held.box, [{ opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .6 }, { opacity: 0 }], 1100, time * .6);
  }
  held.all.style.opacity = '1'; held.all.style.visibility = 'visible';
  clearTimeout(held.dim); clearTimeout(held.leave);
  held.dim = setTimeout(() => { held.all.style.opacity = '.35'; }, ${DIM_MS});
  held.leave = setTimeout(() => { held.host.remove(); if (injected.xnCursor === held) injected.xnCursor = null; }, ${STILL_SHOWN_MS});
}`;
const HIDE = '(injected, hidden) => { if (injected.xnCursor) injected.xnCursor.all.style.visibility = hidden ? "hidden" : "visible"; }';
const DROP = 'injected => { if (injected.xnCursor) { clearTimeout(injected.xnCursor.leave); injected.xnCursor.host.remove(); injected.xnCursor = null; } }';

function createCursor({ state, actions, getWindow }) {
  /** Whether a person has the tab before them now. */
  function seen(tab) {
    if (state.attachedView !== tab.view || tab.stagedIn) return false;
    const win = getWindow?.();
    try { return Boolean(win) && !win.isDestroyed?.() && win.isMinimized?.() !== true && win.isVisible?.() !== false; } catch { return false; }
  }
  const draw = (tab, step) => { void actions.engineRead(tab, DRAW, [step], { timeoutMs: AHEAD_MS }).catch(() => {}); };

  /** Shows where the model is about to do something. Returns at once; the step itself never waits for it. */
  function pointAt(tab, { x, y, kind = 'move', tag = '', box = null }) {
    if (!tab.modelActs || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const from = tab.cursor ?? { x: 0, y: (tab.lastBounds?.height || 600) / 2 };
    tab.cursor = { x, y, at: Date.now() };
    if (seen(tab) && !tab.pendingDialog) draw(tab, { x, y, kind, tag: String(tag).slice(0, 24), box, from });
  }
  /** The same for an element that is ready to be used; its box is given in the coordinates of its own frame. */
  function pointAtElement(tab, at, kind, tag) {
    const box = at.box && at.local ? { x: at.box.x + at.x - at.local.x, y: at.box.y + at.y - at.local.y, width: at.box.width, height: at.box.height } : null;
    pointAt(tab, { x: at.x, y: at.y, kind, tag, box });
  }
  /** Something that is done where the pointer is already. */
  const tagAtCursor = (tab, tag) => { if (tab.cursor) pointAt(tab, { x: tab.cursor.x, y: tab.cursor.y, tag }); };
  /** A new page has no pointer yet: it stays where it was. */
  function keepCursor(tab) {
    if (tab.modelActs && tab.cursor && Date.now() - tab.cursor.at < STILL_SHOWN_MS && seen(tab) && !tab.pendingDialog) {
      void actions.engineRead(tab, `(injected, step) => { if (!injected.xnCursor?.host.isConnected) (${DRAW})(injected, step); }`, [{ x: tab.cursor.x, y: tab.cursor.y, kind: 'keep', from: tab.cursor }], { timeoutMs: AHEAD_MS }).catch(() => {});
    }
  }
  /** The person works here now. */
  function dropCursor(tab) {
    if (!tab.cursor) return;
    tab.cursor = null;
    if (tab.debuggerAttached && !tab.pendingDialog) void actions.engineRead(tab, DROP, [], { timeoutMs: AHEAD_MS }).catch(() => {});
  }
  /** Pictures show the page, not the pointer. */
  async function withoutCursor(tab, take) {
    if (!tab.cursor || tab.pendingDialog || !seen(tab)) return take();
    await actions.engineRead(tab, HIDE, [true], { timeoutMs: AHEAD_MS }).catch(() => {});
    try { return await take(); } finally { void actions.engineRead(tab, HIDE, [false], { timeoutMs: AHEAD_MS }).catch(() => {}); }
  }

  return { pointAt, pointAtElement, tagAtCursor, keepCursor, dropCursor, withoutCursor };
}

module.exports = { createCursor };
