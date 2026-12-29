'use strict';
const { resolve } = require('node:path');
const { OWNER, REPO, RELEASES_API, REQUEST_ID, compareVersions, normalizeVersion } = require('./update-common.cjs');
const { UpdateDownload } = require('./update-download.cjs');

class UpdateCoordinator extends UpdateDownload {
  install(version, acknowledge) {
    if (this.installPromise) return this.installPromise;
    const task = this._runInstall(version, acknowledge).finally(() => {
      if (this.installPromise === task) this.installPromise = null;
    });
    this.installPromise = task;
    return task;
  }

  async _runInstall(version, acknowledge) {
    if (!(await this.policyEnabled()) || !this.enabled || this.disposed) return this.status();
    const policyGeneration = this.policyGeneration;
    const normalized = normalizeVersion(version);
    if (!normalized || normalized !== this.latestVersion || normalized !== this.downloadedVersion
      || this.state.phase !== 'ready') {
      this.setState({ phase: 'error', version: this.latestVersion, percent: 0, reason: '请先下载当前稳定版更新。' });
      return this.status();
    }

    const isManualMac = this.platform === 'darwin' && !this.signedMac;
    if (isManualMac && !this.manualInstallerPath) return this.status();
    if (!isManualMac && (!this.packageSupported || this.installMode !== 'restart')) return this.status();
    if (isManualMac && !(await this.verifyMacInstaller(normalized))) {
      this.manualInstallerPath = null;
      this.downloadedVersion = null;
      this.setState({ phase: 'error', version: normalized, percent: 0, reason: 'DMG 完整性检查失败，已阻止打开。' });
      return this.status();
    }

    let preparation;
    try {
      preparation = await this.beforeInstall(normalized);
    } catch (error) {
      this.setState({ phase: 'ready', version: normalized, percent: 100, reason: this.safeError(error) });
      return this.status();
    }
    let stillAllowed = false;
    try { stillAllowed = Boolean(await this.isEnabledCallback()); } catch {}
    if (!stillAllowed || !this.enabled || this.disposed || policyGeneration !== this.policyGeneration) {
      if (!stillAllowed) void this.setEnabled(false);
      return this.status();
    }
    if (preparation !== true && preparation?.ok !== true) {
      this.setState({
        phase: 'ready',
        version: normalized,
        percent: 100,
        reason: this.safeError(new Error(String(preparation?.reason || '更新暂不能安装，请先结束正在运行的任务。'))),
      });
      return this.status();
    }

    const nextState = isManualMac
      ? {
          phase: 'opening-installer',
          version: normalized,
          percent: 100,
          reason: '正在打开 DMG。请先退出 Xueness，再在 Finder 中替换应用。',
        }
      : {
          phase: 'installing',
          version: normalized,
          percent: 100,
          reason: '正在退出并启动安装程序。',
        };
    this.setState(nextState);
    if (typeof acknowledge === 'function') acknowledge(this.status());

    try {
      if (typeof preparation?.afterReply === 'function') await preparation.afterReply();
      else if (typeof preparation?.afterAck === 'function') await preparation.afterAck();
      if (isManualMac) {
        if (!(await this.verifyMacInstaller(normalized))) {
          this.manualInstallerPath = null;
          this.downloadedVersion = null;
          this.setState({ phase: 'error', version: normalized, percent: 100, reason: 'DMG 完整性检查失败，已阻止打开。' });
          return this.status();
        }
        const openError = await this.shell.openPath(this.manualInstallerPath);
        if (openError) {
          this.setState({ phase: 'ready', version: normalized, percent: 100, reason: '无法打开 DMG，请稍后重试。' });
        } else {
          this.setState({
            phase: 'installer_opened',
            version: normalized,
            percent: 100,
            reason: 'DMG 已在 Finder 中打开。请先退出 Xueness（⌘Q），再把新的拖进「应用程序」替换，然后重新打开。',
          });
        }
      } else {
        this.installCommitted = true;
        this.autoUpdater.quitAndInstall(false, true);
      }
    } catch (error) {
      this.installCommitted = false;
      this.setState({ phase: 'ready', version: normalized, percent: 100, reason: this.safeError(error) });
    }
    return this.status();
  }

  async handleRequest(message, reply) {
    if (!message || message.type !== 'update' || typeof message.id !== 'string' || !REQUEST_ID.test(message.id)) return false;
    if (!['status', 'check', 'download', 'install', 'cancel'].includes(message.action)) {
      reply({ id: message.id, state: { ...this.status(), reason: '更新请求无效。' } });
      return true;
    }

    const acknowledge = state => reply({ id: message.id, state });
    let state;
    try {
      switch (message.action) {
        case 'status':
          state = this.status();
          acknowledge(state);
          break;
        case 'check':
          state = await this.check();
          acknowledge(state);
          break;
        case 'download':
          state = await this.download(message.version);
          acknowledge(state);
          break;
        case 'install':
          {
            let acknowledged = false;
            const acknowledgeInstall = response => { acknowledged = true; acknowledge(response); };
            state = await this.install(message.version, acknowledgeInstall);
            if (!acknowledged) acknowledge(state);
          }
          break;
        case 'cancel':
          this.cancel();
          state = this.status();
          acknowledge(state);
          break;
      }
    } catch (error) {
      state = { ...this.status(), phase: 'error', reason: this.safeError(error) };
      acknowledge(state);
    }
    return true;
  }

  cancel() {
    this.checkGeneration += 1;
    this.activeCheckGeneration = null;
    this.downloadGeneration += 1;
    this.activeUpdaterDownload = null;
    this.updaterDownloadPromise = null;
    this.downloadedVersion = null;
    this.manualInstallerPath = null;
    if (this.checkAbortController) {
      this.checkAbortController.abort();
      this.checkAbortController = null;
    }
    if (this.downloadToken) {
      this.downloadToken.cancel?.();
      this.downloadToken = null;
    }
    if (this.manualDownloadController) {
      this.manualDownloadController.abort();
      this.manualDownloadController = null;
    }
    this.setState({ phase: this.enabled ? 'cancelled' : 'disabled', version: this.latestVersion, percent: 0,
      reason: this.enabled ? '更新下载已取消。' : '更新功能已关闭。' });
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    if (this.timer) this.clearIntervalFn(this.timer);
    this.timer = null;
    this.checkGeneration += 1;
    if (this.installCommitted) {
      this.activeCheckGeneration = null;
      this.activeUpdaterDownload = null;
      this.downloadGeneration += 1;
      if (this.checkAbortController) {
        this.checkAbortController.abort();
        this.checkAbortController = null;
      }
      if (this.manualDownloadController) {
        this.manualDownloadController.abort();
        this.manualDownloadController = null;
      }
    } else {
      this.cancel();
    }
    for (const [event, listener] of this.updaterListeners) {
      this.autoUpdater?.removeListener?.(event, listener);
    }
    this.updaterListeners = [];
  }

  setState(state) {
    if (this.disposed) return;
    const nextState = { ...this.state, ...state };
    const progressFields = ['transferredBytes', 'totalBytes', 'bytesPerSecond'];
    if (state.phase === 'downloading') {
      for (const field of progressFields) {
        if (!Object.prototype.hasOwnProperty.call(state, field)) nextState[field] = null;
      }
    } else if (state.phase) {
      for (const field of progressFields) nextState[field] = null;
    }
    this.state = nextState;
    try { void Promise.resolve(this.publish(this.status())).catch(() => {}); } catch {}
  }

  safeError(error) {
    const message = typeof error?.message === 'string' ? error.message : String(error || '更新失败。');
    return message
      .replace(/https?:\/\/[^\s)]+/gi, '更新服务器')
      .replace(/["'](?:[A-Z]:\\|\/)[^"']*["']/gi, '本地路径')
      .replace(/(?:^|\s)(?:[A-Z]:\\|\/)[^\r\n]*/gi, ' 本地路径')
      .slice(0, 400);
  }
}

module.exports = {
  UpdateCoordinator,
  OWNER,
  REPO,
  RELEASES_API,
  normalizeVersion,
  compareVersions,
};
