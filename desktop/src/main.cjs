const { app, BrowserWindow, WebContentsView, session, Menu, dialog, shell, net, ipcMain, Tray, screen, systemPreferences, Notification } = require('electron');
const { join, resolve } = require('node:path');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { Backend } = require('./backend.cjs');
const { frontDoorCommand } = require('./front-door.cjs');
const {
  isOwnedUrl,
  isAllowedSubframeUrl,
  isExternalUrl,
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
const { autoUpdater } = require('electron-updater');
const { configuredDataDirectory } = require('./data-directory.cjs');
const { createInAppBrowser } = require('./in-app-browser.cjs');

let window, backend, updater, background, notifications, inAppBrowser, desktopStateStore, quitting = false;
let updatePolicy = false, autoDownloadUpdates = true;
let desktopLocale = 'zh', applicationMenuReady = false;
const smokeModeEnabled = () => Boolean(process.env.XUENESS_DESKTOP_SMOKE_FILE)
  && (!app.isPackaged || process.env.XUENESS_ALLOW_PACKAGED_SMOKE === '1');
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
    quit: () => app.quit(), show: showMainWindow,
  }));
  app.on('before-quit', event => {
    try { desktopStateStore?.flushSync?.(); } catch {}
    background?.dispose();
    notifications?.dispose();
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
    if (smokeModeEnabled()) {
      writeFileSync(process.env.XUENESS_DESKTOP_SMOKE_FILE, JSON.stringify({ error: 'desktop startup failed', reason: error.message,
        detail: describeStartupFailure(error, getNativeLabels('en')) }));
      await Promise.allSettled([inAppBrowser?.dispose(), backend?.stop()]); app.exit(1); return;
    }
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
      webSecurity: true, spellcheck: false, webviewTag: false } });
  installWindowThemeSync({ ipcMain, window: created, getOrigin: () => backend.origin });
  inAppBrowser?.attachWindow(created);
  background = createDesktopBackground({ app, window: created, Tray, Menu, ipcMain, iconPath,
    getOrigin: () => backend.origin, getLocale: () => desktopLocale, isQuitting: () => quitting,
    BrowserWindow, screen, getBackend: () => backend, shell });
  created.once('ready-to-show', () => created.show());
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
  installPermissionPolicy(targetSession, target.webContents, origin);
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
      ? isAllowedSubframeUrl(details.url)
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
  const assets = app.isPackaged ? join(process.resourcesPath, 'webapp') : join(root, 'webapp/dist');
  const command = frontDoorCommand({ env: process.env, packaged: app.isPackaged, root, resourcesPath: process.resourcesPath, assets,
    electronExecPath: process.execPath, electronNodeVersion: process.versions.node });
  if (app.isPackaged && !existsSync(command.args[0])) throw new Error('Missing bundled backend');
  inAppBrowser = createInAppBrowser({
    ipcMain,
    WebContentsView,
    session,
    getWindow: () => window,
    getOrigin: () => backend?.origin,
    dataDir: data,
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
  const sendPermissionReply = message => {
    try { if (message) backend.reply(message); } catch { /* The parent pipe may close during shutdown. */ }
  };
  backend.on('permissions', message => {
    void handlePermissionRequest(message)
      .then(sendPermissionReply, () => sendPermissionReply({ id: message.id, error: 'unavailable' }));
  });
  updater = new UpdateCoordinator({ app, autoUpdater, shell, signedMac: false,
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
    if (!quitting) {
      const labels = getNativeLabels(desktopLocale);
      dialog.showErrorBox(labels.backendStoppedTitle, labels.backendStoppedMessage); app.quit();
    }
  });
  installApplicationMenu();
  const desktopChrome = process.platform === 'darwin' || process.platform === 'win32';
  const smokeActive = smokeModeEnabled();
  let smokePermissionPostRequests = 0;
  if (smokeActive) {
    window.webContents.session.webRequest.onBeforeRequest({ urls: [`${origin}/*`] }, (details, callback) => {
      if (details.requestMethod === 'POST' && new URL(details.url).pathname === '/api/desktop/permissions/request') {
        smokePermissionPostRequests += 1;
      }
      callback({});
    });
  }
  await window.loadURL(desktopChrome || smokeActive
    ? `${origin}/?xuenessDesktop=1` : origin);
  if (smokeActive) {
    const result = await window.webContents.executeJavaScript(String.raw`(async () => {
      const waitFor = async selector => {
        for (let n=0;n<100;n++) { const element=document.querySelector(selector); if (element) return element;
          await new Promise(resolve => setTimeout(resolve,100)); }
        throw new Error('UI did not render: '+selector);
      };
      for (let n=0;n<100 && !document.querySelector('[data-testid=xn-shell] [data-testid=xn-sidebar-action-new-task]');n++)
        await new Promise(resolve => setTimeout(resolve,100));
      const workbenchReady = !!document.querySelector('[data-testid=xn-shell] [data-testid=xn-sidebar-action-new-task]');
      if (!workbenchReady) throw new Error('Workbench did not render');
      const response = await fetch('/api/plugins'); const catalog = await response.json();
      const permissionOnboarding = await waitFor('[data-testid=desktop-permission-onboarding]');
      const onboardingSeen = !!permissionOnboarding;
      (await waitFor('[data-testid=desktop-permission-onboarding-skip-all]')).click();
      for (let n=0;n<100 && document.querySelector('[data-testid=desktop-permission-onboarding]');n++)
        await new Promise(resolve => setTimeout(resolve,100));
      const onboardingClosed = !document.querySelector('[data-testid=desktop-permission-onboarding]');
      if (!onboardingClosed) throw new Error('Permission guide did not close after skipping');
      const onboardingResponse = await fetch('/api/onboarding/desktop');
      const onboardingState = await onboardingResponse.json();
      const permissionResponse = await fetch('/api/desktop/permissions');
      const permissionSnapshot = await permissionResponse.json();
      const allowedPermissionStatuses = new Set(['granted','not-determined','denied','restricted','unknown','unsupported']);
      const permissionSnapshotValid = permissionResponse.ok && typeof permissionSnapshot.platform === 'string'
        && Array.isArray(permissionSnapshot.permissions) && permissionSnapshot.permissions.length === 4
        && ['accessibility','screen','fullDisk','microphone'].every(id => {
          const row = permissionSnapshot.permissions.find(item => item.id === id);
          return !!row && allowedPermissionStatuses.has(row.status) && typeof row.canRequest === 'boolean';
        });
      const permissionRows = Array.isArray(permissionSnapshot.permissions) ? permissionSnapshot.permissions : [];
      const fullDisk = permissionRows.find(item => item.id === 'fullDisk');
      const screen = permissionRows.find(item => item.id === 'screen');
      const permissionStatusHonest = permissionSnapshot.platform === 'darwin' ? fullDisk?.status === 'unknown'
        : permissionSnapshot.platform === 'win32' ? fullDisk?.status === 'unsupported' && screen?.status === 'unsupported'
          : permissionRows.every(item => item.status === 'unsupported') && permissionRows.length === 4;
      const settingsButton = document.querySelector('.xn-sidebar-footer__action[data-sidebar-navigate="true"]');
      if (!settingsButton) throw new Error('Settings action did not render');
      settingsButton.click();
      (await waitFor('[data-testid=xn-settings-nav-plugins]')).click();
      await waitFor('[data-testid=xn-installed-plugin-desktop]');
      const installedCards = document.querySelectorAll('[data-testid^="xn-installed-plugin-"]').length;
      document.querySelector('.xn-settings-view__extensions > summary').click();
      (await waitFor('[data-testid=xn-settings-nav-about]')).click();
      const dataDirectoryNode = await waitFor('[data-testid=desktop-data-directory]');
      const about = dataDirectoryNode.closest('[data-testid=desktop-about]');
      const versionText = about?.querySelector('header span')?.textContent || '';
      const version = versionText.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] || '';
      const aboutDataDirectory = dataDirectoryNode.textContent?.trim() || '';
      const oldDesktopNavAbsent = !document.querySelector('[data-testid=xn-settings-nav-desktop]');
      const clipWrite = await navigator.permissions.query({ name: 'clipboard-write' });
      const clipRead = await navigator.permissions.query({ name: 'clipboard-read' });
      const titlebar = document.querySelector('[data-testid=xn-desktop-titlebar]');
      const titlebarBrand = titlebar?.querySelector('.xn-desktop-titlebar__brand');
      const titlebarActions = titlebar?.querySelector('.xn-desktop-titlebar__actions');
      const titlebarInsets = titlebar && titlebarBrand && titlebarActions ? {
        brandLeft: Math.round(titlebarBrand.getBoundingClientRect().left),
        actionsRight: Math.round(window.innerWidth - titlebarActions.getBoundingClientRect().right),
      } : null;
      const windowBgToken = getComputedStyle(document.documentElement).getPropertyValue('--bg-window').trim();
      return { title: document.title, plugins: catalog.plugins.length,
        features: catalog.plugins.reduce((n,p) => n+p.features.length,0),
        onboardingSeen, onboardingClosed,
        onboardingCompleted: onboardingResponse.ok && onboardingState.completed === true,
        permissionSnapshotValid, permissionStatusHonest, permissionPlatform: permissionSnapshot.platform,
        permissionSnapshot,
        installedCards, aboutReady: !!about && !!version && !!aboutDataDirectory,
        aboutVersion: version, aboutDataDirectory, oldDesktopNavAbsent,
        titlebarPlatform: titlebar?.dataset.platform || null, titlebarInsets, windowBgToken,
        nodeAccess: typeof window.require !== 'undefined', workbenchReady, body: document.body.textContent.length,
        clipWriteGranted: clipWrite.state === 'granted', clipReadDenied: clipRead.state === 'denied' };
    })()`);
    const initialNativeBackground = window.getBackgroundColor?.() || null;
    const appearanceChecks = [];
    for (const palette of ['claudex', 'xueness']) for (const theme of ['light', 'dark']) {
      // Only the isolated packaged smoke run writes these fixture settings.
      await window.webContents.executeJavaScript(`(async () => {
        const csrf = await (await fetch('/api/csrf')).json();
        const response = await fetch('/api/settings/appearance', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.csrfToken },
          body: JSON.stringify({ values: { colorPalette: ${JSON.stringify(palette)}, theme: ${JSON.stringify(theme)} } }) });
        if (!response.ok) throw new Error('Appearance fixture could not be saved');
      })()`);
      await window.loadURL(`${origin}/?xuenessDesktop=1`);
      const appearance = await window.webContents.executeJavaScript(`(async () => {
        const visible = element => {
          if (!element) return false;
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0
            && rect.right <= innerWidth && rect.bottom <= innerHeight
            && style.visibility === 'visible' && style.display !== 'none';
        };
        let settled = false;
        for (let n=0;n<100;n++) {
          const sidebar = document.querySelector('#xn-shell-sidebar');
          const homeWorkspace = document.querySelector('[data-testid=xn-hero] [data-testid=xn-start-page-workspace-menu] > summary');
          if (document.querySelector('[data-testid=xn-shell] [data-testid=xn-sidebar-action-new-task]')
              && (document.documentElement.dataset.xnPalette || 'xueness') === ${JSON.stringify(palette)}
              && document.documentElement.dataset.xnTheme === ${JSON.stringify(theme)}
              // Cached document colors precede React settings and sidebar sizing.
              && sidebar && Math.abs(sidebar.getBoundingClientRect().width - ${palette === 'claudex' ? 340 : 270}) < 0.1
              // The production home workspace menu is lazy-loaded after the shell.
              && visible(homeWorkspace)) {
            settled = true;
            break;
          }
          await new Promise(resolve => setTimeout(resolve,100));
        }
        if (!settled) throw new Error('Appearance fixture sidebar and home workspace menu did not settle');
        const root = document.documentElement;
        const css = getComputedStyle(root);
        const history = document.querySelector('.xn-desktop-titlebar__history button');
        const actions = document.querySelector('.xn-desktop-titlebar__actions');
        const token = css.getPropertyValue('--bg-window').trim();
        const home = document.querySelector('[data-testid=xn-hero]');
        const workspaceMenu = home?.querySelector('[data-testid=xn-start-page-workspace-menu] > summary');
        const workspaceBand = workspaceMenu?.closest('.xn-hero__workspace, .xn-composer__top-content');
        const workspaceRect = workspaceMenu?.getBoundingClientRect();
        return { palette: root.dataset.xnPalette || 'xueness', theme: root.dataset.xnTheme,
          windowBgToken: token, chromeToken: css.getPropertyValue('--xn-native-titlebar-color').trim() || token,
          meta: document.querySelector('meta[name="theme-color"]')?.content,
          historyLeft: history?.getBoundingClientRect().left,
          actionsRight: actions ? innerWidth - actions.getBoundingClientRect().right : null,
          sidebarWidth: document.querySelector('#xn-shell-sidebar')?.getBoundingClientRect().width,
          sidebarRail: !!document.querySelector('.xn-shell-sidebar--with-rail'),
          compactTasks: !!document.querySelector('.xn-task-list__toolbar--compact'),
          classicTasks: !!document.querySelector('.xn-task-list__segments'),
          resizeHandle: !!document.querySelector('[data-testid=xn-sidebar-resizer]'),
          titlebarHeight: document.querySelector('.xn-desktop-titlebar')?.getBoundingClientRect().height,
          workspaceStrip: !!home?.querySelector('.xn-hero__workspace'),
          composerWorkspace: !!home?.querySelector('.xn-composer__top-content'),
          workspaceMenuVisible: visible(workspaceMenu),
          workspacePlacement: workspaceBand?.className || null,
          workspaceMenuBounds: workspaceRect ? { x: workspaceRect.x, y: workspaceRect.y,
            width: workspaceRect.width, height: workspaceRect.height } : null,
          nodeAccess: typeof window.require !== 'undefined' };
      })()`);
      if (typeof window.getBackgroundColor === 'function') {
        for (let n=0;n<50 && window.getBackgroundColor().toLowerCase() !== appearance.chromeToken?.toLowerCase();n++)
          await new Promise(resolve => setTimeout(resolve,20));
      }
      appearanceChecks.push({ ...appearance, nativeBackground: window.getBackgroundColor?.() || null });
      if (process.env.XUENESS_DESKTOP_SMOKE_SCREENSHOTS) {
        // Appearance changes animate (html[data-xn-vt] while a view transition
        // runs); capture the settled page, not the cross-fade.
        await window.webContents.executeJavaScript(`new Promise(done => { const start = Date.now();
          const tick = () => !document.documentElement.dataset.xnVt || Date.now() - start > 3000 ? setTimeout(done, 120) : setTimeout(tick, 30); tick(); })`);
        const captured = await window.webContents.capturePage();
        writeFileSync(join(process.env.XUENESS_DESKTOP_SMOKE_SCREENSHOTS, `${palette}-${theme}.png`), captured.toPNG());
      }
    }
    let dockTaskPopupReady = null;
    if (process.platform === 'darwin') {
      const tasks = app.dock?.getMenu?.()?.items?.find(item => ['任务与项目', 'Tasks and projects'].includes(item.label));
      if (tasks && BrowserWindow.getAllWindows) {
        tasks.click();
        dockTaskPopupReady = false;
        for (let attempt = 0; attempt < 100 && !dockTaskPopupReady; attempt++) {
          const popup = BrowserWindow.getAllWindows().find(candidate => candidate !== window && !candidate.isDestroyed()
            && candidate.webContents.getURL().startsWith(origin + '/api/desktop/tray'));
          if (popup) {
            try { dockTaskPopupReady = await popup.webContents.executeJavaScript("!!document.querySelector('.xn-tray-menu button[role=menuitem]')"); }
            catch { /* The popup may still be loading its production entry. */ }
          }
          if (!dockTaskPopupReady) await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    }
    writeFileSync(process.env.XUENESS_DESKTOP_SMOKE_FILE, JSON.stringify({ ...result,
      dockTaskPopupReady,
      nativeBackground: initialNativeBackground,
      appearanceChecks,
      nativeMenuLabels: Menu.getApplicationMenu?.()?.items?.map(item => item.label) || [],
      dockMenuLabels: app.dock?.getMenu?.()?.items?.map(item => item.label) || [],
      permissionPostRequests: smokePermissionPostRequests, noPermissionRequests: smokePermissionPostRequests === 0,
      updates: updater.status() }));
    app.quit();
  }
}
