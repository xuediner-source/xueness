'use strict';
const { randomBytes, randomUUID } = require('node:crypto');
const fsp = require('node:fs/promises');
const { join } = require('node:path');
const { MAX_DOWNLOADS, MAX_DOWNLOAD_BYTES, pushRing, safeFilename } = require('./iab-shared.cjs');
const { isAllowedIabUrl, isAllowedSubresourceUrl } = require('./iab-policy.cjs');

function createSession({ state, actions, session, getOrigin, partition, lookupImpl, tabs, wcToTabId, cachedLookup, downloadDir, trackedDownloadFiles, activeDownloads, currentPolicy }) {
  function configureSession() {
    if (state.sessionConfigured || !session || typeof session.fromPartition !== 'function') return;
    state.sessionConfigured = true;
    state.iabSession = session.fromPartition(partition);
    if (!state.iabSession) return;
    if (downloadDir) void actions.ensureDownloadDir().catch(() => {});
    if (typeof state.iabSession.setPermissionRequestHandler === 'function') {
      state.iabSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    }
    if (typeof state.iabSession.setPermissionCheckHandler === 'function') {
      state.iabSession.setPermissionCheckHandler(() => false);
    }
    if (state.iabSession.webRequest && typeof state.iabSession.webRequest.onBeforeRequest === 'function') {
      state.iabSession.webRequest.onBeforeRequest((details, callback) => {
        const reqUrl = details?.url || '';
        const resourceType = details?.resourceType || 'other';
        const backendOrigin = getOrigin?.();
        const policy = currentPolicy();
        if (resourceType === 'mainFrame') {
          void isAllowedIabUrl(reqUrl, { policy, backendOrigin, bridgeOrigin: state.bridgeUrl, lookupImpl: cachedLookup })
            .then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
          return;
        }
        if (resourceType === 'subFrame') {
          if (reqUrl === 'about:blank' || reqUrl === 'about:srcdoc') {
            callback({});
            return;
          }
          void isAllowedIabUrl(reqUrl, { policy, backendOrigin, bridgeOrigin: state.bridgeUrl, lookupImpl: cachedLookup })
            .then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
          return;
        }
        void isAllowedSubresourceUrl(reqUrl, {
          policy,
          backendOrigin,
          bridgeOrigin: state.bridgeUrl,
          lookupImpl: cachedLookup,
          resourceType,
        }).then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
      });
    }
    if (typeof state.iabSession.on === 'function') {
      state.downloadListener = (_event, item, wc) => {
        if (state.disposed || !downloadDir) { try { item?.cancel?.(); } catch {} return; }
        const tabId = wc ? wcToTabId.get(wc) : null;
        const tab = tabId ? tabs.get(tabId) : null;
        try {
          const cleanName = safeFilename(item.getFilename?.());
          const uniqueSuffix = typeof randomUUID === 'function'
            ? randomUUID().slice(0, 8)
            : randomBytes(4).toString('hex');
          const target = join(downloadDir, `${Date.now()}-${uniqueSuffix}-${cleanName}`);
          item.setSavePath?.(target);
          let cancelled = false;
          const activeEntry = { item, target };
          activeDownloads.add(activeEntry);
          if (!state.downloadDirReady) {
            try { item.pause?.(); } catch {}
            void actions.ensureDownloadDir().then(
              () => {
                if (!cancelled && !state.disposed) {
                  try { item.resume?.(); } catch {}
                } else {
                  try { item.cancel?.(); } catch {}
                }
              },
              () => {
                cancelled = true;
                try { item.cancel?.(); } catch {}
              },
            );
          }
          item.on?.('updated', () => {
            if (cancelled) return;
            if (item.getReceivedBytes?.() > MAX_DOWNLOAD_BYTES) {
              cancelled = true;
              try { item.cancel?.(); } catch {}
              void actions.unlinkDownloadFile(target);
            }
          });
          item.once?.('done', (_e, state) => {
            activeDownloads.delete(activeEntry);
            void (async () => {
              if (state.disposed || cancelled || state !== 'completed') {
                await actions.unlinkDownloadFile(target);
                return;
              }
              try {
                const info = await fsp.stat(target);
                if (state.disposed || info.size > MAX_DOWNLOAD_BYTES) {
                  await actions.unlinkDownloadFile(target);
                  return;
                }
                trackedDownloadFiles.add(target);
                if (tab && tabs.has(tab.tabId) && !tab.webContents?.isDestroyed?.()) {
                  const evicted = pushRing(
                    tab.downloads,
                    { filename: cleanName, path: target, bytes: info.size, at: Date.now() },
                    MAX_DOWNLOADS,
                  );
                  for (const old of evicted) {
                    if (old?.path) void actions.unlinkDownloadFile(old.path);
                  }
                }
              } catch {
                await actions.unlinkDownloadFile(target);
              }
            })();
          });
        } catch {
          try { item?.cancel?.(); } catch {}
        }
      };
      state.iabSession.on('will-download', state.downloadListener);
    }
  }

  return { configureSession };
}

module.exports = { createSession };
