'use strict';

const { copyFileSync, constants, openSync, closeSync, fsyncSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const fsp = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { dirname, join } = require('node:path');

const FILE_VERSION = 1;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_KEY_LENGTH = 4096;
const DEFAULT_FLUSH_DELAY_MS = 150;
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 5;
const WAIT_BUFFER = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSync(ms) {
  if (WAIT_BUFFER && typeof Atomics?.wait === 'function') {
    try { Atomics.wait(WAIT_BUFFER, 0, 0, ms); return; } catch {}
  }
  const end = Date.now() + ms;
  while (Date.now() < end) { /* bounded short retry backoff */ }
}

function renameSyncWithRetry(source, target) {
  let lastError;
  for (let attempt = 0; attempt < RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      lastError = error;
      if (process.platform !== 'win32' || !RETRY_CODES.has(error?.code) || attempt + 1 >= RENAME_MAX_ATTEMPTS) {
        throw error;
      }
      sleepSync(20 * (attempt + 1));
    }
  }
  throw lastError;
}

async function renameAsyncWithRetry(source, target) {
  let lastError;
  for (let attempt = 0; attempt < RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      await fsp.rename(source, target);
      return;
    } catch (error) {
      lastError = error;
      if (process.platform !== 'win32' || !RETRY_CODES.has(error?.code) || attempt + 1 >= RENAME_MAX_ATTEMPTS) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
  throw lastError;
}
const DRAFT_PREFIX = 'xueness:composer-drafts:v1:';
const HISTORY_PREFIX = 'xueness:chat-prompt-history:';
const EXACT_KEYS = new Set([
  'xueness.sessions.pane-layout.v2',
  'xueness.sessions.pane-layout.v1',
  'xueness.sidebar-widths.v1',
  'xueness.sidebar-collapsed.v1',
]);

function encodedSuffix(key, prefix) {
  const suffix = key.slice(prefix.length);
  if (!suffix || suffix.length > 2048) return false;
  try { return encodeURIComponent(decodeURIComponent(suffix)) === suffix; }
  catch { return false; }
}

function valueLimit(key) {
  if (key.startsWith(DRAFT_PREFIX)) return 4 * 1024 * 1024;
  if (key.startsWith(HISTORY_PREFIX)) return 1024 * 1024;
  if (key === 'xueness.sessions.pane-layout.v1' || key === 'xueness.sessions.pane-layout.v2') return 128 * 1024;
  return 4096;
}

function assertAllowedKey(key) {
  if (typeof key !== 'string' || key.length > MAX_KEY_LENGTH
      || !(EXACT_KEYS.has(key) || key.startsWith(DRAFT_PREFIX) && encodedSuffix(key, DRAFT_PREFIX)
        || key.startsWith(HISTORY_PREFIX) && encodedSuffix(key, HISTORY_PREFIX))) {
    throw new TypeError('Unsupported desktop storage key');
  }
}

function containsAttachmentPayload(root) {
  const stack = [root];
  const seen = new Set();
  while (stack.length > 0) {
    const value = stack.pop();
    if (!value || typeof value !== 'object') continue;
    if (seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) stack.push(value[i]);
      continue;
    }
    for (const [key, child] of Object.entries(value)) {
      if (/^(attachments?|attachmentdata|dataurl|base64|contentbase64|bytes)$/i.test(key)) return true;
      if (child && typeof child === 'object') stack.push(child);
    }
  }
  return false;
}

function assertValue(key, value) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > valueLimit(key)) {
    throw new RangeError('Desktop storage value exceeds its limit');
  }
  if (key.startsWith(DRAFT_PREFIX)) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { throw new TypeError('Invalid composer draft record'); }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1
        || !parsed.scopes || typeof parsed.scopes !== 'object' || Array.isArray(parsed.scopes)
        || containsAttachmentPayload(parsed)) throw new TypeError('Invalid composer draft record');
  } else if (key.startsWith(HISTORY_PREFIX)) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { throw new TypeError('Invalid prompt history record'); }
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) {
      throw new TypeError('Invalid prompt history record');
    }
  }
}

function createDesktopStateStore(filePath, options = {}) {
  const flushDelayMs = Number.isFinite(options.flushDelayMs) && options.flushDelayMs >= 0
    ? Math.trunc(options.flushDelayMs)
    : DEFAULT_FLUSH_DELAY_MS;
  let entries = Object.create(null);
  let writable = true;
  let dirty = false;
  let flushTimer = null;
  let flushing = null;
  let revision = 0;
  let savedRevision = 0;

  /** Sets a file that cannot be used as it is aside. Drafts are the user's words: without a copy of them nothing is overwritten. */
  function preserve(move) {
    const backupPath = `${filePath}.corrupt-${Date.now()}-${randomUUID().slice(0, 8)}`;
    if (move) { try { renameSyncWithRetry(filePath, backupPath); return true; } catch { /* copy it instead */ } }
    try { copyFileSync(filePath, backupPath, constants.COPYFILE_EXCL); return true; }
    catch { return false; }
  }

  let existingStat = null;
  try {
    existingStat = lstatSync(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') writable = false;
  }

  if (existingStat) {
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
      writable = false;
    } else {
      try {
        if (existingStat.size > MAX_FILE_BYTES) throw new Error('Invalid desktop state file');
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!parsed || parsed.version !== FILE_VERSION || !parsed.entries
            || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
          throw new Error('Invalid desktop state file');
        }
        const loaded = Object.create(null);
        let refused = false;
        for (const [key, value] of Object.entries(parsed.entries)) {
          // One bad record costs that record, not every other draft and the prompt history.
          try {
            if (typeof value !== 'string') throw new Error('Invalid desktop state entry');
            if (key.startsWith(DRAFT_PREFIX) || key.startsWith(HISTORY_PREFIX) || EXACT_KEYS.has(key)) {
              assertAllowedKey(key);
              assertValue(key, value);
            }
            loaded[key] = value;
          } catch { refused = true; }
        }
        entries = loaded;
        if (refused) writable = preserve(false);
      } catch {
        // Recover from a corrupted state file by backing it up and starting fresh.
        entries = Object.create(null);
        writable = preserve(true);
      }
    }
  }

  function serializeEntries(targetEntries) {
    const raw = JSON.stringify({ version: FILE_VERSION, entries: targetEntries });
    if (Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) throw new RangeError('Desktop storage is full');
    return raw;
  }

  function writeSyncSnapshot(raw) {
    if (!writable) throw new Error('Desktop storage is unavailable');
    const temporary = join(dirname(filePath), `.desktop-state-${randomUUID()}.tmp`);
    let fd;
    try {
      fd = openSync(temporary, 'wx', 0o600);
      writeFileSync(fd, raw, 'utf8');
      fsyncSync(fd);
      closeSync(fd); fd = undefined;
      renameSyncWithRetry(temporary, filePath);
    } catch (error) {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
      try { unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  async function writeAsyncSnapshot(raw, written) {
    if (!writable) return;
    const temporary = join(dirname(filePath), `.desktop-state-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fsp.open(temporary, 'wx', 0o600);
      await handle.writeFile(raw, 'utf8');
      await handle.sync();
      await handle.close(); handle = undefined;
      // A save on quit may have overtaken this one; it holds at least as much.
      if (savedRevision >= written) { await fsp.unlink(temporary); return; }
      await renameAsyncWithRetry(temporary, filePath);
      savedRevision = Math.max(savedRevision, written);
    } catch (error) {
      if (handle !== undefined) { try { await handle.close(); } catch {} }
      try { await fsp.unlink(temporary); } catch {}
      throw error;
    }
  }

  async function flushAsync() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!writable || !dirty) return;
    if (flushing) {
      await flushing;
      if (dirty) return flushAsync();
      return;
    }
    flushing = (async () => {
      while (dirty && writable) {
        const snapshot = Object.assign(Object.create(null), entries), written = revision;
        dirty = false;
        let raw;
        try { raw = serializeEntries(snapshot); }
        catch { return; }
        try {
          await writeAsyncSnapshot(raw, written);
        } catch {
          dirty = true;
          return;
        }
      }
    })();
    try { await flushing; }
    finally { flushing = null; }
  }

  function scheduleFlush() {
    if (!writable) return;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushAsync();
    }, flushDelayMs);
    flushTimer.unref?.();
  }

  function flushSync() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    // A save still under way counts as unsaved: the application may be gone before it lands.
    if (!writable || savedRevision >= revision) return;
    const raw = serializeEntries(entries), written = revision;
    writeSyncSnapshot(raw);
    dirty = false;
    savedRevision = Math.max(savedRevision, written);
  }

  return {
    getItem(key) {
      try { assertAllowedKey(key); } catch { return null; }
      return Object.hasOwn(entries, key) ? entries[key] : null;
    },
    setItem(key, value) {
      assertAllowedKey(key);
      assertValue(key, value);
      if (!writable) throw new Error('Desktop storage is unavailable');
      if (Object.hasOwn(entries, key) && entries[key] === value) return;
      const next = Object.assign(Object.create(null), entries, { [key]: value });
      serializeEntries(next);
      entries = next;
      dirty = true; revision += 1;
      scheduleFlush();
    },
    removeItem(key) {
      assertAllowedKey(key);
      if (!writable) throw new Error('Desktop storage is unavailable');
      if (!Object.hasOwn(entries, key)) return;
      const next = Object.assign(Object.create(null), entries);
      delete next[key];
      entries = next;
      dirty = true; revision += 1;
      scheduleFlush();
    },
    flushSync,
    flush: flushAsync,
  };
}

module.exports = { createDesktopStateStore };
