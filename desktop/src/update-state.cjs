'use strict';
const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const { AUTO_CHECK_MS, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS, compareVersions, normalizeVersion, nonNegativeSafeInteger, positiveSafeInteger, nonNegativeFiniteNumber } = require('./update-common.cjs');

class UpdateState {
  constructor(options = {}) {
    const {
      app,
      autoUpdater,
      publish = () => {},
      isEnabled = () => false,
      autoDownload = () => true,
      beforeInstall = async () => ({ ok: false, reason: '桌面后端尚未确认没有正在运行的任务。' }),
      currentVersion,
      signedMac = false,
      platform = process.platform,
      arch = process.arch,
      portable,
      packaged = app?.isPackaged === true,
      shell,
      fetchImpl = globalThis.fetch,
      assetRequestImpl,
      monotonicNow = () => performance.now(),
      createCancellationToken,
      checkIntervalMs = AUTO_CHECK_MS,
      requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
      idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
      setIntervalFn = setInterval,
      clearIntervalFn = clearInterval,
      userDataPath,
    } = options;

    this.app = app;
    this.autoUpdater = autoUpdater;
    this.publish = publish;
    this.isEnabledCallback = isEnabled;
    this.autoDownloadCallback = autoDownload;
    this.beforeInstall = beforeInstall;
    this.currentVersionSource = currentVersion;
    this.signedMac = signedMac === true;
    this.platform = platform;
    this.arch = arch;
    this.portable = portable === true
      || Boolean(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE);
    this.packaged = packaged === true;
    this.shell = shell;
    this.fetchImpl = fetchImpl;
    this.assetRequestImpl = assetRequestImpl;
    this.monotonicNow = monotonicNow;
    this.createCancellationToken = createCancellationToken || (() => {
      const { CancellationToken } = require('electron-updater');
      return new CancellationToken();
    });
    this.checkIntervalMs = checkIntervalMs;
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0 ? requestTimeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
    this.idleTimeoutMs = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? idleTimeoutMs : DEFAULT_IDLE_TIMEOUT_MS;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.userDataPath = userDataPath || (() => app?.getPath?.('userData'));

    this.enabled = false;
    this.disposed = false;
    this.installCommitted = false;
    this.installPromise = null;
    this.policyGeneration = 0;
    this.timer = null;
    this.checkPromise = null;
    this.checkAgain = false;
    this.checkGeneration = 0;
    this.activeCheckGeneration = null;
    this.downloadGeneration = 0;
    this.updaterEventSequence = 0;
    this.downloadToken = null;
    this.updaterDownloadPromise = null;
    this.activeUpdaterDownload = null;
    this.manualDownloadController = null;
    this.manualDownloadPromise = null;
    this.manualInstallerPath = null;
    this.latestVersion = null;
    this.downloadedVersion = null;
    this.state = {
      phase: 'disabled',
      version: null,
      percent: 0,
      transferredBytes: null,
      totalBytes: null,
      bytesPerSecond: null,
      reason: '更新功能已关闭。',
    };
    this.updaterListeners = [];

    if (this.autoUpdater) this.configureUpdater();
  }

  get currentVersion() {
    const value = typeof this.currentVersionSource === 'function'
      ? this.currentVersionSource()
      : this.currentVersionSource;
    return String(value || this.app?.getVersion?.() || '0.0.0');
  }

  get installMode() {
    if (!this.packaged) return 'unsupported';
    if (this.platform === 'darwin' && !this.signedMac) return 'open-dmg';
    if (this.platform === 'win32' && this.portable) return 'unsupported';
    if ((this.platform === 'win32' || this.platform === 'darwin') && this.signedMac === true) return 'restart';
    if (this.platform === 'win32') return 'restart';
    return 'unsupported';
  }

  get packageSupported() {
    if (!this.packaged) return false;
    if (this.platform === 'win32') return !this.portable && Boolean(this.autoUpdater);
    if (this.platform === 'darwin') {
      return this.signedMac ? Boolean(this.autoUpdater) : Boolean(this.fetchImpl && this.shell?.openPath);
    }
    return false;
  }

  async policyEnabled() {
    if (!this.enabled || this.disposed) return false;
    let allowed = false;
    try {
      allowed = Boolean(await this.isEnabledCallback());
    } catch {}
    if (!this.enabled || this.disposed) return false;
    if (!allowed) {
      void this.setEnabled(false);
      return false;
    }
    return true;
  }

  status() {
    const mode = this.installMode;
    const active = this.enabled && !this.disposed;
    const supported = this.packageSupported;
    const ready = this.state.phase === 'ready'
      && this.downloadedVersion
      && this.downloadedVersion === this.state.version;
    const canDownload = active && supported && Boolean(this.latestVersion)
      && !['downloading', 'ready', 'installing', 'opening-installer', 'installer_opened'].includes(this.state.phase);
    const canInstall = active && supported && mode === 'restart' && Boolean(ready);
    const progressActive = active && supported && this.state.phase === 'downloading';
    const transferredBytes = progressActive ? nonNegativeSafeInteger(this.state.transferredBytes) : null;
    const totalBytes = progressActive ? positiveSafeInteger(this.state.totalBytes) : null;
    const bytesPerSecond = progressActive ? nonNegativeFiniteNumber(this.state.bytesPerSecond) : null;
    const remainingBytes = totalBytes !== null && transferredBytes !== null && totalBytes >= transferredBytes
      ? totalBytes - transferredBytes
      : null;
    const etaEstimate = remainingBytes !== null && bytesPerSecond !== null && bytesPerSecond > 0
      ? remainingBytes / bytesPerSecond
      : null;
    const etaSeconds = Number.isFinite(etaEstimate) ? etaEstimate : null;
    return {
      phase: supported ? (active ? this.state.phase : 'disabled') : 'unsupported',
      version: this.state.version || this.latestVersion || null,
      currentVersion: this.currentVersion,
      percent: Number.isFinite(this.state.percent) ? this.state.percent : 0,
      transferredBytes,
      totalBytes,
      bytesPerSecond,
      etaSeconds,
      reason: supported
        ? (active ? this.state.reason : '更新功能已关闭。')
        : this.unsupportedReason(),
      canInstall,
      canDownload,
      installMode: mode,
    };
  }

  unsupportedReason() {
    if (!this.packaged) return '开发或源码运行不检查更新。';
    if (this.platform === 'win32' && this.portable) return '便携版不支持应用内更新，请使用 NSIS 安装版。';
    if (this.platform === 'darwin' && !this.signedMac) {
      return '此 macOS 应用尚未签名，不能自动覆盖安装；可下载 DMG 并在 Finder 中手动替换应用。';
    }
    if (this.platform !== 'win32' && this.platform !== 'darwin') return '此平台暂不支持应用内更新。';
    return '当前安装方式暂不支持应用内更新。';
  }

  configureUpdater() {
    this.autoUpdater.autoDownload = false;
    this.autoUpdater.allowPrerelease = false;
    this.autoUpdater.allowDowngrade = false;
    this.autoUpdater.autoInstallOnAppQuit = false;
    if ('autoInstallEvent' in this.autoUpdater) this.autoUpdater.autoInstallEvent = 'manual';

    this.listen('checking-for-update', () => {
      if (!this.hasCurrentCheck()) return;
      this.setState({ phase: 'checking', version: this.latestVersion, percent: 0, reason: '正在检查稳定版更新。' });
    });
    this.listen('update-available', info => {
      if (!this.hasCurrentCheck()) return;
      if (this.acceptVersion(info?.version)) {
        this.setState({ phase: 'available', version: this.latestVersion, percent: 0, reason: '发现稳定版更新。' });
      }
    });
    this.listen('update-not-available', info => {
      if (!this.hasCurrentCheck()) return;
      const version = normalizeVersion(info?.version);
      this.latestVersion = null;
      this.downloadedVersion = null;
      if (version && compareVersions(version, this.currentVersion) === 0) {
        this.setState({ phase: 'current', version, percent: 0, reason: '当前已是最新稳定版。' });
      } else {
        this.setState({ phase: 'current', version: null, percent: 0, reason: '当前已是最新稳定版。' });
      }
    });
    this.listen('download-progress', info => {
      const active = this.activeUpdaterDownload;
      if (!this.hasCurrentUpdaterDownload()) return;
      void this.runDownloadEvent(active, () => {
        const percent = Number(info?.percent);
        this.setState({
          phase: 'downloading',
          version: active.version,
          percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0,
          transferredBytes: nonNegativeSafeInteger(info?.transferred),
          totalBytes: positiveSafeInteger(info?.total),
          bytesPerSecond: nonNegativeFiniteNumber(info?.bytesPerSecond),
          reason: '正在下载更新。',
        });
      });
    });
    this.listen('update-downloaded', info => {
      const active = this.activeUpdaterDownload;
      if (!this.hasCurrentUpdaterDownload()) return;
      void this.runDownloadEvent(active, () => {
        const version = normalizeVersion(info?.version || active.version);
        if (!version || version !== active.version || version !== this.latestVersion) return;
        this.downloadedVersion = version;
        this.setState({ phase: 'ready', version, percent: 100, reason: '更新已下载，可在确认后安装。' });
      });
    });
    this.listen('update-cancelled', () => {
      const active = this.activeUpdaterDownload;
      if (!this.hasCurrentUpdaterDownload()) return;
      void this.runDownloadEvent(active, () => {
        this.setState({ phase: 'cancelled', version: active.version, percent: 0, reason: '更新下载已取消。' });
      });
    });
    this.listen('error', error => {
      if (this.hasCurrentCheck()) {
        this.setState({ phase: 'error', version: this.latestVersion, percent: 0, reason: this.safeError(error) });
      }
      const active = this.activeUpdaterDownload;
      if (this.hasCurrentUpdaterDownload()) {
        void this.runDownloadEvent(active, () => {
          this.setState({ phase: 'error', version: active.version, percent: 0, reason: this.safeError(error) });
        });
      }
    });
  }

  listen(event, listener) {
    this.autoUpdater.on(event, listener);
    this.updaterListeners.push([event, listener]);
  }

  isAutoUpdaterActive() {
    return this.enabled && !this.disposed && this.packageSupported
      && !(this.platform === 'darwin' && !this.signedMac);
  }

  hasCurrentCheck() {
    return this.isAutoUpdaterActive() && this.activeCheckGeneration === this.checkGeneration;
  }

  hasCurrentUpdaterDownload() {
    const active = this.activeUpdaterDownload;
    return active !== null && this.isCurrentDownloadGeneration(active);
  }

  isCurrentDownloadGeneration(active) {
    return this.isAutoUpdaterActive()
      && active.generation === this.downloadGeneration
      && active.version === this.latestVersion
      && !active.token?.cancelled;
  }

  runDownloadEvent(active, apply) {
    const sequence = ++this.updaterEventSequence;
    if (!this.hasCurrentUpdaterDownload() || this.activeUpdaterDownload !== active) return;
    let policyResult;
    try { policyResult = this.isEnabledCallback(); } catch { policyResult = false; }
    const applyIfCurrent = allowed => {
      if (!allowed) {
        void this.setEnabled(false);
        return;
      }
      if (sequence !== this.updaterEventSequence || !this.isCurrentDownloadGeneration(active)) return;
      apply();
    };
    if (policyResult && typeof policyResult.then === 'function') {
      void Promise.resolve(policyResult).then(applyIfCurrent, () => applyIfCurrent(false));
      return;
    }
    applyIfCurrent(Boolean(policyResult));
  }
}

module.exports = { UpdateState };
