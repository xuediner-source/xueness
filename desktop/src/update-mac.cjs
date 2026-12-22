'use strict';
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { join, dirname, basename, resolve } = require('node:path');
const { OWNER, REPO, RELEASES_API, MAX_DMG_BYTES, MAX_CHECKSUMS_BYTES, MAX_RELEASE_METADATA_BYTES, compareVersions, normalizeVersion, supportsRedirect, responseError, cancelResponseBody } = require('./update-common.cjs');
const { UpdateState } = require('./update-state.cjs');

class MacUpdateSupport extends UpdateState {
  async checkMacRelease() {
    this.macReleaseAsset = null;
    const response = await this.fetchAllowedAsset(RELEASES_API, this.checkAbortController?.signal, {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    });
    if (!response.ok || !response.body) {
      await cancelResponseBody(response);
      throw responseError(response, 'GitHub release check');
    }
    const metadataLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(metadataLength) && metadataLength > MAX_RELEASE_METADATA_BYTES) {
      await response.body.cancel().catch(() => {});
      throw new Error('稳定版发布信息超过安全上限。');
    }
    const metadata = await this.readBoundedBody(response, MAX_RELEASE_METADATA_BYTES);
    let release;
    try { release = JSON.parse(metadata.toString('utf8')); }
    catch { throw new Error('稳定版发布信息无效。'); }
    if (release?.draft || release?.prerelease) return { current: true };
    const version = normalizeVersion(release?.tag_name);
    if (!version || compareVersions(version, this.currentVersion) <= 0) return { current: true };
    const name = this.macDmgName(version);
    const asset = Array.isArray(release.assets)
      ? release.assets.filter(item => item?.name === name)
      : [];
    if (asset.length !== 1 || typeof asset[0].browser_download_url !== 'string'
      || !this.isTrustedReleaseAssetUrl(asset[0].browser_download_url, release.tag_name, name)) {
      throw new Error('稳定版发布缺少此 Mac 架构的可信 DMG。');
    }
    const selected = asset[0];
    const size = Number(selected.size);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_DMG_BYTES) {
      throw new Error('稳定版 DMG 大小无效或超过安全上限。');
    }
    const sha256 = await this.resolveMacAssetDigest(selected, release);
    if (!sha256) throw new Error('无法校验稳定版 DMG 的 SHA-256，已阻止打开。');
    this.macReleaseAsset = {
      version,
      tag: release.tag_name,
      name,
      url: selected.browser_download_url,
      size,
      sha256,
    };
    return { version };
  }

  macDmgName(version) {
    return 'Xueness-' + version + '-macos-' + this.arch + '.dmg';
  }

  isTrustedReleaseAssetUrl(value, tag, expectedName) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port
        || url.username || url.password) return false;
      const pathParts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
      return pathParts.length >= 6
        && pathParts[0] === OWNER
        && pathParts[1] === REPO
        && pathParts[2] === 'releases'
        && pathParts[3] === 'download'
        && pathParts[4] === tag
        && pathParts.slice(5).join('/') === expectedName;
    } catch {
      return false;
    }
  }

  async resolveMacAssetDigest(asset, release) {
    if (asset.digest !== undefined && asset.digest !== null) {
      const digest = /^sha256:([a-f0-9]{64})$/i.exec(String(asset.digest));
      return digest ? digest[1].toLowerCase() : null;
    }
    const checksumAssets = Array.isArray(release.assets)
      ? release.assets.filter(item => item?.name === 'SHA256SUMS.txt')
      : [];
    if (checksumAssets.length !== 1) return null;
    const checksum = checksumAssets[0];
    const checksumSize = Number(checksum.size);
    if (!Number.isSafeInteger(checksumSize) || checksumSize <= 0 || checksumSize > MAX_CHECKSUMS_BYTES
      || typeof checksum.browser_download_url !== 'string'
      || !this.isTrustedReleaseAssetUrl(checksum.browser_download_url, release.tag_name, 'SHA256SUMS.txt')) return null;
    const response = await this.fetchAllowedAsset(checksum.browser_download_url, this.checkAbortController?.signal);
    if (!response.ok || !response.body) {
      await response.body?.cancel?.().catch?.(() => {});
      return null;
    }
    const declaredSize = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declaredSize) && declaredSize > MAX_CHECKSUMS_BYTES) {
      await response.body.cancel().catch(() => {});
      return null;
    }
    const bytes = await this.readBoundedBody(response, MAX_CHECKSUMS_BYTES);
    if (bytes.length !== checksumSize) return null;
    const contents = bytes.toString('utf8');
    let selectedDigest = null;
    for (const line of contents.split(/\r?\n/)) {
      const match = /^\s*([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line);
      if (match && match[2] === asset.name) {
        if (selectedDigest) return null;
        selectedDigest = match[1].toLowerCase();
      }
    }
    return selectedDigest;
  }

  async readBoundedBody(response, maxBytes) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        let timer = null;
        const result = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              void reader.cancel().catch(() => {});
              reject(new Error('更新响应超时。'));
            }, this.idleTimeoutMs);
            timer.unref?.();
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        if (result.done) break;
        total += result.value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('校验文件超过安全上限。');
        }
        chunks.push(Buffer.from(result.value));
      }
      return Buffer.concat(chunks, total);
    } finally {
      reader.releaseLock();
    }
  }

  async ensureSafeUpdatesDir() {
    const baseDir = this.userDataPath();
    if (!baseDir || typeof baseDir !== 'string') throw new Error('更新目录不可用。');
    const baseStat = await fs.lstat(baseDir).catch(() => null);
    if (baseStat && (!baseStat.isDirectory() || baseStat.isSymbolicLink())) {
      throw new Error('更新目录不安全。');
    }
    const folder = join(baseDir, 'updates');
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const folderStat = await fs.lstat(folder);
    if (!folderStat.isDirectory() || folderStat.isSymbolicLink()) {
      throw new Error('更新目录不能为符号链接。');
    }
    return folder;
  }

  async pruneOldDmgs(folder, keepPath = null) {
    try {
      const entries = await fs.readdir(folder, { withFileTypes: true });
      const keepName = keepPath ? basename(keepPath) : null;
      for (const entry of entries) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        if (entry.name === keepName) continue;
        if (entry.name.endsWith('.dmg') || entry.name.endsWith('.dmg.partial')) {
          await fs.rm(join(folder, entry.name), { force: true }).catch(() => {});
        }
      }
    } catch { /* best-effort cleanup */ }
  }

  async downloadTrustedDmg(version, signal, onProgress) {
    const release = this.macReleaseAsset;
    if (!release || release.version !== version || !this.isTrustedReleaseAssetUrl(release.url, release.tag, release.name)
      || !Number.isSafeInteger(release.size) || release.size <= 0 || release.size > MAX_DMG_BYTES
      || !/^[a-f0-9]{64}$/.test(release.sha256 || '')) {
      throw new Error('DMG 资产不属于已验证的稳定版。');
    }
    const response = await this.fetchAllowedAsset(release.url, signal);
    if (!response.ok || !response.body) {
      await cancelResponseBody(response);
      throw responseError(response, 'DMG 下载');
    }
    const expectedLength = Number(response.headers?.get?.('content-length')) || 0;
    if (expectedLength > MAX_DMG_BYTES || (expectedLength > 0 && expectedLength !== release.size)) {
      await response.body.cancel().catch(() => {});
      throw new Error('DMG 文件大小与发布记录不符。');
    }
    let tempPath = null;
    let transferred = 0;
    const sha256 = createHash('sha256');
    const monotonicNow = this.monotonicNow;
    const idleController = new AbortController();
    let idleTimer = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idleController.abort(new Error('DMG 下载超时。')), this.idleTimeoutMs);
      idleTimer.unref?.();
    };
    const clearIdleTimer = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const combinedSignal = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, idleController.signal])
      : idleController.signal;
    const forwardAbort = () => idleController.abort(signal?.reason);
    if (signal && typeof AbortSignal.any !== 'function') {
      if (signal.aborted) forwardAbort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        resetIdleTimer();
        transferred += chunk.length;
        if (transferred > release.size || transferred > MAX_DMG_BYTES) {
          callback(new Error('DMG 文件超过发布记录的大小。'));
          return;
        }
        sha256.update(chunk);
        let sampledAt = null;
        try {
          const value = monotonicNow();
          if (Number.isFinite(value)) sampledAt = value;
        } catch {}
        onProgress({ transferredBytes: transferred, totalBytes: release.size, sampledAt });
        callback(null, chunk);
      },
    });
    try {
      const folder = await this.ensureSafeUpdatesDir();
      const finalPath = join(folder, 'Xueness-' + version + '-macos-' + this.arch + '-' + randomUUID() + '.dmg');
      tempPath = finalPath + '.partial';
      resetIdleTimer();
      await pipeline(
        Readable.fromWeb(response.body),
        meter,
        createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
        { signal: combinedSignal },
      );
      clearIdleTimer();
      if (transferred !== release.size) throw new Error('DMG 文件大小与发布记录不符。');
      if (sha256.digest('hex') !== release.sha256) throw new Error('DMG 的 SHA-256 校验失败。');
      await fs.rename(tempPath, finalPath);
      tempPath = null;
      await this.pruneOldDmgs(folder, finalPath);
      return finalPath;
    } catch (error) {
      clearIdleTimer();
      await cancelResponseBody(response);
      if (tempPath) await fs.rm(tempPath, { force: true }).catch(() => {});
      if (idleController.signal.aborted && !signal?.aborted) {
        throw new Error('DMG 下载超时，请稍后重试。');
      }
      throw error;
    } finally {
      clearIdleTimer();
      if (signal && typeof AbortSignal.any !== 'function') {
        signal.removeEventListener('abort', forwardAbort);
      }
    }
  }

  async fetchAllowedAsset(initialUrl, signal, headers = {}) {
    let current = new URL(initialUrl);
    if (!supportsRedirect(current)) throw new Error('更新资产下载地址不可信。');
    const requestHeaders = { 'user-agent': 'Xueness-desktop-updater', ...headers };
    if (this.assetRequestImpl) {
      return this.assetRequestImpl(current, {
        headers: requestHeaders,
        signal,
        isAllowedUrl: supportsRedirect,
        maxRedirects: 5,
        requestTimeoutMs: this.requestTimeoutMs,
        idleTimeoutMs: this.idleTimeoutMs,
      });
    }
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      if (!supportsRedirect(current)) throw new Error('更新资产下载地址不可信。');
      const timeoutSignal = typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(this.requestTimeoutMs)
        : null;
      const hopSignal = signal && timeoutSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeoutSignal])
        : (signal || timeoutSignal || undefined);
      const response = await this.fetchImpl(current, {
        redirect: 'manual',
        headers: requestHeaders,
        signal: hopSignal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers?.get?.('location');
      await cancelResponseBody(response);
      if (!location) throw new Error('更新资产重定向无效。');
      current = new URL(location, current);
    }
    throw new Error('更新资产重定向次数过多。');
  }

  async verifyMacInstaller(version) {
    const release = this.macReleaseAsset;
    const filePath = this.manualInstallerPath;
    if (!release || release.version !== version || !filePath || !release.sha256) return false;
    try {
      const expectedFolder = resolve(join(this.userDataPath(), 'updates'));
      const parentDir = resolve(dirname(filePath));
      if (parentDir !== expectedFolder) return false;
      const baseStat = await fs.lstat(this.userDataPath());
      if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) return false;
      const dirStat = await fs.lstat(parentDir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
      const info = await fs.lstat(filePath);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== release.size) return false;
      const digest = createHash('sha256');
      let size = 0;
      for await (const chunk of createReadStream(filePath)) {
        size += chunk.length;
        if (size > release.size) return false;
        digest.update(chunk);
      }
      return size === release.size && digest.digest('hex') === release.sha256;
    } catch {
      return false;
    }
  }
}

module.exports = { MacUpdateSupport };
