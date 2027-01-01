const { app, BaseWindow, BrowserWindow, WebContentsView, session, Menu, clipboard, dialog, shell, net, ipcMain, Tray, screen, systemPreferences, Notification, globalShortcut } = require('electron');
const { join, resolve } = require('node:path');
const { existsSync, mkdirSync } = require('node:fs');
const { Backend } = require('./backend.cjs');
const { frontDoorCommand } = require('./front-door.cjs');
const {
  isOwnedUrl,
  isAllowedSubframeUrl,
  isExternalUrl,
  isPdfSubframeUrl,
  shouldAttachDesktopToken,
  applyResponseSecurityHeaders,
  installPermissionPolicy,
} = require('./security.cjs');
const { getWindowChromeOptions, installWindowThemeSync } = require('./window-chrome.cjs');
const { createDesktopBackground, handleSecondInstance } = require('./desktop-background.cjs');
const { UpdateCoordinator } = require('./update-coordinator.cjs');
const { createElectronAssetRequest } = require('./electron-net-asset.cjs');
const { createPermissionsHandler } = require('./permissions.cjs');
const { createDesktopNotifications } = require('./notifications.cjs');
const { buildApplicationMenu, getNativeLabels, describeStartupFailure } = require('./native-labels.cjs');
const { createDesktopStateStore } = require('./desktop-state-store.cjs');
const { installProjectExplorer } = require('./project-explorer.cjs');
const { installTextMenu } = require('./text-menu.cjs');
const { autoUpdater } = require('electron-updater');
const { configuredDataDirectory } = require('./data-directory.cjs');
const { createInAppBrowser } = require('./in-app-browser.cjs');
const { watchRenderer, offerRestart, confirmQuit } = require('./resilience.cjs');
const { createComputerControlStrip } = require('./computer-control.cjs');
const { createHands } = require('./hands.cjs');
const { createTalkBar, keyWatcher } = require('./talk.cjs');

let attachTextMenu, window, backend, updater, background, notifications, inAppBrowser, desktopStateStore, controlStrip, hands, talkBar, quitting = false;
let quitConfirmed = false, askingToQuit = false;
/** Quit without the question about running tasks: the installer asks for it, or there is nothing left to lose. */
const quitNow = () => { quitConfirmed = true; app.quit(); };
let updatePolicy = false, autoDownloadUpdates = true;
let desktopLocale = 'zh', applicationMenuReady = false;
app.setName('Xueness');
const dataDirectory = configuredDataDirectory({ appData: app.getPath('appData') });
if (dataDirectory) app.setPath('userData', dataDirectory);
if (!app.requestSingleInstanceLock()) app.quit();
else if (process.argv.includes('--quit')) app.quit();
else {
  ipcMain.on('xueness:desktop-locale', (event, locale) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents
        || event.senderFrame !== window.webContents.mainFrame
        || !isOwnedUrl(event.senderFrame?.url, backend?.origin)
        || !['zh', 'en'].includes(locale) || locale === desktopLocale) return;
    desktopLocale = locale;
    if (applicationMenuReady) installApplicationMenu();
  });
  app.on('second-instance', (_event, argv) => handleSecondInstance(argv, {
    quit: quitNow, show: showMainWindow,
  }));
  app.on('before-quit', event => {
    if (!quitConfirmed && !quitting && backend?.origin) {
      event.preventDefault();
      if (askingToQuit) return;
      askingToQuit = true;
      void confirmQuit({ dialog, getLocale: () => desktopLocale, getWindow: () => window, backend }).then(agreed => {
        askingToQuit = false;
        if (agreed) quitNow();
        else if (!window || window.isDestroyed()) showMainWindow();
      });
      return;
    }
    try { desktopStateStore?.flushSync?.(); } catch {}
    background?.dispose();
    notifications?.dispose();
    controlStrip?.dispose(); hands?.dispose(); talkBar?.dispose();
    void updater?.dispose();
    if (!quitting && (backend || inAppBrowser)) {
      event.preventDefault(); quitting = true;
      void Promise.allSettled([inAppBrowser?.dispose(), backend?.stop()]).finally(() => app.quit());
    }
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  // macOS convention: closing the last window keeps the app alive in the dock;
  // clicking the dock icon reopens the main window.
  app.on('activate', () => {
    if (process.platform !== 'darwin') return;
    showMainWindow();
  });
  app.whenReady().then(start).catch(async error => {
    const labels = getNativeLabels(desktopLocale);
    if (error?.timedOut) {
      // A slow start is usually transient: offer a clean relaunch instead of a dead end.
      const { response } = await dialog.showMessageBox({ type: 'error', title: labels.startupErrorTitle,
        message: labels.startupErrorTitle, detail: describeStartupFailure(error, labels),
        buttons: [labels.retryStart, labels.quitStart], defaultId: 0, cancelId: 1, noLink: true });
      if (response === 0) { await Promise.allSettled([inAppBrowser?.dispose(), backend?.stop()]); app.relaunch(); app.exit(0); return; }
      app.quit(); return;
    }
    dialog.showErrorBox(labels.startupErrorTitle, describeStartupFailure(error, labels));
    app.quit();
  });
}

function createMainWindow() {
  const root = resolve(__dirname, '../..');
  const iconPath = app.isPackaged ? join(process.resourcesPath, 'webapp/favicon.ico') : join(root, 'webapp/public/favicon.ico');
  const created = new BrowserWindow({ width: 1280, height: 840, minWidth: 760, minHeight: 540,
    title: 'Xueness', icon: iconPath, backgroundColor: '#171717', show: false,
    ...getWindowChromeOptions(process.platform),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(__dirname, 'window-theme-preload.cjs'),
      // The built-in PDF view is a plugin to Chromium, and the only one there is.
      webSecurity: true, spellcheck: false, webviewTag: false, plugins: true } });
  attachTextMenu?.(created);
  installWindowThemeSync({ ipcMain, window: created, getOrigin: () => backend.origin });
  inAppBrowser?.attachWindow(created);
  background = createDesktopBackground({ app, window: created, Tray, Menu, ipcMain, iconPath,
    getOrigin: () => backend.origin, getLocale: () => desktopLocale, isQuitting: () => quitting,
    BrowserWindow, screen, getBackend: () => backend, shell });
  created.once('ready-to-show', () => created.show());
  watchRenderer(created, { dialog, getLocale: () => desktopLocale, isQuitting: () => quitting, quit: quitNow });
  return created;
}

function showMainWindow() {
  if (quitting) return;
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show(); window.focus(); return;
  }
  // Startup may not have completed yet.
  if (!backend || !backend.origin) return;
  const target = createMainWindow();
  window = target;
  attachWindowSecurity(target, backend.origin);
  void target.loadURL(`${backend.origin}/?xuenessDesktop=1`).catch(() => {
    // A failed reopen otherwise leaves a blank window while the app appears live.
    if (quitting || window !== target || target.isDestroyed()) return;
    const labels = getNativeLabels(desktopLocale);
    dialog.showErrorBox(labels.startupErrorTitle, labels.reopenErrorMessage);
    app.quit();
  });
}

function installApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenu(desktopLocale, process.platform)));
  applicationMenuReady = true;
}

function installDesktopStateStorage(store) {
  const trustedMainFrame = event => window && !window.isDestroyed()
    && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame
    && isOwnedUrl(event.senderFrame?.url, backend?.origin);
  ipcMain.on('xueness:desktop-storage:get', (event, key) => {
    event.returnValue = trustedMainFrame(event) ? store.getItem(key) : null;
  });
  ipcMain.on('xueness:desktop-storage:set', (event, key, value) => {
    if (!trustedMainFrame(event)) { event.returnValue = false; return; }
    try { store.setItem(key, value); event.returnValue = true; }
    catch { event.returnValue = false; }
  });
  ipcMain.on('xueness:desktop-storage:remove', (event, key) => {
    if (!trustedMainFrame(event)) { event.returnValue = false; return; }
    try { store.removeItem(key); event.returnValue = true; }
    catch { event.returnValue = false; }
  });
}

// Per-window security wiring: desktop token injection and navigation guards.
// Re-applied whenever the main window is recreated (macOS dock reopen).
function attachWindowSecurity(target, origin) {
  const targetSession = target.webContents.session;
  const ownerWebContentsId = target.webContents.id;
  installPermissionPolicy(targetSession, target.webContents, origin, () => talkBar?.contents() ?? null);
  targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'x-xueness-desktop-token') delete headers[key];
    }
    if (shouldAttachDesktopToken(details, { ownerWebContentsId, origin })) {
      headers['X-Xueness-Desktop-Token'] = backend.token;
    }
    callback({ requestHeaders: headers });
  });
  targetSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: applyResponseSecurityHeaders(details.responseHeaders, {
        url: details.url,
        origin,
        resourceType: details.resourceType,
      }),
    });
  });
  const external = url => { if (isExternalUrl(url)) void shell.openExternal(url).catch(() => {}); };
  target.webContents.on('will-navigate', (event, url) => {
    if (!isOwnedUrl(url, origin)) { event.preventDefault(); external(url); }
  });
  target.webContents.on('will-frame-navigate', details => {
    const allowed = details.isMainFrame === false
      ? isAllowedSubframeUrl(details.url) || isPdfSubframeUrl(details.url, origin)
      : isOwnedUrl(details.url, origin);
    if (!allowed) details.preventDefault();
  });
  target.webContents.on('will-redirect', (event, url) => {
    if (!(event.isMainFrame === false ? isAllowedSubframeUrl(url) : isOwnedUrl(url, origin))) event.preventDefault();
  });
  target.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  target.webContents.on('will-attach-webview', event => event.preventDefault());
  target.webContents.on('will-prevent-unload', event => event.preventDefault());
}

async function start() {
  const root = resolve(__dirname, '../..');
  const data = app.getPath('userData'); mkdirSync(data, { recursive: true, mode: 0o700 });
  desktopStateStore = createDesktopStateStore(join(data, 'desktop-state-v1.json'));
  installDesktopStateStorage(desktopStateStore);
  installProjectExplorer({ ipcMain, getWindow: () => window, getBackend: () => backend, shell });
  attachTextMenu = installTextMenu({ ipcMain, getWindow: () => window, getOrigin: () => backend?.origin, getLocale: () => desktopLocale, Menu, clipboard, isOwnedUrl });
  const assets = app.isPackaged ? join(process.resourcesPath, 'webapp') : join(root, 'webapp/dist');
  const command = frontDoorCommand({ env: process.env, packaged: app.isPackaged, root, resourcesPath: process.resourcesPath, assets,
    electronExecPath: process.execPath, electronNodeVersion: process.versions.node });
  if (app.isPackaged && !existsSync(command.args[0])) throw new Error('Missing bundled backend');
  inAppBrowser = createInAppBrowser({
    ipcMain,
    WebContentsView,
    BaseWindow,
    session,
    getWindow: () => window,
    getOrigin: () => backend?.origin,
    dataDir: data,
    settingsDir: join(data, 'state'),
  });
  const iabBridge = await inAppBrowser.start();
  backend = new Backend({ executable: command.executable, args: command.args, env: command.env,
    cwd: app.isPackaged ? data : root, data, node: process.execPath,
    playwright: app.isPackaged ? join(process.resourcesPath, 'browser-runtime/node_modules/playwright/index.mjs') : join(root, 'webapp/node_modules/playwright/index.mjs'),
    assets, iabUrl: iabBridge.url, iabToken: iabBridge.token });
  const handlePermissionRequest = createPermissionsHandler({
    platform: process.platform,
    systemPreferences,
    shell,
    getOwnerWindow: () => window,
    getBackend: () => backend,
  });
  talkBar = createTalkBar({ BrowserWindow, screen, ipcMain, getBackend: () => backend, getLocale: () => desktopLocale, mainWindow: () => window, showPage: where => hands.showPage(where),
    held: keyWatcher({ modules: app.isPackaged ? join(process.resourcesPath, 'backend-ts/node_modules') : join(root, 'ts/node_modules') }) });
  controlStrip = createComputerControlStrip({ BrowserWindow, screen, ipcMain, globalShortcut, talk: talkBar, getLabels: () => getNativeLabels(desktopLocale).computerControl,
    showMain: showMainWindow, stop: sessionId => backend.reply({ type: 'computer-control-stop', sessionId }),
    answer: (sessionId, question, yes) => backend.reply({ type: 'computer-control-answer', sessionId, question, yes }) });
  hands = createHands({ app, shell, mainWindow: () => window, globalShortcut, showMain: showMainWindow, ipcMain, talk: talkBar });
  backend.on('desktop-hand', message => { void hands.handle(message).then(done => backend.reply({ id: message.id, ...(typeof done === 'object' ? done : { ok: done }) }), () => backend.reply({ id: message.id, ok: false })); });
  // Answered at once: an input waits for the strip to let the pointer through, never for more.
  backend.on('computer-control', message => { try { controlStrip.update(message); } finally { backend.reply({ id: message.id, ok: true }); } });
  const sendPermissionReply = message => {
    try { if (message) backend.reply(message); } catch { /* The parent pipe may close during shutdown. */ }
  };
  backend.on('permissions', message => {
    void handlePermissionRequest(message)
      .then(sendPermissionReply, () => sendPermissionReply({ id: message.id, error: 'unavailable' }));
  });
  updater = new UpdateCoordinator({ app, autoUpdater, shell, signedMac: app.isPackaged && process.platform === 'darwin' && require('../package.json').signedMac === true,
    assetRequestImpl: createElectronAssetRequest(net),
    isEnabled: () => updatePolicy,
    autoDownload: () => autoDownloadUpdates,
    beforeInstall: async () => {
      const labels = getNativeLabels(desktopLocale);
      if (!backend.origin || !updatePolicy) return { ok: false, reason: labels.updateNotReady };
      const headers = { 'X-Xueness-Desktop-Token': backend.token };
      const csrfResponse = await fetch(backend.origin + '/api/csrf', { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!csrfResponse.ok) return { ok: false, reason: labels.updatePermission };
      const csrf = await csrfResponse.json();
      const prepared = await fetch(backend.origin + '/api/updates/prepare-install', { method: 'POST', redirect: 'error',
        headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.csrfToken },
        body: JSON.stringify(updater.installMode === 'open-dmg' ? { checkOnly: true } : {}), signal: AbortSignal.timeout(5000) });
      const result = await prepared.json();
      if (!prepared.ok || result.ok !== true) return { ok: false, reason: result.reason || labels.updateBusy };
      if (updater.installMode === 'open-dmg') return { ok: true };
      return { ok: true, afterReply: async () => { quitting = true; await Promise.allSettled([inAppBrowser?.dispose(), backend.stop()]); } };
    },
  });
  backend.on('update-policy', policy => {
    updatePolicy = policy.enabled;
    autoDownloadUpdates = policy.autoDownload !== false;
    void updater.setEnabled(updatePolicy);
  });
  backend.on('update', message => { void updater.handleRequest(message, result => backend.reply(result)); });
  window = createMainWindow();
  await window.loadFile(join(__dirname, 'loading.html'));
  const origin = await backend.start();
  // The user can close the startup window while the backend is still starting.
  // macOS keeps the app alive in that case, so restore a live window before
  // attaching security handlers or loading the workbench.
  if (!window || window.isDestroyed()) {
    window = createMainWindow();
    await window.loadFile(join(__dirname, 'loading.html'));
  }
  attachWindowSecurity(window, origin);
  notifications = createDesktopNotifications({ app, Notification: Notification, ipcMain,
    getWindow: () => window, getOrigin: () => backend.origin, showMain: showMainWindow });
  let choosing = false;
  backend.on('dialog', async message => {
    if (choosing || !window || window.isDestroyed()) { backend.reply({ id: message.id, error: 'unavailable' }); return; }
    choosing = true;
    try {
      const result = await dialog.showOpenDialog(window, { title: getNativeLabels(desktopLocale).projectFolderTitle,
        properties: ['openDirectory', 'createDirectory'],
        ...(typeof message.initialRoot === 'string' ? { defaultPath: message.initialRoot } : {}) });
      backend.reply({ id: message.id, path: result.canceled ? null : result.filePaths[0] || null });
    } catch { backend.reply({ id: message.id, error: 'unavailable' }); }
    finally { choosing = false; }
  });
  backend.on('failure', () => {
    controlStrip.hide();
    if (quitting) return;
    void offerRestart({ dialog, getLocale: () => desktopLocale, quit: quitNow,
      relaunch: async () => { quitting = true; await Promise.allSettled([inAppBrowser?.dispose(), backend?.stop()]); app.relaunch(); app.exit(0); } });
  });
  installApplicationMenu();
  const desktopChrome = process.platform === 'darwin' || process.platform === 'win32';
  await window.loadURL(desktopChrome ? `${origin}/?xuenessDesktop=1` : origin);
}
