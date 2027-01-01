'use strict';
/**
 * Playwright's page engine inside the in-app browser: one isolated world with the engine per frame, frames of other sites
 * included, and the page read as one tree whose refs stay with their elements.
 *
 * The engine itself is Playwright's injected script (Microsoft, Apache-2.0), unchanged, in vendor/; how frames are joined
 * (`f1e2` refs, child trees under their iframe) follows its server side.
 */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { IabError } = require('./iab-shared.cjs');
const { isStaleContextError } = require('./iab-helpers.cjs');

const MAX_FRAMES = 16;
const MAX_FRAME_DEPTH = 4;
/** A page that has just come may still be waiting for what its frames show. */
const FRAME_WAIT_MS = 700;
const REF_RE = /^(?:f(\d+))?e\d+$/;
const SENSITIVE = '(?:^|\\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(?:-month|-year)?)(?:\\s|$)';

let engineSource = null;
const engine = () => (engineSource ??= readFileSync(join(__dirname, 'vendor', 'playwright-injected.txt'), 'utf8'));
const install = frameSeq => `(() => {
  const module = {};
  ${engine()}
  const injected = new (module.exports.InjectedScript())(globalThis, { isUnderTest: false, sdkLanguage: 'javascript', frameSeq: ${frameSeq}, testIdAttributeName: 'data-testid', stableRafCount: 1, browserName: 'chromium', shouldPrependErrorPrefix: false, isUtilityWorld: true, customEngines: [] });
  const secret = new RegExp(${JSON.stringify(SENSITIVE)}, 'i');
  injected.xnSecret = node => {
    const el = node && node.nodeType === 1 ? (node.tagName === 'LABEL' && node.control ? node.control : node) : null;
    return Boolean(el) && (String(el.getAttribute('type') || '').toLowerCase() === 'password' || String(el.type || '').toLowerCase() === 'password' || secret.test(el.getAttribute('autocomplete') || ''));
  };
  // Every ref that was given out, also of elements that are out of view by now. A ref ends with its element, or when the
  // engine gives the element another one because it became something else.
  const given = new Map();
  injected.xnKeep = info => {
    for (const [ref, { element }] of info) given.set(ref, new WeakRef(element));
    if (given.size > 30000) for (const [ref, held] of given) if (!held.deref()?.isConnected) given.delete(ref);
  };
  injected.xnFind = ref => { const el = given.get(ref)?.deref(); return el && el.isConnected && el._ariaRef?.ref === ref ? el : null; };
  // Of a large page only the part near the view is walked through: the engine passes over children that seem to sit in a slot
  // elsewhere, so the far ones say that of themselves for as long as it reads. Only this world sees that; the page does not.
  injected.xnNear = () => {
    const all = document.querySelectorAll('*');
    if (all.length <= 2500) return { above: 0, below: 0, done: () => {} };
    const top = -innerHeight / 2, bottom = innerHeight * 1.5, near = new Set([document.documentElement, document.body]), far = [];
    let above = 0, below = 0;
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (r.bottom > top && r.top < bottom) { for (let up = el; up && !near.has(up); up = up.parentElement) near.add(up); }
      else if (!el.childElementCount) { if (r.top >= bottom) below += 1; else above += 1; }
    }
    // What gives a control its name stays whole, or the name and the ref would change with every scroll.
    const named = 'a,button,label,summary,option,td,th,tr,h1,h2,h3,h4,h5,h6,[role=button],[role=link],[role=option],[role=row],[role=cell],[role=gridcell],[role=tab],[role=treeitem],[role=checkbox],[role=radio],[role=switch],[role^=menuitem],[role=heading]';
    for (const el of all) if (!near.has(el) && near.has(el.parentElement) && !el.parentElement.closest(named)) { Object.defineProperty(el, 'assignedSlot', { value: el, configurable: true }); far.push(el); }
    return { above, below, done: () => { for (const el of far) delete el.assignedSlot; } };
  };
  // What was put over the page: search boxes, menus and dialogs hang at the very end of most documents, where a list with a
  // limit never gets to. They are known by lying on top of something else; bars at the top edge and the page itself are not meant.
  injected.xnLayers = () => {
    const w = innerWidth, h = innerHeight, all = document.body ? document.body.getElementsByTagName('*').length : 0, found = [];
    // Something to read or to use, not just the box it stands in.
    const speaks = (el, x, y) => /^(?:IMG|INPUT|BUTTON|SELECT|TEXTAREA|VIDEO|CANVAS|IFRAME|SVG|PATH|A)$/i.test(el.tagName) || [...el.childNodes].some(node => {
      if (node.nodeType !== 3 || !node.nodeValue.trim()) return false;
      const words = document.createRange(); words.selectNodeContents(node);
      return [...words.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    });
    const open = el => { try { return el.matches(':modal, :popover-open'); } catch { return false; } };
    const look = (parent, depth, aside) => {
      for (const el of parent.children) {
        if (found.length >= 4) return;
        // A control is no layer, though many a box is an invisible one that lies over its label.
        if (/^(?:SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT|INPUT|SELECT|TEXTAREA|BUTTON|A|LABEL|IMG|VIDEO|CANVAS)$/.test(el.tagName)) continue;
        const s = getComputedStyle(el); if (s.display === 'none') continue;
        const size = el.getElementsByTagName('*').length, apart = aside || (depth === 0 && size < all / 2);
        if (size < all / 2 && (s.position === 'fixed' || (s.position === 'absolute' && apart) || open(el))) {
          const r = el.getBoundingClientRect(), left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(w, r.right), bottom = Math.min(h, r.bottom);
          if (right - left >= 24 && bottom - top >= 16 && !(r.top <= 1 && right - left > w * .9 && bottom - top < h / 4)) {
            const spot = (fx, fy) => [left + (right - left) * fx, top + (bottom - top) * fy], under = (fx, fy) => document.elementsFromPoint(...spot(fx, fy)), strange = list => list.filter(other => !el.contains(other) && !other.contains(el)), middle = under(.5, .5);
            // What hangs beside the page itself lies over it anywhere; what belongs to the page, like a list of contents at its
            // side, only if it covers something that says something.
            const whole = [[.5, .5], [.1, .15], [.9, .15], [.1, .85], [.9, .85]].every(([a, b]) => { const hit = document.elementFromPoint(a * w, b * h); return hit && el.contains(hit); });
            if (middle.length && el.contains(middle[0]) && (open(el) || (apart ? whole || strange(middle).length > 0 : [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]].some(([fx, fy]) => strange(under(fx, fy)).some(other => speaks(other, ...spot(fx, fy))))))) {
              found.push({ el, whole }); continue;
            }
          }
        }
        if (depth < 5) look(el, depth + 1, apart);
      }
    };
    if (document.body) look(document.body, 0, false);
    return found;
  };
  injected.xnFocus = () => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };
  return injected;
})()`;

// Runs in the page. Secret values never leave it: the field is marked, its text is dropped.
const READ_TREE = `(injected, whole, top) => {
  const root = document.body || document.documentElement;
  if (!root) return { json: [], frames: [] };
  const part = whole ? { above: 0, below: 0, done() {} } : injected.xnNear();
  let taken; try { taken = injected.ariaSnapshotJSON(root, { mode: 'ai', boxes: true }); } finally { part.done(); }
  const info = injected._lastAriaSnapshotForQuery.info, secrets = new Set();
  const fields = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
  injected.xnKeep(info);
  const listed = new Set();
  const visit = node => {
    if (typeof node === 'string') return;
    if (node.ref) listed.add(node.ref);
    if (fields.has(node.role) && typeof node.text === 'string') {
      const found = node.ref ? info.get(node.ref) : null;
      if (!found || injected.xnSecret(found.element)) { node.text = '\\u2022'; if (node.ref) secrets.add(node.ref); }
    }
    for (const child of node.children || []) visit(child);
  };
  taken.json.forEach(visit);
  const layers = (top ? injected.xnLayers() : []).map(({ el, whole }) => {
    const refs = [], tops = [];
    for (const [ref, { element }] of info) if (listed.has(ref) && el.contains(element) && !tops.some(held => held.contains(element))) { tops.push(element); refs.push(ref); }
    return { refs, whole };
  }).filter(layer => layer.refs.length);
  const frames = [];
  for (const ref of taken.iframeRefs) {
    const frame = info.get(ref)?.element;
    if (!frame || !(ref in taken.iframeDepths)) continue;
    const r = frame.getBoundingClientRect(), s = getComputedStyle(frame);
    if (r.width < 2 || r.height < 2) continue;
    frames.push({ ref, filled: Boolean(frame.getAttribute('src')) && r.bottom > 0 && r.top < innerHeight && r.width > 40 && r.height > 40, x: r.left + frame.clientLeft + (parseFloat(s.paddingLeft) || 0), y: r.top + frame.clientTop + (parseFloat(s.paddingTop) || 0) });
  }
  return { blank: document.readyState === 'loading' || location.href === 'about:blank', json: taken.json, layers, frames, masked: [...secrets], width: innerWidth, height: innerHeight, above: part.above, below: part.below };
}`;

function createEngine({ actions }) {
  /** What is known of the frames of a tab. It is thrown away with the page. */
  const of = tab => (tab.engine ??= { sessions: new Map(), worlds: new Map(), opening: new Map(), seqs: new Map(), frames: new Map(), next: 1 });

  function forgetWorlds(tab, { sessionId, contextId } = {}) {
    const known = of(tab);
    for (const [frameId, world] of known.worlds) {
      if ((sessionId === undefined || world.sessionId === sessionId) && (contextId === undefined || world.contextId === contextId)) known.worlds.delete(frameId);
    }
  }
  function forgetPage(tab) { tab.engine = { ...of(tab), worlds: new Map(), opening: new Map(), seqs: new Map(), frames: new Map(), next: 1 }; }

  /** Frames of other sites have a process of their own and answer through a session of their own. */
  async function watchFrames(tab, sessionId) {
    const filter = [{ type: 'iframe', exclude: false }, { exclude: true }];
    await actions.sendCdp(tab, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter }, 5000, sessionId).catch(() => {});
  }
  function noteTargetEvent(tab, method, params, sessionId) {
    const known = of(tab);
    if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe') {
      known.sessions.set(params.targetInfo.targetId, params.sessionId);
      for (const [wanted, how] of [['Page.enable', {}], ['Runtime.enable', {}], ['Emulation.setFocusEmulationEnabled', { enabled: true }]]) void actions.sendCdp(tab, wanted, how, 5000, params.sessionId).catch(() => {});
      void watchFrames(tab, params.sessionId);
      return true;
    }
    if (method === 'Target.detachedFromTarget') {
      for (const [target, session] of known.sessions) if (session === params.sessionId) known.sessions.delete(target);
      forgetWorlds(tab, { sessionId: params.sessionId });
      return true;
    }
    if (method === 'Runtime.executionContextDestroyed') forgetWorlds(tab, { sessionId, contextId: params.executionContextId });
    else if (method === 'Runtime.executionContextsCleared') forgetWorlds(tab, { sessionId });
    return sessionId !== undefined;
  }

  async function openWorld(tab, frame) {
    const known = of(tab), held = known.worlds.get(frame.frameId);
    if (held) return held;
    const coming = known.opening.get(frame.frameId);
    if (coming) return coming;
    const opening = (async () => {
      const created = await actions.sendCdp(tab, 'Page.createIsolatedWorld', { frameId: frame.frameId, worldName: 'xueness-iab-engine', grantUniveralAccess: false }, 5000, frame.sessionId);
      const contextId = created?.executionContextId;
      if (!Number.isInteger(contextId)) throw new IabError('isolated world unavailable', 500);
      const made = await actions.sendCdp(tab, 'Runtime.evaluate', { expression: install(frame.seq), contextId, returnByValue: false }, 8000, frame.sessionId);
      if (!made?.result?.objectId) throw new IabError('page engine unavailable', 500);
      const world = { ...frame, contextId, injected: made.result.objectId };
      if (tab.engine === known) known.worlds.set(frame.frameId, world);
      return world;
    })();
    known.opening.set(frame.frameId, opening);
    try { return await opening; } finally { known.opening.delete(frame.frameId); }
  }

  async function mainWorld(tab) {
    const known = of(tab);
    for (const world of known.worlds.values()) if (world.seq === 0) return world;
    const tree = await actions.sendCdp(tab, 'Page.getFrameTree', {}, 5000);
    const frameId = tree?.frameTree?.frame?.id;
    if (typeof frameId !== 'string') throw new IabError('main frame unavailable', 500);
    return openWorld(tab, { frameId, seq: 0, parent: null, sessionId: undefined });
  }

  /** Runs `(injected, ...args) => ...` in a frame. Arguments that are handles are given as `{ handle }`. */
  async function call(tab, world, source, args = [], { handle = false, timeoutMs = 8000, gesture = false } = {}) {
    const answer = await actions.sendCdp(tab, 'Runtime.callFunctionOn', {
      objectId: world.injected, functionDeclaration: `function(...args) { return (${source})(this, ...args); }`,
      arguments: args.map(value => value && typeof value === 'object' && typeof value.handle === 'string' ? { objectId: value.handle } : { value }),
      returnByValue: !handle, awaitPromise: true, userGesture: gesture,
    }, timeoutMs, world.sessionId);
    if (answer?.exceptionDetails) {
      const said = String(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text || 'page script failed').split('\n')[0];
      throw new IabError(said.replace(/^Error: /u, '').slice(0, 300), 400);
    }
    return handle ? answer?.result?.objectId ?? null : answer?.result?.value;
  }
  /** The same in the main frame, once more in the new page when the old one went away meanwhile. For reading only. */
  async function read(tab, source, args, opts) {
    for (let again = false; ; again = true) {
      const world = await mainWorld(tab);
      try { return await call(tab, world, source, args, opts); }
      catch (error) { if (again || !isStaleContextError(error)) throw error; forgetWorlds(tab, { contextId: world.contextId, sessionId: world.sessionId }); }
    }
  }

  /** The frame an iframe element shows, with a number of its own that its refs carry. */
  async function childWorld(tab, parent, element) {
    const described = await actions.sendCdp(tab, 'DOM.describeNode', { objectId: element }, 3000, parent.sessionId);
    const frameId = described?.node?.frameId, known = of(tab);
    if (typeof frameId !== 'string') return null;
    let seq = known.seqs.get(frameId);
    if (seq === undefined) { seq = known.next++; known.seqs.set(frameId, seq); }
    const frame = { frameId, seq, parent: parent.seq, sessionId: known.sessions.get(frameId) ?? parent.sessionId };
    known.frames.set(seq, frame);
    try { return await openWorld(tab, frame); }
    catch (error) {
      // Its own session may still be on its way.
      for (let wait = 0; wait < 10 && !known.sessions.has(frameId); wait += 1) await new Promise(done => setTimeout(done, 30));
      if (!known.sessions.has(frameId)) throw error;
      frame.sessionId = known.sessions.get(frameId);
      return openWorld(tab, frame);
    }
  }

  const shift = (nodes, dx, dy) => { for (const node of nodes) if (node && typeof node === 'object') { if (node.box) { node.box.x += dx; node.box.y += dy; } if (node.children) shift(node.children, dx, dy); } };
  const nodeOf = (nodes, ref) => { for (const node of nodes) { if (!node || typeof node !== 'object') continue; if (node.ref === ref) return node; const found = node.children && nodeOf(node.children, ref); if (found) return found; } return null; };

  async function readFrame(tab, world, budget, depth) {
    const taken = await call(tab, world, READ_TREE, [budget.whole, depth === 0]);
    const masked = [...(taken.masked || [])];
    await Promise.all((taken.frames || []).map(async frame => {
      if (depth >= MAX_FRAME_DEPTH || budget.frames <= 0) return;
      budget.frames -= 1;
      try {
        const element = await call(tab, world, '(injected, ref) => injected._lastAriaSnapshotForQuery.info.get(ref)?.element ?? null', [frame.ref], { handle: true });
        const child = element && await childWorld(tab, world, element);
        if (!child) return;
        let inner = await readFrame(tab, child, budget, depth + 1);
        while (frame.filled && inner.blank && !tab.pendingDialog && Date.now() < budget.until) {
          await new Promise(done => setTimeout(done, 50));
          const later = await childWorld(tab, world, element).catch(() => null);
          if (later) inner = await readFrame(tab, later, budget, depth + 1).catch(() => inner);
        }
        shift(inner.nodes, frame.x, frame.y);
        const owner = nodeOf(taken.json, frame.ref);
        if (owner) owner.children = inner.nodes;
        masked.push(...inner.masked);
      } catch { /* a frame that goes away or refuses is shown empty */ }
    }));
    return { blank: taken.blank === true, nodes: taken.json, layers: taken.layers, masked, width: taken.width, height: taken.height, above: taken.above, below: taken.below };
  }

  /** The whole page as Playwright's AI snapshot has it, with boxes in page coordinates and the refs of secret fields. */
  async function readTree(tab, { whole = false } = {}) {
    for (let again = false; ; again = true) {
      const world = await mainWorld(tab);
      try { return await readFrame(tab, world, { frames: MAX_FRAMES, whole, until: Date.now() + FRAME_WAIT_MS }, 0); }
      catch (error) { if (again || !isStaleContextError(error)) throw error; forgetWorlds(tab, { contextId: world.contextId, sessionId: world.sessionId }); }
    }
  }

  /** The element a ref or a selector names, as it is now: `{ world, element }`, or null when it is gone. */
  async function find(tab, { ref, selector }) {
    if (ref !== undefined) {
      const at = REF_RE.exec(String(ref));
      if (!at) throw new IabError('invalid ref', 400);
      const frame = at[1] ? of(tab).frames.get(Number(at[1])) : null;
      if (at[1] && !frame) return null;
      const world = frame ? await openWorld(tab, frame) : await mainWorld(tab);
      const element = await call(tab, world, '(injected, ref) => injected.xnFind(ref)', [ref], { handle: true });
      return element ? { world, element } : null;
    }
    const worlds = [await mainWorld(tab)];
    for (const frame of of(tab).frames.values()) { const world = await openWorld(tab, frame).catch(() => null); if (world) worlds.push(world); }
    for (const world of worlds) {
      const element = await call(tab, world, '(injected, selector) => injected.querySelector(injected.parseSelector(selector), document, false) || null', [selector], { handle: true });
      if (element) return { world, element };
    }
    return null;
  }

  const worldOf = (tab, seq) => (seq === 0 ? mainWorld(tab) : openWorld(tab, of(tab).frames.get(seq)));
  const release = (tab, found) => { if (found?.element) void actions.sendCdp(tab, 'Runtime.releaseObject', { objectId: found.element }, 2000, found.world.sessionId).catch(() => {}); };

  return { engineCall: call, engineRead: read, readTree, findElement: find, worldOf, childWorld, watchFrames, noteTargetEvent, forgetPage, forgetWorlds, releaseElement: release };
}

module.exports = { createEngine, REF_RE };
