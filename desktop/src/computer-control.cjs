/**
 * What the person sees while a conversation reads the screen or works the computer: light round the edges of the screen and a
 * small capsule that says so, with a stop button. Neither may be in the way of that work: they never take the focus, the
 * light lets every click through and the capsule does while an input is being sent, they are tool windows (so they are in no
 * window list), and they are left out of screenshots. The stop button and the shortcut stop the conversation's run.
 *
 * Where somebody says what is done and where (Geodesic), the capsule says it too, and an electron flies to that place.
 */
const { join } = require('node:path');

const HEX = /^[a-f0-9]{32}$/;
/** Room round the capsule for its shadow. */
const MARGIN = 10, HEIGHT = 38 + 2 * MARGIN;
const LEAVE_MS = 170;
const STOP_SHORTCUT = 'Control+Alt+Escape';
/** The work that is asked for in the talk bar goes by this name (optional-geodesic.ts). */
const TALKED = '67656f646573696367656f6465736963';

function isControlMessage(message) {
  if (!message || message.type !== 'computer-control' || typeof message.id !== 'string' || !HEX.test(message.id) || typeof message.active !== 'boolean') return false;
  if (!message.active) return true;
  return typeof message.sessionId === 'string' && HEX.test(message.sessionId) && ['look', 'act'].includes(message.phase)
    && typeof message.acting === 'boolean' && typeof message.waiting === 'boolean' && Number.isFinite(message.startedAt)
    && typeof message.title === 'string' && message.title.length <= 200 && (message.question === undefined || isQuestion(message.question)) && (message.step === undefined || isStep(message.step));
}
const isPlace = value => value === undefined || Number.isInteger(value) && Math.abs(value) <= 100_000;
const isStep = step => !!step && typeof step.verb === 'string' && step.verb.length <= 20 && typeof step.name === 'string' && step.name.length <= 200 && isPlace(step.x) && isPlace(step.y);
/** Something the person can answer in the capsule itself. */
const isQuestion = question => !!question && Number.isSafeInteger(question.id) && typeof question.why === 'string' && question.why.length <= 40
  && typeof question.what === 'string' && question.what.length <= 200;

/** At the top in the middle of the screen the pointer is on. */
function capsuleBounds(area, width) {
  const whole = Math.min(width + 2 * MARGIN, area.width);
  return { width: whole, height: HEIGHT, x: Math.round(area.x + (area.width - whole) / 2), y: area.y + 4 };
}

function createComputerControlStrip({ BrowserWindow, screen, ipcMain, globalShortcut, getLabels, showMain, stop, answer = () => {}, talk = null, platform = process.platform, leaveMs = LEAVE_MS }) {
  /** @type {{ window: any, ready: boolean, page: string }[]} */
  let views = [], state = null, stopping = null, answered = null, shortcut = false, disposed = false, width = 280, mark = null, marks = 0;
  const alive = view => !view.window.isDestroyed();
  const capsule = () => views.find(view => view.page === 'computer-control.html' && alive(view));
  const snapshot = () => ({ phase: state.phase, waiting: state.waiting, startedAt: state.startedAt, title: state.title, stopping: stopping === state.sessionId, question: state.question && state.question.id !== answered ? state.question : null,
    step: state.step ? { verb: state.step.verb, name: state.step.name } : null, mark: mark && { id: mark.id, x: Math.round(mark.x - lit().bounds.x), y: Math.round(mark.y - lit().bounds.y) },
    shortcut: shortcut ? platform === 'darwin' ? '⌃⌥Esc' : 'Ctrl+Alt+Esc' : '', labels: getLabels() });
  /** The light is on the screen that is worked on: where the next step goes, else where the pointer is. */
  const lit = () => screen.getDisplayNearestPoint(mark ? { x: mark.x, y: mark.y } : screen.getCursorScreenPoint());
  /** Windows counts in pixels, Electron in points. */
  const pointOf = step => { if (!step || step.x === undefined || step.y === undefined) return null; const at = { x: step.x, y: step.y }; return platform === 'win32' && typeof screen.screenToDipPoint === 'function' ? screen.screenToDipPoint(at) : at; };
  const publish = () => { for (const view of views) if (state && view.ready && alive(view)) view.window.webContents.send('xueness:computer-control', snapshot()); };
  const place = () => {
    const display = lit();
    for (const view of views) {
      if (!alive(view)) continue;
      const next = view.page === 'computer-control.html' ? capsuleBounds(display.workArea, width) : display.bounds, now = view.window.getBounds();
      if (['x', 'y', 'width', 'height'].some(key => next[key] !== now[key])) view.window.setBounds(next);
    }
  };
  const askToStop = () => {
    if (!state || stopping === state.sessionId) return;
    stopping = state.sessionId; publish(); stop(state.sessionId);
  };
  const sender = event => views.find(view => alive(view) && event.sender === view.window.webContents && event.senderFrame === view.window.webContents.mainFrame);
  const fromCapsule = event => { const view = sender(event); return view !== undefined && view === capsule(); };
  const onReady = event => { const view = sender(event); if (view) { view.ready = true; publish(); } };
  const onStop = event => { if (fromCapsule(event)) askToStop(); };
  // An answer counts for the question on the capsule, once.
  const onAnswer = (event, id, yes) => {
    if (!fromCapsule(event) || !state?.question || state.question.id !== id || answered === id || typeof yes !== 'boolean') return;
    answered = id; publish(); answer(state.sessionId, id, yes);
  };
  const onOpen = event => { if (fromCapsule(event)) showMain(); };
  const onWidth = (event, value) => { if (fromCapsule(event) && Number.isInteger(value) && value >= 60 && value <= 900) { width = value; place(); } };
  const channels = [['xueness:computer-control-ready', onReady], ['xueness:computer-control-stop', onStop], ['xueness:computer-control-open', onOpen], ['xueness:computer-control-answer', onAnswer], ['xueness:computer-control-width', onWidth]];
  for (const [channel, callback] of channels) ipcMain.on(channel, callback);

  const create = page => {
    const window = new BrowserWindow({ width: 320, height: HEIGHT, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, roundedCorners: false, thickFrame: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, enableLargerThanScreen: true, title: '',
      // A tool window on Windows, a panel over full-screen apps on macOS.
      ...(platform === 'win32' ? { type: 'toolbar' } : platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, preload: join(__dirname, 'computer-control-preload.cjs'), spellcheck: false, webviewTag: false, backgroundThrottling: false } });
    const view = { window, ready: false, page };
    window.setAlwaysOnTop(true, 'screen-saver');
    if (platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.setContentProtection(true);
    if (page !== 'computer-control.html') window.setIgnoreMouseEvents(true);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) window.webContents.on(name, event => event.preventDefault());
    window.once('ready-to-show', () => { if (alive(view) && state && views.includes(view)) { place(); window.showInactive(); } });
    void window.loadFile(join(__dirname, page)).catch(() => {});
    return view;
  };
  const hide = () => {
    const leaving = views, last = state && snapshot();
    talk?.through(false);
    state = null; stopping = null; answered = null; views = []; mark = null;
    if (shortcut) { try { globalShortcut.unregister(STOP_SHORTCUT); } catch { /* the app is quitting */ } shortcut = false; }
    for (const view of leaving) if (alive(view)) {
      // Out of the way at once, out of sight a moment later.
      view.window.setIgnoreMouseEvents(true);
      if (last && view.ready) view.window.webContents.send('xueness:computer-control', { ...last, leaving: true });
      if (disposed || leaveMs <= 0) view.window.destroy(); else setTimeout(() => { if (alive(view)) view.window.destroy(); }, leaveMs);
    }
  };
  return {
    /** Returns once clicks go through the capsule, if an input is about to be sent. */
    update(message) {
      if (disposed) return;
      if (!message.active) { hide(); return; }
      if (stopping && stopping !== message.sessionId) stopping = null;
      state = message;
      const at = message.acting ? pointOf(message.step) : null;
      if (at && (!mark || mark.x !== at.x || mark.y !== at.y || mark.verb !== message.step.verb)) mark = { ...at, verb: message.step.verb, id: ++marks };
      if (!shortcut) { try { shortcut = globalShortcut.register(STOP_SHORTCUT, askToStop) === true; } catch { shortcut = false; } }
      // The talk bar says the same, stops it and takes the answers: with it on the screen a second capsule would be one too many.
      const elsewhere = message.sessionId === TALKED && talk?.visible() === true, old = capsule();
      if (elsewhere && old) { views = views.filter(view => view !== old); old.window.destroy(); }
      if (elsewhere ? !views.some(alive) : !capsule()) views = [...views.filter(alive), ...(views.some(alive) ? [] : [create('computer-control-glow.html')]), ...(elsewhere ? [] : [create('computer-control.html')])]; else place();
      capsule()?.window.setIgnoreMouseEvents(message.acting);
      talk?.through(message.acting);
      publish();
    },
    hide,
    dispose() {
      if (disposed) return;
      disposed = true; hide();
      for (const [channel, callback] of channels) ipcMain.removeListener(channel, callback);
    },
  };
}

module.exports = { createComputerControlStrip, isControlMessage, capsuleBounds, STOP_SHORTCUT, MARGIN };
