// What the desktop does when something stops on its own: a crashed page is
// loaded again, a stopped backend offers a restart instead of only an exit, and
// quitting asks first while a task is still running. Electron is injected, so
// tests drive the same path without it.
const { getNativeLabels } = require('./native-labels.cjs');

const REPEAT_MS = 60_000;
const BUSY_CHECK_MS = 1500;

/** Reload once by itself; a page that keeps crashing is the user's decision. */
function watchRenderer(target, { dialog, getLocale, isQuitting, quit, now = Date.now }) {
  let lastCrash = -Infinity, asking = false, waiting = null;
  const reload = () => { if (!isQuitting() && !target.isDestroyed()) target.webContents.reload(); };
  target.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting() || target.isDestroyed() || details?.reason === 'clean-exit' || asking) return;
    waiting?.abort();
    const repeated = now() - lastCrash < REPEAT_MS;
    lastCrash = now();
    if (!repeated) { reload(); return; }
    const labels = getNativeLabels(getLocale());
    asking = true;
    void dialog.showMessageBox(target, { type: 'warning', title: 'Xueness', message: labels.pageCrashedTitle, detail: labels.pageCrashedMessage,
      buttons: [labels.reload, labels.quitStart], defaultId: 0, cancelId: 0, noLink: true })
      .then(({ response }) => { if (response === 1) quit(); else reload(); }, reload)
      .finally(() => { asking = false; });
  });
  target.webContents.on('unresponsive', () => {
    if (isQuitting() || target.isDestroyed() || asking) return;
    const labels = getNativeLabels(getLocale()), own = new AbortController();
    waiting = own; asking = true;
    // The question goes away by itself when the page answers again.
    void dialog.showMessageBox(target, { type: 'question', title: 'Xueness', message: labels.pageStuckTitle, detail: labels.pageStuckMessage,
      buttons: [labels.keepWaiting, labels.reload], defaultId: 0, cancelId: 0, noLink: true, signal: own.signal })
      .then(({ response }) => {
        if (response !== 1 || own.signal.aborted || target.isDestroyed()) return;
        // A page stuck in a loop cannot unload itself: end its process, and the handler above loads it again.
        lastCrash = -Infinity;
        if (typeof target.webContents.forcefullyCrashRenderer === 'function') target.webContents.forcefullyCrashRenderer(); else reload();
      }, () => {})
      .finally(() => { asking = false; if (waiting === own) waiting = null; });
  });
  target.webContents.on('responsive', () => waiting?.abort());
}

/** The backend ended while the app was in use. */
async function offerRestart({ dialog, getLocale, relaunch, quit }) {
  const labels = getNativeLabels(getLocale());
  const { response } = await dialog.showMessageBox({ type: 'error', title: labels.backendStoppedTitle, message: labels.backendStoppedTitle, detail: labels.backendStoppedMessage,
    buttons: [labels.retryStart, labels.quitStart], defaultId: 0, cancelId: 1, noLink: true }).catch(() => ({ response: 1 }));
  if (response === 0) await relaunch(); else quit();
}

/** True only when the backend says so in time: an unanswered question never keeps the app open. */
async function tasksRunning(backend, request = fetch) {
  if (!backend?.origin) return false;
  try {
    const signal = AbortSignal.timeout(BUSY_CHECK_MS), headers = { 'X-Xueness-Desktop-Token': backend.token };
    const csrf = await (await request(`${backend.origin}/api/csrf`, { headers, redirect: 'error', signal })).json();
    const answer = await request(`${backend.origin}/api/updates/prepare-install`, { method: 'POST', redirect: 'error', signal,
      headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.csrfToken }, body: JSON.stringify({ checkOnly: true }) });
    return [200, 409].includes(answer.status) && (await answer.json()).ok === false;
  } catch { return false; }
}

/** Resolves to true when the app may quit. */
async function confirmQuit({ dialog, getLocale, getWindow, backend, request }) {
  if (!await tasksRunning(backend, request)) return true;
  const labels = getNativeLabels(getLocale()), owner = getWindow();
  const options = { type: 'question', title: labels.quit, message: labels.quitRunningTitle, detail: labels.quitRunningMessage,
    buttons: [labels.stayOpen, labels.quitAnyway], defaultId: 0, cancelId: 0, noLink: true };
  const { response } = await (owner && !owner.isDestroyed() && owner.isVisible?.() ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options)).catch(() => ({ response: 1 }));
  return response === 1;
}

module.exports = { watchRenderer, offerRestart, confirmQuit, tasksRunning };
