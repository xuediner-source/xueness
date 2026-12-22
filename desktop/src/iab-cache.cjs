'use strict';
const { lookup } = require('node:dns/promises');
const { realpathSync, statSync, watch } = require('node:fs');
const { join, resolve } = require('node:path');
const { DNS_CACHE_TTL_MS, DNS_CACHE_MAX_ENTRIES, POLICY_STAT_TTL_MS, isLink } = require('./iab-shared.cjs');
const { readIabPolicy, normalizeHost } = require('./iab-policy.cjs');

function createPolicyCache(dataDir) {
  const defaults = {
    allowLocalhost: false,
    allowProxyFakeIp: false,
    allowEvaluate: false,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
  if (typeof dataDir !== 'string' || !dataDir) {
    return { get: () => ({ ...defaults }), close: () => {} };
  }
  let cachedPolicy = null;
  let lastCheckedAt = 0;
  let lastMtimeMs = null;
  let lastSize = null;
  let dirty = true;
  let watcher = null;
  let watcherActive = false;
  let closed = false;

  const closeWatcher = () => {
    watcherActive = false;
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
  };

  const ensureWatcher = baseDir => {
    if (closed || watcherActive || !baseDir) return;
    try {
      watcher = watch(baseDir, { persistent: false }, (_event, filename) => {
        if (!filename || filename === 'browser-settings.json') dirty = true;
      });
      watcher.on?.('error', () => {
        closeWatcher();
        dirty = true;
      });
      watcherActive = true;
    } catch {
      closeWatcher();
    }
  };

  const get = ({ fresh = false } = {}) => {
    const now = Date.now();
    if (!fresh && cachedPolicy) {
      if (watcherActive && !dirty) return cachedPolicy;
      if (!watcherActive && !dirty && (now - lastCheckedAt) < POLICY_STAT_TTL_MS) return cachedPolicy;
    }
    lastCheckedAt = now;
    let baseDir;
    try {
      if (isLink(dataDir)) {
        cachedPolicy = { ...defaults };
        lastMtimeMs = null;
        lastSize = null;
        dirty = false;
        return cachedPolicy;
      }
      try { baseDir = realpathSync(dataDir); } catch { baseDir = resolve(dataDir); }
      ensureWatcher(baseDir);
      const file = join(baseDir, 'browser-settings.json');
      if (isLink(file)) {
        cachedPolicy = { ...defaults };
        lastMtimeMs = null;
        lastSize = null;
        dirty = false;
        return cachedPolicy;
      }
      let st = null;
      try { st = statSync(file); } catch { st = null; }
      if (!st) {
        cachedPolicy = { ...defaults };
        lastMtimeMs = null;
        lastSize = null;
        dirty = false;
        return cachedPolicy;
      }
      if (!fresh && !dirty && cachedPolicy && st.mtimeMs === lastMtimeMs && st.size === lastSize) {
        return cachedPolicy;
      }
      cachedPolicy = readIabPolicy(dataDir);
      lastMtimeMs = st.mtimeMs;
      lastSize = st.size;
      dirty = false;
      return cachedPolicy;
    } catch {
      cachedPolicy = { ...defaults };
      lastMtimeMs = null;
      lastSize = null;
      dirty = false;
      return cachedPolicy;
    }
  };

  return {
    get,
    close: () => {
      closed = true;
      closeWatcher();
    },
  };
}

function createDnsLookupCache(baseLookup) {
  const cache = new Map();
  const inflight = new Map();
  const cachedLookup = async (hostname, opts) => {
    const key = normalizeHost(hostname);
    if (!key) return [];
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) return hit.addresses;
    if (hit) cache.delete(key);
    const existing = inflight.get(key);
    if (existing) return existing;
    const pending = Promise.resolve()
      .then(() => baseLookup(key, opts))
      .then(result => {
        if (Array.isArray(result) && result.length > 0) {
          if (cache.size >= DNS_CACHE_MAX_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) cache.delete(oldestKey);
          }
          cache.set(key, { addresses: result, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
        }
        return result;
      })
      .finally(() => {
        if (inflight.get(key) === pending) inflight.delete(key);
      });
    inflight.set(key, pending);
    return pending;
  };
  return {
    lookup: cachedLookup,
    clear: () => { cache.clear(); inflight.clear(); },
  };
}

module.exports = { createPolicyCache, createDnsLookupCache };
