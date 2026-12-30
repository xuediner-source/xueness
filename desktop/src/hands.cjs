/**
 * What the backend may ask the shell to do on the person's desktop, for a plugin that works the computer: open a web link or
 * a mail draft with the program it belongs to, open one of the person's own folders, and step aside so that the window
 * behind Xueness is in front. A program, a script or a file is never opened here. It also keeps the shortcut that
 * brings up the talk bar (talk.cjs) from any window, while the plugin is on, and says what the browser that opens links is called.
 */
const { statSync } = require('node:fs');
const { homedir } = require('node:os');
const { isAbsolute, normalize, join } = require('node:path');
const { isExternalUrl } = require('./security.cjs');

const HEX = /^[a-f0-9]{32}$/;
const MAX_TARGET = 2048;
const SUMMON = 'Control+Alt+G';
/** The names a person uses, and what Electron calls the folder. */
const FOLDERS = new Map(Object.entries({
  downloads: 'downloads', documents: 'documents', desktop: 'desktop', pictures: 'pictures', music: 'music', videos: 'videos', home: 'home',
  下载: 'downloads', 下載: 'downloads', 文档: 'documents', 文件: 'documents', 桌面: 'desktop', 图片: 'pictures', 圖片: 'pictures', 音乐: 'music', 音樂: 'music', 视频: 'videos', 影片: 'videos',
}));

function isHandMessage(message) {
  if (!message || message.type !== 'desktop-hand' || typeof message.id !== 'string' || !HEX.test(message.id)) return false;
  if (message.action === 'aside' || message.action === 'browser') return message.target === undefined;
  if (message.action === 'shortcut') return typeof message.on === 'boolean';
  return message.action === 'open' && typeof message.target === 'string' && message.target.length > 0 && message.target.length <= MAX_TARGET;
}

const isMailDraft = value => { try { const url = new URL(value); return url.protocol === 'mailto:' && !/[\r\n\0]/.test(decodeURIComponent(value)); } catch { return false; } };

/** A folder that exists on this computer, or null: no network share, no device, no file. */
function folderOf(target, app, stat = statSync) {
  const name = target.trim(), known = FOLDERS.get(name.toLowerCase());
  let path = known ? app.getPath(known) : /^~(?:[\\/]|$)/.test(name) ? join(homedir(), name.slice(1)) : name;
  if (!known && (!isAbsolute(path) || /^(?:\\\\|\/\/)/.test(path))) return null;
  path = normalize(path);
  try { return stat(path).isDirectory() && !/\.(?:app|bundle|pkg)$/i.test(path) ? path : null; } catch { return null; }
}

const WAIT_MS = 30_000;
function createHands({ app, shell, mainWindow, globalShortcut, showMain, ipcMain, talk = null }) {
  let held = false, waiting = null;
  const live = () => { const window = mainWindow(); return window && !window.isDestroyed() ? window : null; };
  let wanted = 'geodesic';
  const showPanel = window => window.webContents.send('xueness:desktop-command', { kind: 'panel', panel: wanted });
  /** The plugin's page, where there is no talk bar or it asks for the page itself; `voice`: the settings of live voice. */
  const showPage = (where = 'geodesic') => {
    wanted = where === 'voice' ? 'voice' : 'geodesic';
    const open = live(), ready = open && !(typeof open.webContents.isLoading === 'function' && open.webContents.isLoading());
    showMain();
    if (ready) { waiting = null; showPanel(open); return; }
    // The window was closed: its new page listens once it has reported its state for the first time.
    waiting = Date.now() + WAIT_MS;
  };
  const summon = () => { if (!talk?.press()) showPage(); };
  const pageReady = (event, state) => {
    const window = live();
    if (waiting === null || !window || event.sender !== window.webContents || state?.sessionsEnabled !== true) return;
    const inTime = Date.now() < waiting; waiting = null;
    if (inTime) showPanel(window);
  };
  ipcMain?.on('xueness:desktop-tray-state', pageReady);
  const release = () => { if (held) { held = false; try { globalShortcut.unregister(SUMMON); } catch { /* the app is quitting */ } } };
  const handle = async message => {
    if (message.action === 'shortcut') {
      talk?.setAllowed(message.on);
      if (!message.on) { release(); return true; }
      if (!held) { try { held = globalShortcut.register(SUMMON, summon) === true; } catch { held = false; } }
      return held;
    }
    if (message.action === 'browser') {
      const name = app.getApplicationNameForProtocol('https://');
      return typeof name === 'string' && name.trim() ? { ok: true, name: name.trim().slice(0, 100) } : false;
    }
    if (message.action === 'aside') {
      const window = mainWindow();
      // Taking the focus away hands it to the window behind.
      if (window && !window.isDestroyed() && window.isFocused()) window.blur();
      return true;
    }
    const target = message.target.trim();
    if (isExternalUrl(target) || isMailDraft(target)) { await shell.openExternal(target); return true; }
    const folder = folderOf(target, app);
    return folder ? await shell.openPath(folder) === '' : false;
  };
  return { handle, showPage, dispose: () => { release(); waiting = null; ipcMain?.removeListener('xueness:desktop-tray-state', pageReady); } };
}

module.exports = { createHands, isHandMessage, folderOf, SUMMON };
