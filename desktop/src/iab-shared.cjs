'use strict';
const http = require('node:http');
const { lstatSync } = require('node:fs');
const { basename } = require('node:path');

const IAB_PARTITION = 'persist:xueness-iab';
const MAX_TABS_DEFAULT = 8;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_CONSOLE = 100;
const MAX_ERRORS = 50;
const MAX_NETWORK = 100;
const MAX_PENDING_NETWORK = 500;
const MAX_DOWNLOADS = 20;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_RECENTLY_OPENED = 16;
const MAX_URL_LENGTH = 4096;
const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
const MAX_TYPE_DURATION_MS = 6000;
const DNS_CACHE_TTL_MS = 2000;
const DNS_CACHE_MAX_ENTRIES = 256;
const POLICY_STAT_TTL_MS = 750;
const TAB_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const CDP_METHOD_RE = /^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;
const BLOCKED_CDP_METHODS = new Set(['Browser.close', 'Browser.crash', 'Browser.crashGpuProcess']);
const ALLOWED_BRIDGE_CDP_METHODS = new Set([
  'Page.handleJavaScriptDialog',
  'DOM.setFileInputFiles',
  'Runtime.evaluate',
]);
const NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const SAFE_DATA_SUBRESOURCE_TYPES = new Set(['image', 'font', 'media', 'stylesheet']);
const SAFE_BLOB_SUBRESOURCE_TYPES = new Set(['image', 'font', 'media', 'stylesheet', 'xhr', 'other', 'script']);
const DEVTOOLS_MODES = new Set(['right', 'bottom', 'undocked', 'detach']);

const IPC_CHANNELS = Object.freeze({
  listTabs: 'xueness:iab:list-tabs',
  createTab: 'xueness:iab:create-tab',
  activateTab: 'xueness:iab:activate-tab',
  closeTab: 'xueness:iab:close-tab',
  navigate: 'xueness:iab:navigate',
  goBack: 'xueness:iab:go-back',
  goForward: 'xueness:iab:go-forward',
  reload: 'xueness:iab:reload',
  setBounds: 'xueness:iab:set-bounds',
  setVisible: 'xueness:iab:set-visible',
  openDevTools: 'xueness:iab:open-devtools',
  closeDevTools: 'xueness:iab:close-devtools',
  state: 'xueness:iab:state',
});

const SPECIAL_KEYS = Object.freeze({
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Insert: { key: 'Insert', code: 'Insert', vk: 45 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
});

const MODIFIER_BITS = Object.freeze({ Alt: 1, Control: 2, Meta: 4, Shift: 8 });

class IabError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function clip(value, max = 300) {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

function pushRing(list, item, cap) {
  list.push(item);
  if (list.length > cap) return list.splice(0, list.length - cap);
  return [];
}

function safeFilename(name) {
  const base = basename(String(name || 'download')).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return base && base !== '.' && base !== '..' ? base : 'download.bin';
}

function clampInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function isLink(filePath) {
  try { return lstatSync(filePath).isSymbolicLink(); }
  catch { return false; }
}

/** The conversation or sub-agent that works in a tab. */
const ownerOf = value => (typeof value === 'string' && /^[\w.:-]{1,160}$/u.test(value) ? value : null);

module.exports = { ownerOf, IAB_PARTITION, MAX_TABS_DEFAULT, MAX_BODY_BYTES, MAX_CONSOLE, MAX_ERRORS, MAX_NETWORK, MAX_PENDING_NETWORK, MAX_DOWNLOADS, MAX_DOWNLOAD_BYTES, MAX_RECENTLY_OPENED, MAX_URL_LENGTH, MAX_SCREENSHOT_BYTES, MAX_TYPE_DURATION_MS, DNS_CACHE_TTL_MS, DNS_CACHE_MAX_ENTRIES, POLICY_STAT_TTL_MS, TAB_ID_RE, CDP_METHOD_RE, BLOCKED_CDP_METHODS, ALLOWED_BRIDGE_CDP_METHODS, NETWORK_PROTOCOLS, SAFE_DATA_SUBRESOURCE_TYPES, SAFE_BLOB_SUBRESOURCE_TYPES, DEVTOOLS_MODES, IPC_CHANNELS, SPECIAL_KEYS, MODIFIER_BITS, IabError, clip, pushRing, safeFilename, clampInt, isLink };
