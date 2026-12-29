'use strict';
const fs = require('node:fs/promises');
const { resolve } = require('node:path');
const { compareVersions, normalizeVersion, nonNegativeFiniteNumber } = require('./update-common.cjs');
const { MacUpdateSupport } = require('./update-mac.cjs');

class UpdateDownload extends MacUpdateSupport {
  async setEnabled(enabled) {
    const policyGeneration = ++this.policyGeneration;
    const shouldEnable = Boolean(enabled) && this.packageSupported && !this.disposed;
    if (!shouldEnable) {
      this.enabled = false;
      this.checkGeneration += 1;
      if (this.timer) this.clearIntervalFn(this.timer);
      this.timer = null;
      this.cancel();
      this.setState({ phase: 'disabled', version: this.latestVersion, percent: 0, reason: '更新功能已关闭。' });
      return this.status();
    }

    let effective = false;
    try { effective = Boolean(await this.isEnabledCallback()); } catch {}
    if (policyGeneration !== this.policyGeneration || this.disposed) return this.status();
    if (!effective) {
      this.enabled = false;
      if (this.timer) this.clearIntervalFn(this.timer);
      this.timer = null;
      this.checkGeneration += 1;
      this.cancel();
      this.setState({ phase: 'disabled', version: this.latestVersion, percent: 0, reason: '更新插件未启用。' });
      return this.status();
    }

    const wasEnabled = this.enabled;
    this.enabled = true;
    if (!this.timer && Number.isFinite(this.checkIntervalMs) && this.checkIntervalMs > 0) {
      this.timer = this.setIntervalFn(() => {
        if (this.enabled && !this.disposed) void this.check();
      }, this.checkIntervalMs);
      this.timer?.unref?.();
    }
    if (!wasEnabled) {
      this.setState({ phase: 'checking', version: this.latestVersion, percent: 0, reason: '正在检查稳定版更新。' });
      void this.check();
    }
    return this.status();
  }

  check() {
    if (this.checkPromise) {
      this.checkAgain = true;
      return this.checkPromise;
    }
    this.checkPromise = this.runCheck().finally(() => {
      this.checkPromise = null;
      const runAgain = this.checkAgain;
      this.checkAgain = false;
      if (runAgain && this.enabled && !this.disposed) void this.check();
    });
    return this.checkPromise;
  }

  async runCheck() {
    const requestedGeneration = this.checkGeneration;
    if (!(await this.policyEnabled()) || requestedGeneration !== this.checkGeneration
      || !this.enabled || this.disposed) return this.status();
    if (!this.packageSupported) return this.status();

    const generation = ++this.checkGeneration;
    this.activeCheckGeneration = generation;
    const checkController = this.platform === 'darwin' && !this.signedMac ? new AbortController() : null;
    if (checkController) this.checkAbortController = checkController;
    this.setState({ phase: 'checking', version: this.latestVersion, percent: 0, reason: '正在检查稳定版更新。' });
    try {
      const result = await (this.platform === 'darwin' && !this.signedMac
      ? this.checkMacRelease()
      : this.checkElectronRelease());
      if (generation !== this.checkGeneration || !(this.enabled && !this.disposed)) return this.status();
      if (result?.version) this.acceptVersion(result.version);
      else if (result?.current) {
        this.latestVersion = null;
        this.downloadedVersion = null;
        this.macReleaseAsset = null;
      }
      if (!this.latestVersion) {
        this.setState({
          phase: 'current',
          version: result?.current ? this.currentVersion : null,
          percent: 0,
          reason: '当前已是最新稳定版。',
        });
      } else {
        if (this.downloadedVersion === this.latestVersion
          && (this.platform !== 'darwin' || this.signedMac || this.manualInstallerPath)) {
          this.setState({
            phase: 'ready',
            version: this.latestVersion,
            percent: 100,
            reason: this.platform === 'darwin' && !this.signedMac
              ? 'DMG 已下载。选择“打开安装器”，然后退出 Xueness，在 Finder 中替换应用。'
              : '更新已下载，可在确认后安装。',
          });
        } else {
          this.setState({ phase: 'available', version: this.latestVersion, percent: 0, reason: '发现稳定版更新。' });
          let shouldDownload = false;
          try { shouldDownload = Boolean(await this.autoDownloadCallback()); } catch {}
          if (shouldDownload && generation === this.checkGeneration && this.enabled && !this.disposed) {
            void this.download(this.latestVersion);
          }
        }
      }
      return this.status();
    } catch (error) {
      if (generation === this.checkGeneration && this.enabled && !this.disposed) {
        this.setState({ phase: 'error', version: this.latestVersion, percent: 0, reason: this.safeError(error) });
      }
      return this.status();
    } finally {
      if (this.activeCheckGeneration === generation) this.activeCheckGeneration = null;
      if (this.checkAbortController === checkController) this.checkAbortController = null;
    }
  }

  async checkElectronRelease() {
    if (!this.autoUpdater) throw new Error('更新服务不可用。');
    let timer = null;
    const result = await Promise.race([
      Promise.resolve().then(() => this.autoUpdater.checkForUpdates()),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('检查更新超时，请稍后重试。')), this.requestTimeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    const info = result?.updateInfo || result?.versionInfo;
    if (result?.isUpdateAvailable === false) return { current: true };
    const version = normalizeVersion(info?.version);
    if (!version || compareVersions(version, this.currentVersion) <= 0) {
      this.latestVersion = null;
      return { current: true };
    }
    return { version };
  }

  acceptVersion(rawVersion) {
    const version = normalizeVersion(rawVersion);
    if (!version || compareVersions(version, this.currentVersion) <= 0) {
      this.latestVersion = null;
      this.downloadedVersion = null;
      return false;
    }
    this.latestVersion = version;
    return true;
  }

  async download(version) {
    const requestedGeneration = this.downloadGeneration;
    if (!(await this.policyEnabled()) || requestedGeneration !== this.downloadGeneration
      || !this.enabled || this.disposed) return this.status();
    if (!this.packageSupported) return this.status();
    const normalized = normalizeVersion(version);
    if (!normalized || !this.latestVersion || normalized !== this.latestVersion) {
      this.setState({ phase: 'error', version: null, percent: 0, reason: '更新版本无效，请重新检查更新。' });
      return this.status();
    }
    if (this.downloadedVersion === normalized) return this.status();
    if (this.downloadToken || this.updaterDownloadPromise || this.manualDownloadController) return this.status();

    this.setState({ phase: 'downloading', version: normalized, percent: 0, reason: '正在下载更新。' });
    if (this.platform === 'darwin' && !this.signedMac) {
      this.startMacDmgDownload(normalized);
    } else {
      this.startUpdaterDownload(normalized);
    }
    return this.status();
  }

  startUpdaterDownload(version) {
    let token;
    try {
      token = this.createCancellationToken();
      this.downloadToken = token;
    } catch (error) {
      this.setState({ phase: 'error', version, percent: 0, reason: this.safeError(error) });
      return;
    }
    const generation = ++this.downloadGeneration;
    const active = { generation, version, token };
    this.activeUpdaterDownload = active;
    const task = Promise.resolve()
      .then(() => this.autoUpdater.downloadUpdate(token))
      .catch(error => {
        if (!this.hasCurrentUpdaterDownload() || active.generation !== generation || this.disposed) return;
        this.setState({ phase: 'error', version, percent: 0, reason: this.safeError(error) });
      })
      .finally(() => {
        if (this.downloadToken === token) this.downloadToken = null;
        if (this.activeUpdaterDownload === active) this.activeUpdaterDownload = null;
        if (this.updaterDownloadPromise === task) this.updaterDownloadPromise = null;
        token?.dispose?.();
      });
    this.updaterDownloadPromise = task;
  }

  startMacDmgDownload(version) {
    const generation = ++this.downloadGeneration;
    const controller = new AbortController();
    let previousSampleAt = null;
    let previousTransferredBytes = null;
    this.manualDownloadController = controller;
    const task = this.downloadTrustedDmg(version, controller.signal, progress => {
      if (generation !== this.downloadGeneration || !this.enabled) return;
      const sampledAt = progress.sampledAt;
      const elapsedMs = Number.isFinite(sampledAt) && Number.isFinite(previousSampleAt)
        ? sampledAt - previousSampleAt
        : 0;
      const deltaBytes = previousTransferredBytes !== null
        ? progress.transferredBytes - previousTransferredBytes
        : 0;
      const bytesPerSecond = elapsedMs > 0 && deltaBytes >= 0 ? deltaBytes / (elapsedMs / 1000) : null;
      if (Number.isFinite(sampledAt) && Number.isSafeInteger(progress.transferredBytes)) {
        previousSampleAt = sampledAt;
        previousTransferredBytes = progress.transferredBytes;
      }
      this.setState({
        phase: 'downloading',
        version,
        percent: Math.max(0, Math.min(99, progress.transferredBytes / progress.totalBytes * 100)),
        transferredBytes: progress.transferredBytes,
        totalBytes: progress.totalBytes,
        bytesPerSecond: nonNegativeFiniteNumber(bytesPerSecond),
        reason: '正在下载 DMG 安装器。',
      });
    })
      .then(async path => {
        if (generation !== this.downloadGeneration || !this.enabled || this.disposed) {
          await fs.rm(path, { force: true }).catch(() => {});
          return;
        }
        const previousPath = this.manualInstallerPath;
        this.manualInstallerPath = path;
        this.downloadedVersion = version;
        if (previousPath && previousPath !== path) {
          await fs.rm(previousPath, { force: true }).catch(() => {});
        }
        this.setState({
          phase: 'ready',
          version,
          percent: 100,
          reason: 'DMG 已下载。选择“打开安装器”，然后退出 Xueness，在 Finder 中替换应用。',
        });
      })
      .catch(error => {
        if (generation !== this.downloadGeneration || this.disposed || !this.enabled) return;
        if (controller.signal.aborted) {
          this.setState({ phase: 'cancelled', version, percent: 0, reason: 'DMG 下载已取消。' });
        } else {
          this.setState({ phase: 'error', version, percent: 0, reason: this.safeError(error) });
        }
      })
      .finally(() => {
        if (this.manualDownloadController === controller) this.manualDownloadController = null;
        if (this.manualDownloadPromise === task) this.manualDownloadPromise = null;
      });
    this.manualDownloadPromise = task;
  }
}

module.exports = { UpdateDownload };
