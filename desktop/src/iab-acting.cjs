'use strict';
/**
 * Acting on an element of a page the way a person could: it has to be there, to be seen, to be usable, to hold still and to
 * be what lies under the pointer; only then it gets real input. The checks are those of Playwright's engine
 * (iab-engine.cjs) and their order is Playwright's as well; so is what a drag does step by step.
 */
const { IabError, clampInt } = require('./iab-shared.cjs');
const { parseModifiers, parseKeyChord } = require('./iab-helpers.cjs');

const PATIENCE_MS = 2000;
const PAUSES = [0, 20, 60, 120, 250, 400];
const DRAG_STEPS = 10;
const CREDENTIAL = 'credential field: ask the user to type it themselves';
const GONE = 'ref not found; take a new snapshot';
const sleep = ms => new Promise(done => setTimeout(done, ms));

// Where to point, in the frame's own coordinates, and what lies there instead, if anything does.
const PROBE = `async (injected, given, want) => {
  let el = given;
  if (!el.isConnected) return { fail: 'gone' };
  // A box drawn by its label: the real input is hidden, the label is what a person clicks.
  if (want.label && el.labels && el.labels.length && !injected.utils.isElementVisible(el)) el = [...el.labels].find(label => injected.utils.isElementVisible(label)) || el;
  const before = el.getBoundingClientRect();
  if (before.top < 0 || before.left < 0 || before.bottom > innerHeight || before.right > innerWidth) {
    if (el.scrollIntoViewIfNeeded) el.scrollIntoViewIfNeeded(true); else el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }
  const states = injected.checkElementStates(el, want.states);
  // A page that is not painted has no animation frames: what does not answer is taken as standing still.
  const wrong = await Promise.race([states, new Promise(done => setTimeout(done, 400, undefined))]);
  if (wrong === 'error:notconnected') return { fail: 'gone' };
  if (wrong) return { fail: wrong.missingState };
  const at = { secret: injected.xnSecret(el), tag: el.tagName };
  const rects = [...el.getClientRects()].map(r => ({ left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(innerWidth, r.right), bottom: Math.min(innerHeight, r.bottom) })).filter(r => r.right - r.left >= 1 && r.bottom - r.top >= 1);
  if (!rects.length) return { fail: 'outside' };
  const box = el.getBoundingClientRect(); at.box = { x: box.left, y: box.top, width: box.width, height: box.height };
  const spots = []; for (const r of rects.slice(0, 4)) for (const [fx, fy] of [[.5, .5], [.2, .5], [.8, .5], [.5, .2], [.5, .8]]) spots.push({ x: r.left + (r.right - r.left) * fx, y: r.top + (r.bottom - r.top) * fy });
  if (!want.hit) return { ...at, ...spots[0] };
  const aim = injected.retarget(el, 'button-link') || el;
  for (const spot of spots) if (injected.expectHitTarget(spot, aim) === 'done') return { ...at, ...spot };
  const over = document.elementsFromPoint(spots[0].x, spots[0].y)[0], word = text => String(text || '').replace(/[^\\w-]+/g, ' ').trim().slice(0, 40);
  return { fail: 'covered', by: over ? [over.tagName.toLowerCase(), over.id && 'id ' + word(over.id), over.getAttribute('role') && 'role ' + word(over.getAttribute('role'))].filter(Boolean).join(', ') : '' };
}`;
// A point of a frame as a point of the page around it; the frame has to be in view and uncovered there, too.
const OUTWARD = `(injected, frame, p, hit) => {
  const r = frame.getBoundingClientRect(), s = getComputedStyle(frame);
  const at = { x: r.left + frame.clientLeft + (parseFloat(s.paddingLeft) || 0) + p.x, y: r.top + frame.clientTop + (parseFloat(s.paddingTop) || 0) + p.y };
  if (at.x < 0 || at.y < 0 || at.x >= innerWidth || at.y >= innerHeight) { scrollBy({ left: at.x - innerWidth / 2, top: at.y - innerHeight / 2, behavior: 'instant' }); return { moved: true }; }
  return hit && injected.expectHitTarget(at, frame) !== 'done' ? { covered: true } : at;
}`;

function createActing({ actions }) {
  const problem = (probe, name) => probe.fail === 'gone' ? GONE : probe.fail === 'enabled' ? 'target is disabled' : probe.fail === 'editable' ? 'target is read-only'
    : probe.fail === 'covered' ? `target is covered by another element${probe.by ? ` (${probe.by})` : ''}; dismiss it and take a new snapshot` : probe.fail === 'stable' ? 'target keeps moving; try again' : `${name || 'target'} is not visible`;

  async function outward(tab, world, point, hit) {
    let at = point, seq = world.seq;
    while (seq !== 0) {
      const frame = tab.engine.frames.get(seq);
      if (!frame) return { fail: 'gone' };
      const parent = await actions.worldOf(tab, frame.parent);
      const owner = await actions.sendCdp(tab, 'DOM.getFrameOwner', { frameId: frame.frameId }, 3000, parent.sessionId);
      const element = (await actions.sendCdp(tab, 'DOM.resolveNode', { backendNodeId: owner.backendNodeId, executionContextId: parent.contextId }, 3000, parent.sessionId))?.object?.objectId;
      if (!element) return { fail: 'gone' };
      const next = await actions.engineCall(tab, parent, OUTWARD, [{ handle: element }, at, hit]);
      if (next.moved) return { fail: 'outside' };
      if (next.covered) return { fail: 'covered', by: '' };
      at = next; seq = frame.parent;
    }
    return at;
  }

  /** Waits until the element can take the action, and says where; or why it cannot. */
  async function ready(tab, target, want) {
    const deadline = Date.now() + PATIENCE_MS;
    let last = { fail: 'gone' };
    for (let attempt = 0; ; attempt += 1) {
      const found = await actions.findElement(tab, target);
      // An element that is gone does not come back under its ref.
      if (!found) throw new IabError(target.ref !== undefined ? GONE : 'no element fits this selector; take a new snapshot', 400);
      last = await actions.engineCall(tab, found.world, PROBE, [{ handle: found.element }, { states: ['visible', 'enabled', 'stable'], hit: true, ...want }]);
      if (!last.fail) {
        const page = await outward(tab, found.world, { x: last.x, y: last.y }, want?.hit !== false);
        if (!page.fail) return { ...found, local: { x: last.x, y: last.y }, x: page.x, y: page.y, secret: last.secret, tag: last.tag, box: last.box };
        last = page;
      }
      actions.releaseElement(tab, found);
      if (Date.now() >= deadline) throw new IabError(problem(last), 409);
      await sleep(PAUSES[Math.min(attempt + 1, PAUSES.length - 1)]);
    }
  }

  const mouse = (tab, type, x, y, more = {}) => actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type, x, y, pointerType: 'mouse', ...more });
  const BUTTONS = { left: 1, right: 2, middle: 4 };

  async function press(tab, at, { button = 'left', clickCount = 1, modifiers = 0 }) {
    await mouse(tab, 'mouseMoved', at.x, at.y, { modifiers });
    for (let step = 1; step <= clickCount; step += 1) {
      await mouse(tab, 'mousePressed', at.x, at.y, { button, buttons: BUTTONS[button], clickCount: step, modifiers });
      await mouse(tab, 'mouseReleased', at.x, at.y, { button, buttons: 0, clickCount: step, modifiers });
    }
  }

  /** A click that cannot land on anything else: the page drops it when another element gets under the pointer meanwhile. */
  async function click(tab, target, options = {}, want = {}) {
    for (let again = 0; ; again += 1) {
      const at = await ready(tab, target, { label: true, ...want });
      const guard = await actions.engineCall(tab, at.world, `(injected, el, p) => {
        const aim = el.labels && el.labels.length && !injected.utils.isElementVisible(el) ? [...el.labels].find(label => injected.utils.isElementVisible(label)) || el : el;
        const held = injected.setupHitTargetInterceptor(aim, 'mouse', p, false); return typeof held === 'string' ? { stop: () => held } : held; }`, [{ handle: at.element }, at.local], { handle: true });
      actions.pointAtElement(tab, at, 'click', options.button === 'right' ? '\u2261' : options.clickCount > 1 ? '\u00d7' + options.clickCount : '');
      await press(tab, at, options);
      // No answer: the click has led to another page, which is an answer as well.
      const verdict = tab.pendingDialog ? 'done' : await actions.untilDialog(tab, actions.sendCdp(tab, 'Runtime.callFunctionOn', { objectId: guard, functionDeclaration: 'function() { return this.stop(); }', returnByValue: true }, 1500, at.world.sessionId).then(reply => reply?.result?.value, () => 'done'));
      if (verdict === undefined || verdict === 'done') return at;
      if (again >= 2) throw new IabError(problem({ fail: 'covered', by: '' }), 409);
    }
  }

  /** Whether what is typed now would go into a secret field. The focus is followed from the page down into its frames. */
  async function focusedSecret(tab) {
    let world = await actions.worldOf(tab, 0);
    for (let depth = 0; depth < 6; depth += 1) {
      const held = await actions.engineCall(tab, world, 'injected => { const el = injected.xnFocus(); return !el ? { secret: false } : /^I?FRAME$/.test(el.tagName) ? { frame: true } : { secret: injected.xnSecret(el) }; }').catch(() => ({ secret: true }));
      if (!held.frame) return held.secret === true;
      const element = await actions.engineCall(tab, world, 'injected => injected.xnFocus()', [], { handle: true });
      world = element ? await actions.childWorld(tab, world, element).catch(() => null) : null;
      // A frame that cannot be looked into is not typed into.
      if (!world) return true;
    }
    return true;
  }
  const refuseSecret = async (tab, guard) => { if (guard && await focusedSecret(tab)) throw new IabError(CREDENTIAL, 403); };

  async function key(tab, chord) {
    const spec = parseKeyChord(chord);
    const base = { key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.windowsVirtualKeyCode, nativeVirtualKeyCode: spec.windowsVirtualKeyCode, modifiers: spec.modifiers };
    // On a Mac editing shortcuts are commands of the system, not of the page.
    const command = process.platform === 'darwin' && spec.modifiers === 4 ? { KeyA: 'selectAll', KeyC: 'copy', KeyV: 'paste', KeyX: 'cut', KeyZ: 'undo' }[spec.code] : undefined;
    await actions.sendCdp(tab, 'Input.dispatchKeyEvent', { ...base, type: spec.text ? 'keyDown' : 'rawKeyDown', ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}), ...(command ? { commands: [command] } : {}) });
    await actions.sendCdp(tab, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }
  const insert = (tab, text) => actions.sendCdp(tab, 'Input.insertText', { text });

  async function fill(tab, target, text, guard) {
    const at = await ready(tab, target, { states: ['visible', 'enabled', 'editable'], hit: false });
    if (guard && at.secret) throw new IabError(CREDENTIAL, 403);
    actions.pointAtElement(tab, at, 'click', 'Aa\u2026');
    const kind = await actions.engineCall(tab, at.world, '(injected, el, text) => injected.fill(el, text)', [{ handle: at.element }, text]).catch(error => { throw /cannot be filled|not an <input>|Malformed|Cannot type/u.test(error.message) ? new IabError('action does not fit this element', 400) : error; });
    if (kind === 'error:notconnected') throw new IabError(GONE, 409);
    if (kind === 'needsinput') { await refuseSecret(tab, guard); if (text) await insert(tab, text); else await key(tab, 'Delete'); }
    return at;
  }

  async function type(tab, target, { text, clear, delayMs, guard, signal }) {
    if (target) {
      if (clear) await fill(tab, target, '', guard);
      else {
        const at = await ready(tab, target, { states: ['visible', 'enabled', 'stable'] });
        if (guard && at.secret) throw new IabError(CREDENTIAL, 403);
        await click(tab, target);
      }
    }
    await refuseSecret(tab, guard);
    actions.tagAtCursor(tab, 'Aa\u2026');
    const letters = Array.from(text), pause = letters.length <= 300 ? clampInt(delayMs, 8, 0, 200) : 0, deadline = Date.now() + 8000;
    for (let i = 0; i < letters.length; i += 1) {
      if (signal?.aborted || tab.webContents?.isDestroyed?.()) throw new IabError('input aborted', 499);
      if (tab.pendingDialog) return;
      if (Date.now() > deadline) { await insert(tab, letters.slice(i).join('')); break; }
      // Letters a keyboard has come as keys, because pages listen for those; everything else as text.
      if (/^[A-Za-z0-9 ]$/u.test(letters[i])) await key(tab, letters[i] === ' ' ? 'Space' : letters[i]);
      else if (letters[i] === '\n') await key(tab, 'Enter');
      else await insert(tab, letters[i]);
      if (pause) await sleep(pause);
    }
  }

  /** Ticks or clears a box by clicking it, which is the only way a page with a mind of its own notices. */
  async function check(tab, target, wanted) {
    const state = async () => {
      const found = await actions.findElement(tab, target);
      if (!found) return null;
      const held = await actions.engineCall(tab, found.world, "(injected, el) => { const held = injected.elementState(el, 'checked'); return { on: held.matches, radio: held.isRadio === true }; }", [{ handle: found.element }]).catch(() => { throw new IabError('action does not fit this element', 400); });
      actions.releaseElement(tab, found);
      return held;
    };
    const before = await state();
    if (!before) throw new IabError(GONE, 409);
    if (before.on === wanted) return;
    if (!wanted && before.radio) throw new IabError('a chosen radio button cannot be cleared; choose another one', 400);
    await click(tab, target);
    const after = tab.pendingDialog ? null : await state().catch(() => null);
    if (after && after.on !== wanted) { await sleep(150); const late = await state().catch(() => null); if (late && late.on !== wanted) throw new IabError('the box did not change when it was clicked', 409); }
  }

  async function choose(tab, target, values) {
    const at = await ready(tab, target, { states: ['visible', 'enabled'], hit: false });
    actions.pointAtElement(tab, at, 'click', '\u25be');
    const done = await actions.engineCall(tab, at.world, `(injected, el, values) => {
      const list = injected.retarget(el, 'follow-label');
      if (!list || list.nodeName !== 'SELECT') return { fits: false };
      const result = injected.selectOptions(el, values.map(value => ({ valueOrLabel: value })));
      return { fits: true, result, options: [...list.options].slice(0, 30).map(option => option.label.replace(/\\s+/g, ' ').trim().slice(0, 60)) };
    }`, [{ handle: at.element }, values]);
    if (!done.fits) throw new IabError('action does not fit this element', 400);
    if (done.result === 'error:notconnected') throw new IabError(GONE, 409);
    if (done.result === 'error:optionnotenabled') throw new IabError('target is disabled', 409);
    if (typeof done.result === 'string') throw new IabError(`option not found; the list has: ${done.options.map(option => JSON.stringify(option)).join(', ')}`, 422);
    return at;
  }

  async function scrollState(tab, found) {
    const place = `(injected, el) => { let box = el; while (box && box !== document.documentElement && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement; return [scrollX, scrollY, box ? box.scrollTop : 0, box ? box.scrollLeft : 0].map(Math.round).join(); }`;
    return found ? actions.engineCall(tab, found.world, place, [{ handle: found.element }]).catch(() => '') : actions.engineRead(tab, '() => [scrollX, scrollY].map(Math.round).join()').catch(() => '');
  }
  async function scroll(tab, target, { deltaX, deltaY, intoView, view }) {
    const at = target ? await ready(tab, target, { states: ['visible'], hit: false }) : { x: view.width / 2, y: view.height / 2 };
    const arrow = Math.abs(deltaX) > Math.abs(deltaY) ? (deltaX > 0 ? '\u2192' : '\u2190') : deltaY < 0 ? '\u2191' : '\u2193';
    actions.pointAt(tab, { x: at.x, y: at.y, tag: intoView ? '' : arrow });
    if (intoView) return at;
    const held = target ? at : null, before = await scrollState(tab, held);
    await mouse(tab, 'mouseMoved', at.x, at.y);
    await mouse(tab, 'mouseWheel', at.x, at.y, { deltaX, deltaY });
    // Pages scroll smoothly: the place is read once it stays the same.
    for (let last = before, i = 0, still = 0; i < 24 && still < 2; i += 1) { await sleep(30); const now = await scrollState(tab, held); still = now === last && (now !== before || i >= 5) ? still + 1 : 0; last = now; }
    return at;
  }

  // Tells whether the page begins a drag of the browser's own kind with this movement (Playwright's DragManager).
  const WATCH_DRAG = `() => { let drag = null, started = Promise.resolve(false); const seen = event => { drag = event; };
    const moved = () => { started = new Promise(done => { addEventListener('dragstart', seen, { once: true, capture: true }); setTimeout(() => done(drag ? !drag.defaultPrevented : false), 0); }); };
    addEventListener('mousemove', moved, { once: true, capture: true });
    return { stop: async () => { const began = await started; removeEventListener('mousemove', moved, { capture: true }); removeEventListener('dragstart', seen, { capture: true }); return began; } }; }`;
  async function drag(tab, from, to, view) {
    const place = async end => end.x !== undefined ? { x: end.x, y: end.y, world: await actions.worldOf(tab, 0) } : ready(tab, end, { states: ['visible', 'stable'] });
    const start = await place(from);
    await actions.sendCdp(tab, 'Input.setInterceptDrags', { enabled: true }, 3000, start.world.sessionId);
    let held = null;
    const caught = new Promise(done => { tab.onDrag = done; });
    try {
      actions.pointAtElement(tab, start, 'click', '');
      await mouse(tab, 'mouseMoved', start.x, start.y);
      await mouse(tab, 'mousePressed', start.x, start.y, { button: 'left', buttons: 1, clickCount: 1 });
      const watch = await actions.engineCall(tab, start.world, WATCH_DRAG, [], { handle: true }).catch(() => null);
      const nudge = { x: start.x + (start.x + 12 < view.width ? 12 : -12), y: start.y + (start.y + 6 < view.height ? 6 : -6) };
      await mouse(tab, 'mouseMoved', nudge.x, nudge.y, { button: 'left', buttons: 1 });
      const began = watch ? await actions.sendCdp(tab, 'Runtime.callFunctionOn', { objectId: watch, functionDeclaration: 'function() { return this.stop(); }', awaitPromise: true, returnByValue: true }, 1500, start.world.sessionId).then(reply => reply?.result?.value === true, () => false) : false;
      if (began) held = await Promise.race([caught, sleep(1000).then(() => null)]);
      const end = await place(to);
      actions.pointAtElement(tab, end, 'move', '');
      const carry = (type, x, y) => actions.sendCdp(tab, 'Input.dispatchDragEvent', { type, x, y, data: held, modifiers: 0 });
      if (held) await carry('dragEnter', nudge.x, nudge.y);
      for (let step = 1; step <= DRAG_STEPS; step += 1) {
        const x = nudge.x + (end.x - nudge.x) * step / DRAG_STEPS, y = nudge.y + (end.y - nudge.y) * step / DRAG_STEPS;
        if (held) await carry('dragOver', x, y); else await mouse(tab, 'mouseMoved', x, y, { button: 'left', buttons: 1 });
        await sleep(12);
      }
      if (held) await carry('drop', end.x, end.y);
      await mouse(tab, 'mouseReleased', end.x, end.y, { button: 'left', buttons: 0, clickCount: 1 });
      return end;
    } catch (error) { await mouse(tab, 'mouseReleased', start.x, start.y, { button: 'left', buttons: 0, clickCount: 1 }).catch(() => {}); throw error; }
    finally { tab.onDrag = null; await actions.sendCdp(tab, 'Input.setInterceptDrags', { enabled: false }, 3000, start.world.sessionId).catch(() => {}); }
  }

  async function upload(tab, target, files) {
    let node, sessionId;
    if (target) {
      const found = await actions.findElement(tab, target);
      if (!found) throw new IabError(GONE, 409);
      if (!await actions.engineCall(tab, found.world, "(injected, el) => el.tagName === 'INPUT' && el.type === 'file'", [{ handle: found.element }])) throw new IabError('action does not fit this element', 400);
      node = { objectId: found.element }; sessionId = found.world.sessionId;
    } else if (tab.fileChooser) { node = { backendNodeId: tab.fileChooser.backendNodeId }; sessionId = tab.fileChooser.sessionId; }
    else throw new IabError('target required', 400);
    await actions.sendCdp(tab, 'DOM.setFileInputFiles', { ...node, files }, 15_000, sessionId);
    tab.fileChooser = null;
  }

  async function present(tab, command) {
    if (command.url) return String(tab.webContents.getURL?.() || '').includes(command.url);
    if (command.ref !== undefined || command.selector !== undefined) {
      const found = await actions.findElement(tab, command);
      const seen = Boolean(found) && await actions.engineCall(tab, found.world, '(injected, el) => injected.utils.isElementVisible(el)', [{ handle: found.element }]);
      actions.releaseElement(tab, found);
      return command.state === 'hidden' ? !seen : seen;
    }
    const wanted = command.text || command.textGone, has = '(injected, text) => (document.body ? document.body.innerText : "").includes(text)';
    let seen = await actions.engineRead(tab, has, [wanted]);
    for (const frame of tab.engine.frames.values()) { if (seen) break; const world = await actions.worldOf(tab, frame.seq).catch(() => null); seen = Boolean(world) && await actions.engineCall(tab, world, has, [wanted]).catch(() => false); }
    return command.text ? seen : !seen;
  }
  async function wait(tab, command, signal) {
    const asked = typeof command.seconds === 'number' && Number.isFinite(command.seconds) ? Math.min(Math.max(command.seconds, 0.1), 20) : 10, deadline = Date.now() + asked * 1000;
    const plain = !(command.text || command.textGone || command.url || command.ref !== undefined || command.selector !== undefined);
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new IabError('input aborted', 499);
      if (!plain && !tab.pendingDialog && await present(tab, command).catch(() => false)) return;
      await sleep(Math.min(60, Math.max(1, deadline - Date.now())));
    }
    if (!plain) throw new IabError('text did not change in time', 408);
  }

  return { ready, click, press, hover: async (tab, target) => { const at = await ready(tab, target, { states: ['visible', 'stable'] }); actions.pointAtElement(tab, at, 'move', ''); await mouse(tab, 'mouseMoved', at.x, at.y); return at; }, point: (tab, x, y) => mouse(tab, 'mouseMoved', x, y), fill, type, key, check, choose, scroll, drag, upload, wait, refuseSecret, modifiers: parseModifiers };
}

module.exports = { createActing, CREDENTIAL };
