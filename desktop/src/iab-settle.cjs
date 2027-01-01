'use strict';
/**
 * When a page has finished answering an action: a page change is waited for, then what the action made it load, then a
 * short while without changes to the document. The idea and the 100 ms are of Chrome DevTools MCP's WaitForHelper
 * (Chromium Authors, BSD-3-Clause / Apache-2.0); loads are followed here because the tab keeps them anyway.
 */
const LOADS = new Set(['XHR', 'Fetch', 'Script', 'Stylesheet']);
const MOST_MS = 3000;
/** When nothing was loaded and nothing moved at first, there is nothing to wait for. */
const FIRST_LOOK_MS = 45;
const MOST_MOVING_MS = 1000;
/** A page that was just opened and has not changed for so long is shown, whatever it is still fetching. */
const OPENED_REST_MS = 400;
const PAGE_MS = 10_000;
/** How long the first action on a page waits for its scripts: those of the site, and those of others. */
const WAKE_MS = 5000, WAKE_OTHERS_MS = 1500;

// Resolves after `quiet` ms without a change, or after `most`. Timers of a hidden page may be slow, so the caller has a deadline too.
const QUIET = `(injected, quiet, most) => new Promise(done => {
  let timer; const end = setTimeout(finish, most, false);
  const observer = new MutationObserver(again);
  function finish(calm) { clearTimeout(timer); clearTimeout(end); observer.disconnect(); done(calm); }
  function again() { clearTimeout(timer); timer = setTimeout(finish, quiet, true); }
  observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  again();
})`;

// Whether nothing at all changed for `time` ms, and whether there is anything to read yet.
const STILL = `(injected, time) => new Promise(done => {
  const say = still => { observer.disconnect(); clearTimeout(timer); done({ still, empty: !document.body || document.body.innerText.trim().length < 40 && !document.querySelector('input,button,canvas,img,video') }); };
  const observer = new MutationObserver(() => say(false)), timer = setTimeout(say, time, true);
  observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true }); })`;

// The first moment in which the page has nothing to do: programs put their handlers on the page in long stretches of work.
const IDLE = `(injected, most) => new Promise(done => { const end = setTimeout(done, most, document.readyState); requestIdleCallback(() => { clearTimeout(end); done(document.readyState); }); })`;

const sleep = ms => new Promise(done => setTimeout(done, ms));

function createSettle({ actions }) {
  /** The new document is not there yet. Its pictures and frames may come later. */
  const loading = tab => tab.parsed === false;
  /** The part of an address that says whose it is: example.com, example.com.sg. */
  const siteOf = url => { try { const parts = new URL(url).hostname.split('.'); return parts.slice(parts.length > 2 && parts.at(-2).length <= 3 && parts.at(-1).length === 2 ? -3 : -2).join('.'); } catch { return ''; } };
  /** A dialog stops the page's script, so nothing that waits for the page may go on waiting. */
  function untilDialog(tab, work) {
    if (tab.pendingDialog) return Promise.resolve();
    let stop;
    const opened = new Promise(done => { stop = done; (tab.dialogWaiters ??= new Set()).add(done); });
    return Promise.race([work, opened]).finally(() => tab.dialogWaiters.delete(stop));
  }

  function mark(tab) { return { navigations: tab.navigations || 0, known: new Set(tab.pendingRequests.keys()) }; }
  /**
   * What is being fetched for this action by the site itself. Counters, advertisements and chat boxes of others go on for
   * ever; they only count while there is nothing to read at all, because then the page itself may come from elsewhere.
   */
  function coming(tab, before, anyone = false) {
    const own = siteOf(String(tab.webContents?.getURL?.() || tab.url || ''));
    for (const [id, request] of tab.pendingRequests) if (!before.known.has(id) && LOADS.has(request.resourceType) && !request.ahead && (anyone || siteOf(request.url) === own)) return true;
    return false;
  }

  async function arrive(tab) {
    const deadline = Date.now() + PAGE_MS;
    while (Date.now() < deadline && !tab.pendingDialog && !tab.webContents?.isDestroyed?.() && loading(tab)) await sleep(25);
  }

  /** Asks the page, and the frame that was acted in as well: what is done there may show in either. */
  const ask = (tab, source, args, most, frame) => untilDialog(tab, Promise.race([Promise.all([
    actions.engineRead(tab, source, args, { timeoutMs: most + 1500 }).catch(() => null),
    frame ? actions.worldOf(tab, frame).then(world => actions.engineCall(tab, world, source, args, { timeoutMs: most + 1500 })).catch(() => null) : null,
  ]), sleep(most + 250).then(() => [null, null])]));

  /** Waits for what happened since `before`; `quiet` is how long nothing may change. */
  async function settle(tab, before, { quiet = 100, patient = false, frame = 0 } = {}) {
    let from = Date.now(), seen = before.navigations, moved = false, empty = false, looked = false;
    const gone = () => tab.pendingDialog || tab.webContents?.isDestroyed?.(), left = () => MOST_MS - (Date.now() - from);
    while (!gone()) {
      if ((tab.navigations || 0) !== seen || loading(tab)) { seen = tab.navigations || 0; await arrive(tab); from = Date.now(); moved = true; looked = false; }
      if (gone() || left() <= 0) break;
      const elsewhere = () => (tab.navigations || 0) !== seen || loading(tab);
      // A page that stands still and loads nothing has answered; only one that moves or loads is watched for longer.
      if (!looked && quiet > FIRST_LOOK_MS) {
        looked = true;
        const [first, inner] = await ask(tab, STILL, [FIRST_LOOK_MS], FIRST_LOOK_MS, frame) ?? [];
        empty = moved && first?.empty === true;
        if (elsewhere()) continue;
        if (first?.still && (!frame || inner?.still) && !patient && !empty && !coming(tab, before)) break;
      }
      if (gone()) break;
      await ask(tab, QUIET, [quiet, Math.min(left(), MOST_MOVING_MS)], Math.min(left(), MOST_MOVING_MS), frame);
      if (elsewhere()) continue;
      if (!coming(tab, before, empty)) break;
      // Something is still being fetched: what it brings belongs to the answer. A page that has just been opened and has not
      // changed for a while is taken as it is, because large sites go on fetching parts nobody has asked for yet.
      let rest = false;
      if (moved && !empty) void actions.engineRead(tab, QUIET, [OPENED_REST_MS, Math.max(1, left())], { timeoutMs: MOST_MS + 1500 }).then(calm => { rest = calm === true; }, () => {});
      while (left() > 0 && !gone() && !rest && coming(tab, before, empty) && !elsewhere()) await sleep(15);
      if (rest || left() <= 0) break;
      empty = false;
      // What came has to be worked on first.
      if (!gone() && !elsewhere()) await ask(tab, IDLE, [Math.min(500, left())], 500, frame);
    }
    if (tab.popups?.size) await Promise.race([Promise.allSettled([...tab.popups]), sleep(6000)]);
  }

  /**
   * Before the first action on a page. What a server has drawn can be read long before the scripts are there that make it
   * work, and a click in between is lost without a sign. Reading does not wait for that, and a page that was looked at for a
   * moment has it behind it.
   */
  async function awaken(tab) {
    const page = tab.navigations || 0, from = Date.now();
    const going = () => (tab.navigations || 0) === page && !tab.pendingDialog && !tab.webContents?.isDestroyed?.();
    if (tab.awake === page) return;
    while (going() && Date.now() - from < WAKE_MS) {
      const own = siteOf(String(tab.webContents?.getURL?.() || tab.url || '')), others = Date.now() - from < WAKE_OTHERS_MS;
      const scripts = [...tab.pendingRequests.values()].some(request => request.resourceType === 'Script' && !request.ahead && (siteOf(request.url) === own || (others && request.byDocument)));
      if (!loading(tab) && !scripts) {
        await ask(tab, IDLE, [1000], 1000);
        // The parts of a program are often fetched one after the other.
        if (![...tab.pendingRequests.values()].some(request => request.resourceType === 'Script' && !request.ahead && siteOf(request.url) === own)) break;
      }
      await sleep(20);
    }
    if (going()) tab.awake = page;
  }

  return { untilDialog, markPage: mark, settlePage: settle, awakenPage: awaken };
}

module.exports = { createSettle };
