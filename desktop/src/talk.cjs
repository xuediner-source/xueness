/**
 * The talk bar: a small panel above all windows that hears what the computer should do. The button in the sidebar and the
 * shortcut of the plugin that works the computer bring it up, from any window; no page has to be opened for it. Held, the
 * shortcut listens until it is let go; pressed once, the bar goes on listening until it is pressed again.
 *
 * It must not be in the way of the work it starts: it never takes the focus unless the person wants to type, clicks go
 * through it while an input is being sent, and it is left out of pictures of the screen. Its page comes from the app's own
 * backend, like the tray menu, and gets the microphone and these few operations, nothing else.
 */
const { join } = require('node:path');
const { isOwnedUrl } = require('./security.cjs');

const TALK_PATH = '/api/desktop/talk';
/** Released sooner than this it was a press, not a hold. */
const HOLD_MS = 380, POLL_MS = 35, LONGEST_HOLD_MS = 90_000;
const FIRST = { width: 460, height: 76 }, MOST = { width: 640, height: 460 }, BOTTOM = 28;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
/** At the bottom in the middle of the screen the pointer is on; it grows upwards. */
function barBounds(area, { width, height }) {
  const w = Math.min(width, area.width), h = Math.min(height, area.height - BOTTOM);
  return { width: w, height: h, x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + area.height - BOTTOM - h) };
}

/** `held()`: whether the shortcut's key is still down; null where that cannot be known, and then every press is a short one. */
function createTalkBar({ BrowserWindow, screen, ipcMain, getBackend, getLocale, mainWindow, showPage, held = () => null, platform = process.platform, now = Date.now }) {
  let bar = null, ready = false, waiting = [], size = { ...FIRST }, listening = false, watch = null, usable = true, disposed = false, through = false;
  const alive = () => bar !== null && !bar.isDestroyed();
  const visible = () => alive() && bar.isVisible();
  const send = message => { if (!alive()) return; if (ready) bar.webContents.send('xueness:talk', { ...message, locale: getLocale() }); else waiting.push(message); };
  const place = () => { if (alive()) bar.setBounds(barBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, size)); };
  const trusted = event => {
    if (!alive() || event.sender !== bar.webContents || event.senderFrame !== bar.webContents.mainFrame) return false;
    try { return isOwnedUrl(event.senderFrame.url, getBackend()?.origin) && new URL(event.senderFrame.url).pathname === TALK_PATH; } catch { return false; }
  };
  const unwatch = () => { clearInterval(watch); watch = null; };
  const typing = on => { if (!alive()) return; bar.setFocusable(on); if (on) bar.focus(); };
  const hide = () => {
    unwatch(); listening = false;
    if (!alive()) return;
    send({ kind: 'quiet' }); typing(false); bar.hide();
  };
  const close = () => { unwatch(); const old = bar; bar = null; ready = false; waiting = []; listening = false; if (old && !old.isDestroyed()) old.destroy(); };

  const create = () => {
    const window = new BrowserWindow({ ...barBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, size), show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, roundedCorners: false, thickFrame: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Xueness',
      ...(platform === 'win32' ? { type: 'toolbar' } : platform === 'darwin' ? { type: 'panel' } : {}),
      // The sound is listened to as soon as the bar comes up; pressing the shortcut was the person's gesture.
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, preload: join(__dirname, 'talk-preload.cjs'), spellcheck: false, webviewTag: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    window.setAlwaysOnTop(true, 'screen-saver');
    if (platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.setContentProtection(true);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) window.webContents.on(name, event => event.preventDefault());
    window.on('blur', () => { if (bar === window && alive()) bar.setFocusable(false); });
    window.on('closed', () => { if (bar === window) { bar = null; ready = false; waiting = []; listening = false; unwatch(); } });
    window.webContents.on('render-process-gone', () => { if (bar === window) close(); });
    return window;
  };
  /** Shows the bar and lets it listen. False: it cannot be used here, and the plugin's page takes its place. */
  const open = ({ live }) => {
    const origin = getBackend()?.origin;
    if (disposed || !usable || !origin) return false;
    if (!alive()) {
      const window = bar = create();
      ready = false; waiting = [];
      window.loadURL(origin + TALK_PATH).catch(() => { if (bar === window) { close(); showPage(); } });
    }
    place(); bar.setIgnoreMouseEvents(through); bar.showInactive();
    listening = true; send({ kind: 'listen' }); if (live) send({ kind: 'live' });
    return true;
  };
  const listeners = [
    ['xueness:talk-ready', event => { if (!trusted(event)) return; ready = true; for (const message of waiting.splice(0)) send(message); }],
    ['xueness:talk-size', (event, width, height) => {
      if (!trusted(event) || !Number.isInteger(width) || !Number.isInteger(height)) return;
      size = { width: clamp(width, 120, MOST.width), height: clamp(height, 40, MOST.height) }; if (visible()) place();
    }],
    ['xueness:talk-listening', (event, on) => { if (trusted(event) && typeof on === 'boolean') listening = on; }],
    ['xueness:talk-typing', (event, on) => { if (trusted(event) && typeof on === 'boolean') typing(on); }],
    ['xueness:talk-hide', event => { if (trusted(event)) hide(); }],
    ['xueness:talk-page', (event, where) => { if (trusted(event)) { hide(); showPage(where === 'voice' ? 'voice' : 'geodesic'); } }],
    // The downloaded plugin is an older one without a bar of its own.
    ['xueness:talk-unusable', event => { if (trusted(event)) { usable = false; close(); showPage(); } }],
    // The button in the sidebar: Xueness makes room, because the work is in the windows behind it.
    ['xueness:talk-open', event => {
      const window = mainWindow();
      if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !isOwnedUrl(event.senderFrame.url, getBackend()?.origin)) return;
      if (open({ live: true })) window.minimize(); else showPage();
    }],
  ];
  for (const [channel, callback] of listeners) ipcMain.on(channel, callback);

  return {
    /** The shortcut was pressed. */
    press() {
      if (watch) return true;
      const before = visible() && listening, began = now(), down = held();
      if (before && down !== true) { listening = false; send({ kind: 'quiet' }); return true; }
      if (!before && !open({ live: down !== true })) return false;
      if (down !== true) return true;
      watch = setInterval(() => {
        const long = now() - began;
        if (held() === true && long < LONGEST_HOLD_MS) return;
        unwatch();
        if (long >= HOLD_MS) { listening = false; send({ kind: 'release' }); }
        else if (before) { listening = false; send({ kind: 'quiet' }); }
        else send({ kind: 'live' });
      }, POLL_MS);
      return true;
    },
    visible,
    /** Clicks go through the bar while an input is on its way to the window under it. */
    through(on) { through = on === true; if (alive()) bar.setIgnoreMouseEvents(through); },
    /** The plugin was switched on or off, or replaced by another version. */
    setAllowed(on) { usable = on === true; if (!on || alive() && !visible()) close(); },
    contents: () => alive() ? bar.webContents : null,
    hide,
    dispose() { if (disposed) return; disposed = true; close(); for (const [channel, callback] of listeners) ipcMain.removeListener(channel, callback); },
  };
}

/**
 * Whether the letter of the shortcut is down right now, asked of the system while the shortcut is being held and at no other
 * time. The library is the one the backend brings along; without it a press is a press.
 */
function keyWatcher({ platform = process.platform, modules, load = require }) {
  let ask;
  return () => {
    if (ask === undefined) {
      ask = null;
      try {
        const koffi = load(join(modules, 'koffi'));
        if (platform === 'win32') { const state = koffi.load('user32.dll').func('__stdcall', 'GetAsyncKeyState', 'short', ['int']); ask = () => (state(0x47) & 0x8000) !== 0; }
        else if (platform === 'darwin') { const state = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics').func('CGEventSourceKeyState', 'bool', ['int32', 'uint16']); ask = () => state(1, 5) === true; }
      } catch { /* every press is a short one */ }
    }
    try { return ask ? ask() : null; } catch { ask = null; return null; }
  };
}

module.exports = { createTalkBar, keyWatcher, barBounds, TALK_PATH, HOLD_MS };
