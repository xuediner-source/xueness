'use strict';
/**
 * Electron In-App Browser controller (Codex Desktop route).
 *
 * Manages native Electron 44 `WebContentsView` tabs inside an isolated
 * persistent session (`persist:xueness-iab`), synchronizes native bounds and
 * visibility with the workbench renderer over a narrow validated IPC bridge,
 * and exposes an authenticated loopback-only HTTP/CDP 1.3 control bridge so
 * the TypeScript `browser` plugin drives the exact same live tabs.
 *
 * All Electron constructors (`WebContentsView`, `session`, `ipcMain`) are
 * injected so tests can verify protocol, security, and lifecycle without a GUI.
 */
const http = require('node:http');
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { lstatSync, readFileSync, realpathSync, statSync, watch } = require('node:fs');
const fsp = require('node:fs/promises');
const { isIP } = require('node:net');
const { basename, isAbsolute, join, relative, resolve } = require('node:path');
const { URL } = require('node:url');
const { isOwnedUrl } = require('./security.cjs');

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

function readIabPolicy(dataDir) {
  const defaults = {
    allowLocalhost: false,
    allowProxyFakeIp: false,
    allowEvaluate: false,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
  if (typeof dataDir !== 'string' || !dataDir) return defaults;
  try {
    if (isLink(dataDir)) return defaults;
    let base;
    try { base = realpathSync(dataDir); } catch { base = resolve(dataDir); }
    const file = join(base, 'browser-settings.json');
    if (isLink(file)) return defaults;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
    return {
      allowLocalhost: raw.allowLocalhost === true,
      allowProxyFakeIp: raw.allowProxyFakeIp === true,
      allowEvaluate: raw.allowEvaluate === true,
      viewportWidth: clampInt(raw.viewportWidth, 1280, 320, 3840),
      viewportHeight: clampInt(raw.viewportHeight, 800, 320, 2160),
    };
  } catch {
    return defaults;
  }
}

function stripZone(address) {
  let v = String(address || '').trim().toLowerCase();
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1);
  const pct = v.indexOf('%');
  if (pct !== -1) v = v.slice(0, pct);
  return v;
}

function normalizeHost(host) {
  return stripZone(host).replace(/\.+$/, '');
}

function ipv4ToUint32(address) {
  const parts = String(address || '').split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value * 256 + n) >>> 0;
  }
  return value;
}

function uint32ToIpv4(num) {
  return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
}

function parseIPv6(address) {
  const raw = stripZone(address);
  if (!raw || !raw.includes(':')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const parseSide = (part, allowV4Tail) => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowV4Tail || i !== tokens.length - 1) return null;
        const v4 = ipv4ToUint32(tok);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };
  const left = parseSide(halves[0], halves.length === 1);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1], true);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function inCidr4(address, prefix) {
  const value = ipv4ToUint32(address);
  const base = ipv4ToUint32(prefix[0]);
  if (value === null || base === null) return true;
  const mask = prefix[1] === 0 ? 0 : (0xffffffff << (32 - prefix[1])) >>> 0;
  return (value & mask) === (base & mask);
}

function isFakeIpAddress(address) {
  const clean = stripZone(address);
  if (isIP(clean) === 4) return inCidr4(clean, ['198.18.0.0', 15]);
  const g = parseIPv6(clean);
  if (g && g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return inCidr4(uint32ToIpv4(((g[6] << 16) | g[7]) >>> 0), ['198.18.0.0', 15]);
  }
  return false;
}

function isLoopbackAddress(address) {
  const clean = stripZone(address);
  if (isIP(clean) === 4) return inCidr4(clean, ['127.0.0.0', 8]);
  const g = parseIPv6(clean);
  if (!g) return false;
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) {
    return true;
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return inCidr4(uint32ToIpv4(((g[6] << 16) | g[7]) >>> 0), ['127.0.0.0', 8]);
  }
  return false;
}

function isLoopbackHost(host) {
  const clean = normalizeHost(host);
  if (!clean) return false;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean === '127.0.0.1' || clean === '::1') return true;
  return isIP(clean) !== 0 && isLoopbackAddress(clean);
}

function privateAddress(address) {
  const clean = stripZone(address);
  if (isIP(clean) === 4) {
    return [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
      ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    ].some(prefix => inCidr4(clean, prefix));
  }
  const g = parseIPv6(clean);
  if (!g) return true;
  // ::/96 (unspecified ::, loopback ::1, deprecated IPv4-compatible ::127.0.0.1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return privateAddress(uint32ToIpv4(((g[6] << 16) | g[7]) >>> 0));
  }
  // ::ffff:0:0:0/96 (IPv4-translated RFC 2765)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true;
  // NAT64: 64:ff9b::/96 and 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 0x0001)) {
    return true;
  }
  // 100::/64 (discard-only)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // 2001::/32 (Teredo), 2001:2::/48 (benchmarking), 2001:db8::/32 (documentation)
  if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8 || (g[1] === 0x0002 && g[2] === 0x0000))) {
    return true;
  }
  // 2002::/16 (6to4)
  if (g[0] === 0x2002) return true;
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00) {
    return true;
  }
  return false;
}

function effectivePort(url) {
  if (url.port) return url.port;
  if (url.protocol === 'https:' || url.protocol === 'wss:') return '443';
  if (url.protocol === 'http:' || url.protocol === 'ws:') return '80';
  return '';
}

function internalLoopbackPorts(backendOrigin, bridgeOrigin) {
  const ports = new Set();
  for (const origin of [backendOrigin, bridgeOrigin]) {
    if (typeof origin !== 'string' || !origin) continue;
    try {
      const parsed = new URL(origin);
      if (isLoopbackHost(parsed.hostname)) {
        const port = effectivePort(parsed);
        if (port) ports.add(port);
      }
    } catch { /* ignore invalid origin */ }
  }
  return ports;
}

function isInternalTarget(parsedUrl, backendOrigin, bridgeOrigin) {
  if ((backendOrigin && parsedUrl.origin === backendOrigin) || (bridgeOrigin && parsedUrl.origin === bridgeOrigin)) {
    return true;
  }
  if (!isLoopbackHost(parsedUrl.hostname)) return false;
  const ports = internalLoopbackPorts(backendOrigin, bridgeOrigin);
  return ports.has(effectivePort(parsedUrl));
}

function checkQuickIabUrl(urlValue, { policy = {}, backendOrigin, bridgeOrigin } = {}) {
  if (typeof urlValue !== 'string' || !urlValue || urlValue.length > MAX_URL_LENGTH || /[\x00-\x1f\x7f]/.test(urlValue)) {
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  if (urlValue === 'about:blank') return { allowed: true, blank: true };
  let parsed;
  try { parsed = new URL(urlValue); }
  catch { return { allowed: false, reason: 'public HTTPS URL required' }; }
  if (parsed.username || parsed.password) return { allowed: false, reason: 'public HTTPS URL required' };
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  if (isInternalTarget(parsed, backendOrigin, bridgeOrigin)) {
    return { allowed: false, reason: 'internal origin blocked' };
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) return { allowed: false, reason: 'public HTTPS URL required' };
  if (isLoopbackHost(host)) {
    if (!policy.allowLocalhost) return { allowed: false, reason: 'public HTTPS URL required' };
    return { allowed: true, parsed, host, loopback: true };
  }
  if (parsed.protocol !== 'https:' && !(policy.allowProxyFakeIp && parsed.protocol === 'http:')) {
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  if (parsed.port && ((parsed.protocol === 'https:' && parsed.port !== '443') || (parsed.protocol === 'http:' && parsed.port !== '80'))) {
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  if (isIP(host) !== 0) {
    if (isFakeIpAddress(host)) {
      return policy.allowProxyFakeIp
        ? { allowed: true, parsed, host, ipLiteral: true }
        : { allowed: false, reason: 'fakeip DNS answer blocked' };
    }
    if (privateAddress(host)) return { allowed: false, reason: 'public HTTPS URL required' };
    return { allowed: true, parsed, host, ipLiteral: true };
  }
  return { allowed: true, parsed, host, needsDns: true };
}

async function isAllowedIabUrl(urlValue, { policy = {}, backendOrigin, bridgeOrigin, lookupImpl = lookup } = {}) {
  const quick = checkQuickIabUrl(urlValue, { policy, backendOrigin, bridgeOrigin });
  if (!quick.allowed) return quick;
  if (quick.blank || quick.ipLiteral) return { allowed: true };
  if (quick.loopback) {
    if (isIP(quick.host) !== 0) return { allowed: true };
    const addrs = await lookupImpl(quick.host, { all: true }).catch(() => []);
    if (Array.isArray(addrs) && addrs.length > 0 && addrs.every(({ address }) => isLoopbackAddress(address))) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  let addresses;
  try { addresses = await lookupImpl(quick.host, { all: true }); }
  catch { return { allowed: false, reason: 'public HTTPS URL required' }; }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { allowed: false, reason: 'public HTTPS URL required' };
  }
  const allFakeIp = addresses.every(({ address }) => isFakeIpAddress(address));
  if (allFakeIp) {
    return policy.allowProxyFakeIp
      ? { allowed: true }
      : { allowed: false, reason: 'fakeip DNS answer blocked' };
  }
  const allSafe = addresses.every(({ address }) => {
    if (policy.allowProxyFakeIp && isFakeIpAddress(address)) return true;
    return !privateAddress(address);
  });
  return allSafe ? { allowed: true } : { allowed: false, reason: 'public HTTPS URL required' };
}

async function isAllowedSubresourceUrl(urlValue, { policy = {}, backendOrigin, bridgeOrigin, lookupImpl = lookup, resourceType = 'other' } = {}) {
  if (typeof urlValue !== 'string' || !urlValue || urlValue.length > MAX_URL_LENGTH || /[\x00-\x1f\x7f]/.test(urlValue)) {
    return { allowed: false, reason: 'invalid subresource url' };
  }
  let parsed;
  try { parsed = new URL(urlValue); }
  catch { return { allowed: false, reason: 'invalid subresource url' }; }
  if (parsed.protocol === 'data:') {
    return SAFE_DATA_SUBRESOURCE_TYPES.has(resourceType)
      ? { allowed: true }
      : { allowed: false, reason: 'data subresource blocked' };
  }
  if (parsed.protocol === 'blob:') {
    return SAFE_BLOB_SUBRESOURCE_TYPES.has(resourceType)
      ? { allowed: true }
      : { allowed: false, reason: 'blob subresource blocked' };
  }
  if (!NETWORK_PROTOCOLS.has(parsed.protocol)) {
    return { allowed: false, reason: 'protocol not allowed' };
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: 'credentials in url blocked' };
  }
  if (isInternalTarget(parsed, backendOrigin, bridgeOrigin)) {
    return { allowed: false, reason: 'internal origin blocked' };
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) return { allowed: false, reason: 'invalid subresource host' };
  if (isLoopbackHost(host)) {
    if (!policy.allowLocalhost) return { allowed: false, reason: 'loopback blocked' };
    if (isIP(host) !== 0) return { allowed: true };
    const addrs = await lookupImpl(host, { all: true }).catch(() => []);
    if (Array.isArray(addrs) && addrs.length > 0 && addrs.every(({ address }) => isLoopbackAddress(address))) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'loopback dns check failed' };
  }
  if (isIP(host) !== 0) {
    if (isFakeIpAddress(host)) {
      return policy.allowProxyFakeIp ? { allowed: true } : { allowed: false, reason: 'fakeip DNS answer blocked' };
    }
    return privateAddress(host)
      ? { allowed: false, reason: 'private ip blocked' }
      : { allowed: true };
  }
  let addresses;
  try { addresses = await lookupImpl(host, { all: true }); }
  catch { return { allowed: false, reason: 'dns lookup failed' }; }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { allowed: false, reason: 'dns lookup failed' };
  }
  const allFakeIp = addresses.every(({ address }) => isFakeIpAddress(address));
  if (allFakeIp) {
    return policy.allowProxyFakeIp ? { allowed: true } : { allowed: false, reason: 'fakeip DNS answer blocked' };
  }
  const allSafe = addresses.every(({ address }) => {
    if (policy.allowProxyFakeIp && isFakeIpAddress(address)) return true;
    return !privateAddress(address);
  });
  return allSafe ? { allowed: true } : { allowed: false, reason: 'private ip blocked' };
}

function normalizeBounds(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const x = Number(input.x);
  const y = Number(input.y);
  const width = Number(input.width);
  const height = Number(input.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.max(0, Math.min(7680, Math.round(width))),
    height: Math.max(0, Math.min(4320, Math.round(height))),
  };
}

function clampBoundsToWindow(bounds, win) {
  if (!bounds) return { x: 0, y: 0, width: 0, height: 0 };
  let maxW = 7680;
  let maxH = 4320;
  try {
    const content = win?.getContentBounds?.();
    if (content && Number.isFinite(content.width) && Number.isFinite(content.height) && content.width > 0 && content.height > 0) {
      maxW = Math.round(content.width);
      maxH = Math.round(content.height);
    }
  } catch { /* fallback to uncapped bounds */ }
  const x = Math.max(0, Math.min(bounds.x, maxW));
  const y = Math.max(0, Math.min(bounds.y, maxH));
  const width = Math.max(0, Math.min(bounds.width, maxW - x));
  const height = Math.max(0, Math.min(bounds.height, maxH - y));
  return { x, y, width, height };
}

function parseModifiers(list) {
  if (!Array.isArray(list)) return 0;
  let mask = 0;
  for (const mod of list) {
    if (typeof mod === 'string' && MODIFIER_BITS[mod]) mask |= MODIFIER_BITS[mod];
  }
  return mask;
}

function parseKeyChord(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 48) throw new IabError('invalid key', 400);
  const parts = raw.split('+');
  const main = parts.pop();
  if (!main) throw new IabError('invalid key', 400);
  let modifiers = 0;
  for (const mod of parts) {
    if (!MODIFIER_BITS[mod]) throw new IabError('invalid key', 400);
    modifiers |= MODIFIER_BITS[mod];
  }
  const hasCommandMod = Boolean(modifiers & (MODIFIER_BITS.Control | MODIFIER_BITS.Alt | MODIFIER_BITS.Meta));
  if (Object.hasOwn(SPECIAL_KEYS, main)) {
    const spec = SPECIAL_KEYS[main];
    return {
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      modifiers,
      text: !hasCommandMod && spec.text ? spec.text : undefined,
    };
  }
  const fnMatch = /^F([1-9]|1[0-2])$/.exec(main);
  if (fnMatch) {
    const num = Number(fnMatch[1]);
    return { key: main, code: main, windowsVirtualKeyCode: 111 + num, modifiers };
  }
  if (/^[A-Za-z]$/.test(main)) {
    const upper = main.toUpperCase();
    const isUpper = main === upper || Boolean(modifiers & MODIFIER_BITS.Shift);
    return {
      key: isUpper ? upper : main.toLowerCase(),
      code: `Key${upper}`,
      windowsVirtualKeyCode: upper.charCodeAt(0),
      modifiers,
      text: !hasCommandMod ? (isUpper ? upper : main.toLowerCase()) : undefined,
    };
  }
  if (/^[0-9]$/.test(main)) {
    return {
      key: main,
      code: `Digit${main}`,
      windowsVirtualKeyCode: main.charCodeAt(0),
      modifiers,
      text: !hasCommandMod ? main : undefined,
    };
  }
  throw new IabError('invalid key', 400);
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    };
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new IabError('request too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', err => fail(err));
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (total === 0) { resolveBody({}); return; }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          rejectBody(new IabError('invalid json object', 400));
          return;
        }
        resolveBody(parsed);
      } catch {
        rejectBody(new IabError('invalid json', 400));
      }
    });
  });
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

function navCanGoBack(wc) {
  try {
    if (typeof wc?.navigationHistory?.canGoBack === 'function') return Boolean(wc.navigationHistory.canGoBack());
    if (typeof wc?.canGoBack === 'function') return Boolean(wc.canGoBack());
  } catch { /* destroyed */ }
  return false;
}

function navCanGoForward(wc) {
  try {
    if (typeof wc?.navigationHistory?.canGoForward === 'function') return Boolean(wc.navigationHistory.canGoForward());
    if (typeof wc?.canGoForward === 'function') return Boolean(wc.canGoForward());
  } catch { /* destroyed */ }
  return false;
}

function navGoBack(wc) {
  if (typeof wc?.navigationHistory?.goBack === 'function') { wc.navigationHistory.goBack(); return; }
  if (typeof wc?.goBack === 'function') wc.goBack();
}

function navGoForward(wc) {
  if (typeof wc?.navigationHistory?.goForward === 'function') { wc.navigationHistory.goForward(); return; }
  if (typeof wc?.goForward === 'function') wc.goForward();
}

function formatCdpArgs(args) {
  if (!Array.isArray(args)) return '';
  return clip(args.map(arg => {
    if (!arg || typeof arg !== 'object') return String(arg ?? '');
    if (arg.value !== undefined) return typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value);
    if (typeof arg.description === 'string') return arg.description;
    if (typeof arg.unserializableValue === 'string') return arg.unserializableValue;
    return String(arg.type ?? '');
  }).join(' '), 500);
}

function consoleLevelFromNumber(level) {
  if (typeof level === 'string') return level;
  if (level >= 3) return 'error';
  if (level === 2) return 'warning';
  if (level === 1) return 'info';
  return 'debug';
}

function withTimeout(promise, ms, message = 'operation timed out') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new IabError(message, 504)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new IabError('input aborted', 499));
  return new Promise((resolveSleep, rejectSleep) => {
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      rejectSleep(new IabError('input aborted', 499));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolveSleep();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function isStaleContextError(err) {
  const msg = String(err?.message || err || '');
  return /cannot find context|execution context|context.*not found|invalid context/i.test(msg);
}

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

function createInAppBrowser({
  ipcMain = null,
  WebContentsView,
  session = null,
  getWindow = () => null,
  getOrigin = () => undefined,
  dataDir = '',
  maxTabs = MAX_TABS_DEFAULT,
  partition = IAB_PARTITION,
  lookupImpl = lookup,
  defaultViewport = { width: 1280, height: 800 },
} = {}) {
  const token = randomBytes(32).toString('hex');
  const tabs = new Map();
  const wcToTabId = new WeakMap();
  const trackedWindows = new WeakSet();
  const policyCache = createPolicyCache(dataDir);
  const dnsCache = createDnsLookupCache(lookupImpl);
  const cachedLookup = dnsCache.lookup;
  const downloadDir = dataDir ? join(dataDir, 'browser-profile', 'downloads') : '';
  const trackedDownloadFiles = new Set();
  const activeDownloads = new Set();
  let downloadDirReady = false;
  let downloadDirPromise = null;
  let activeTabId = null;
  let visible = false;
  let hiddenByWindow = false;
  let bounds = null;
  let attachedWindow = null;
  let attachedView = null;
  let pendingCreates = 0;
  let seq = 1;
  let recentlyOpened = [];
  let server = null;
  let bridgeUrl = null;
  let bridgeHost = null;
  let sessionConfigured = false;
  let iabSession = null;
  let downloadListener = null;
  let disposed = false;
  let disposePromise = null;

  const currentPolicy = opts => policyCache.get(opts);

  function isInsideDownloadDir(filePath) {
    if (!downloadDir || typeof filePath !== 'string' || !filePath) return false;
    const base = resolve(downloadDir);
    const target = resolve(filePath);
    const rel = relative(base, target);
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
  }

  function ensureDownloadDir() {
    if (!downloadDir) return Promise.reject(new Error('download dir unavailable'));
    if (downloadDirReady) return Promise.resolve(downloadDir);
    if (!downloadDirPromise) {
      downloadDirPromise = fsp.mkdir(downloadDir, { recursive: true, mode: 0o700 })
        .then(() => { downloadDirReady = true; return downloadDir; })
        .finally(() => { if (!downloadDirReady) downloadDirPromise = null; });
    }
    return downloadDirPromise;
  }

  async function unlinkDownloadFile(filePath) {
    if (!isInsideDownloadDir(filePath)) return;
    trackedDownloadFiles.delete(filePath);
    const delays = [0, 50, 150, 400];
    for (let i = 0; i < delays.length; i += 1) {
      if (delays[i] > 0) await new Promise(r => setTimeout(r, delays[i]));
      try {
        await fsp.rm(filePath, { force: true });
        return;
      } catch (err) {
        const code = err?.code;
        if (code === 'ENOENT') return;
        if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && i < delays.length - 1) {
          continue;
        }
        return;
      }
    }
  }

  function serializeTab(tab) {
    const wc = tab.webContents;
    let url = tab.url || '';
    let title = tab.title || '';
    let isLoading = Boolean(tab.isLoading);
    let devToolsOpen = Boolean(tab.devToolsOpen);
    if (wc && !wc.isDestroyed?.()) {
      try { url = clip(wc.getURL?.() ?? url, MAX_URL_LENGTH); } catch { /* keep cached */ }
      try { title = clip(wc.getTitle?.() ?? title, 300); } catch { /* keep cached */ }
      try { if (typeof wc.isLoading === 'function') isLoading = Boolean(wc.isLoading()); } catch { /* keep cached */ }
      try { if (typeof wc.isDevToolsOpened === 'function') devToolsOpen = Boolean(wc.isDevToolsOpened()); } catch { /* keep cached */ }
    }
    tab.url = url;
    tab.title = title;
    tab.isLoading = isLoading;
    tab.devToolsOpen = devToolsOpen;
    return {
      tabId: tab.tabId,
      url,
      title,
      active: tab.tabId === activeTabId,
      source: tab.source,
      canGoBack: navCanGoBack(wc),
      canGoForward: navCanGoForward(wc),
      isLoading,
      controlMode: tab.controlMode,
      ...(tab.openerTabId ? { openerTabId: tab.openerTabId } : {}),
      devToolsOpen,
    };
  }

  function listSerializedTabs() {
    const out = [];
    for (const tab of tabs.values()) {
      if (tab.webContents?.isDestroyed?.()) continue;
      out.push(serializeTab(tab));
    }
    return out;
  }

  function emitState(type, changedTab = null) {
    if (disposed) return;
    const win = getWindow?.();
    if (!win || win.isDestroyed?.()) return;
    const wc = win.webContents;
    if (!wc || wc.isDestroyed?.()) return;
    const origin = getOrigin?.();
    if (origin && !isOwnedUrl(wc.mainFrame?.url, origin)) return;
    const payload = {
      type,
      activeTabId,
      visible,
      bounds: bounds ? { ...bounds } : null,
      tabs: listSerializedTabs(),
      ...(changedTab ? { tab: serializeTab(changedTab) } : {}),
    };
    try { wc.send(IPC_CHANNELS.state, payload); } catch { /* renderer navigated or closed */ }
  }

  function detachCurrentView() {
    if (!attachedView) return;
    try { attachedView.setVisible?.(false); } catch { /* destroyed */ }
    if (attachedWindow && !attachedWindow.isDestroyed?.()) {
      try { attachedWindow.contentView?.removeChildView?.(attachedView); } catch { /* already removed */ }
    }
    attachedView = null;
  }

  function syncNativePresentation() {
    if (disposed) return;
    const win = getWindow?.();
    if (attachedWindow && (attachedWindow !== win || attachedWindow.isDestroyed?.())) {
      if (attachedView && !attachedWindow.isDestroyed?.()) {
        try { attachedView.setVisible?.(false); } catch { /* ignore */ }
        try { attachedWindow.contentView?.removeChildView?.(attachedView); } catch { /* ignore */ }
      }
      attachedWindow = null;
      attachedView = null;
    }
    const activeTab = activeTabId ? tabs.get(activeTabId) : null;
    const canShow = Boolean(
      visible
      && !hiddenByWindow
      && win && !win.isDestroyed?.()
      && activeTab && activeTab.view && !activeTab.webContents?.isDestroyed?.()
      && bounds && bounds.width > 0 && bounds.height > 0
    );
    if (!canShow) {
      detachCurrentView();
      return;
    }
    const clamped = clampBoundsToWindow(bounds, win);
    if (clamped.width <= 0 || clamped.height <= 0) {
      detachCurrentView();
      return;
    }
    if (attachedView && attachedView !== activeTab.view) {
      detachCurrentView();
    }
    if (attachedView !== activeTab.view) {
      win.contentView?.addChildView?.(activeTab.view);
      attachedWindow = win;
      attachedView = activeTab.view;
    }
    activeTab.view.setBounds?.(clamped);
    activeTab.view.setVisible?.(true);
    activeTab.lastBounds = clamped;
  }

  function attachWindow(win) {
    if (!win || win.isDestroyed?.() || trackedWindows.has(win)) return;
    trackedWindows.add(win);
    const onHide = () => {
      if (attachedWindow === win || win === getWindow?.()) {
        hiddenByWindow = true;
        detachCurrentView();
      }
    };
    const onShow = () => {
      if (disposed || win.isDestroyed?.()) return;
      if (hiddenByWindow) {
        hiddenByWindow = false;
        syncNativePresentation();
      }
    };
    const onClosed = () => {
      win.removeListener?.('close', onHide);
      win.removeListener?.('hide', onHide);
      win.removeListener?.('show', onShow);
      win.removeListener?.('restore', onShow);
      hiddenByWindow = false;
      if (attachedWindow === win || win === getWindow?.()) {
        const wasVisible = visible;
        visible = false;
        detachCurrentView();
        if (attachedWindow === win) attachedWindow = null;
        if (wasVisible) emitState('visibility-changed');
      }
    };
    win.on?.('close', onHide);
    win.on?.('hide', onHide);
    win.on?.('show', onShow);
    win.on?.('restore', onShow);
    win.once?.('closed', onClosed);
  }

  function configureSession() {
    if (sessionConfigured || !session || typeof session.fromPartition !== 'function') return;
    sessionConfigured = true;
    iabSession = session.fromPartition(partition);
    if (!iabSession) return;
    if (downloadDir) void ensureDownloadDir().catch(() => {});
    if (typeof iabSession.setPermissionRequestHandler === 'function') {
      iabSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    }
    if (typeof iabSession.setPermissionCheckHandler === 'function') {
      iabSession.setPermissionCheckHandler(() => false);
    }
    if (iabSession.webRequest && typeof iabSession.webRequest.onBeforeRequest === 'function') {
      iabSession.webRequest.onBeforeRequest((details, callback) => {
        const reqUrl = details?.url || '';
        const resourceType = details?.resourceType || 'other';
        const backendOrigin = getOrigin?.();
        const policy = currentPolicy();
        if (resourceType === 'mainFrame') {
          void isAllowedIabUrl(reqUrl, { policy, backendOrigin, bridgeOrigin: bridgeUrl, lookupImpl: cachedLookup })
            .then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
          return;
        }
        if (resourceType === 'subFrame') {
          if (reqUrl === 'about:blank' || reqUrl === 'about:srcdoc') {
            callback({});
            return;
          }
          void isAllowedIabUrl(reqUrl, { policy, backendOrigin, bridgeOrigin: bridgeUrl, lookupImpl: cachedLookup })
            .then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
          return;
        }
        void isAllowedSubresourceUrl(reqUrl, {
          policy,
          backendOrigin,
          bridgeOrigin: bridgeUrl,
          lookupImpl: cachedLookup,
          resourceType,
        }).then(check => callback({ cancel: !check.allowed }), () => callback({ cancel: true }));
      });
    }
    if (typeof iabSession.on === 'function') {
      downloadListener = (_event, item, wc) => {
        if (disposed || !downloadDir) { try { item?.cancel?.(); } catch {} return; }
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
          if (!downloadDirReady) {
            try { item.pause?.(); } catch {}
            void ensureDownloadDir().then(
              () => {
                if (!cancelled && !disposed) {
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
              void unlinkDownloadFile(target);
            }
          });
          item.once?.('done', (_e, state) => {
            activeDownloads.delete(activeEntry);
            void (async () => {
              if (disposed || cancelled || state !== 'completed') {
                await unlinkDownloadFile(target);
                return;
              }
              try {
                const info = await fsp.stat(target);
                if (disposed || info.size > MAX_DOWNLOAD_BYTES) {
                  await unlinkDownloadFile(target);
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
                    if (old?.path) void unlinkDownloadFile(old.path);
                  }
                }
              } catch {
                await unlinkDownloadFile(target);
              }
            })();
          });
        } catch {
          try { item?.cancel?.(); } catch {}
        }
      };
      iabSession.on('will-download', downloadListener);
    }
  }

  function handleCdpEvent(tab, method, params) {
    if (!params || typeof params !== 'object') return;
    if (method === 'Runtime.consoleAPICalled') {
      const level = typeof params.type === 'string' ? params.type : 'log';
      pushRing(tab.consoleLogs, { level, text: formatCdpArgs(params.args), at: Date.now() }, MAX_CONSOLE);
    } else if (method === 'Runtime.exceptionThrown') {
      const detail = params.exceptionDetails || {};
      const message = clip(detail.exception?.description || detail.text || 'Uncaught exception', 500);
      pushRing(tab.pageErrors, { message, at: Date.now() }, MAX_ERRORS);
    } else if (method === 'Log.entryAdded' && params.entry) {
      const entry = params.entry;
      const level = typeof entry.level === 'string' ? entry.level : 'info';
      const prefix = entry.source ? `[${entry.source}] ` : '';
      pushRing(tab.consoleLogs, { level, text: clip(`${prefix}${entry.text || ''}`, 500), at: Date.now() }, MAX_CONSOLE);
    } else if (method === 'Network.requestWillBeSent' && typeof params.requestId === 'string') {
      if (tab.pendingRequests.size >= MAX_PENDING_NETWORK) {
        const oldestKey = tab.pendingRequests.keys().next().value;
        if (oldestKey !== undefined) tab.pendingRequests.delete(oldestKey);
      }
      tab.pendingRequests.set(params.requestId, {
        method: String(params.request?.method || 'GET'),
        url: clip(String(params.request?.url || ''), 300),
        resourceType: String(params.type || 'Other'),
        startedAt: Date.now(),
        status: 0,
        statusText: '',
      });
    } else if (method === 'Network.responseReceived' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      if (rec) {
        rec.status = Number(params.response?.status) || 0;
        rec.statusText = String(params.response?.statusText || '');
        if (params.type) rec.resourceType = String(params.type);
      }
    } else if (method === 'Network.loadingFinished' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      tab.pendingRequests.delete(params.requestId);
      if (rec) {
        const status = rec.status || 200;
        pushRing(tab.network, {
          method: rec.method,
          url: rec.url,
          resourceType: rec.resourceType,
          status,
          ok: status > 0 && status < 400,
          failed: status >= 400,
          ...(status >= 400 && rec.statusText ? { errorText: clip(rec.statusText, 120) } : {}),
          durationMs: Math.max(0, Date.now() - rec.startedAt),
        }, MAX_NETWORK);
      }
    } else if (method === 'Network.loadingFailed' && typeof params.requestId === 'string') {
      const rec = tab.pendingRequests.get(params.requestId);
      tab.pendingRequests.delete(params.requestId);
      if (rec) {
        pushRing(tab.network, {
          method: rec.method,
          url: rec.url,
          resourceType: rec.resourceType,
          status: rec.status || 0,
          ok: false,
          failed: true,
          errorText: clip(params.errorText || (params.canceled ? 'canceled' : 'failed'), 120),
          durationMs: Math.max(0, Date.now() - rec.startedAt),
        }, MAX_NETWORK);
      }
    } else if (method === 'Page.javascriptDialogOpening') {
      tab.pendingDialog = {
        type: String(params.type || 'alert'),
        message: clip(String(params.message || ''), 500),
        defaultValue: clip(String(params.defaultPrompt || ''), 300),
      };
      emitState('tab-updated', tab);
    } else if (method === 'Page.javascriptDialogClosed') {
      tab.pendingDialog = null;
      emitState('tab-updated', tab);
    } else if (method === 'Runtime.executionContextDestroyed') {
      if (tab.isolatedContextId !== null && params.executionContextId === tab.isolatedContextId) {
        tab.isolatedContextId = null;
        tab.isolatedWorldPromise = null;
      }
    } else if (method === 'Runtime.executionContextsCleared') {
      tab.isolatedContextId = null;
      tab.isolatedWorldPromise = null;
    }
  }

  function clearIsolatedWorld(tab) {
    if (!tab) return;
    tab.isolatedWorldGen = (tab.isolatedWorldGen || 0) + 1;
    tab.isolatedContextId = null;
    tab.isolatedWorldPromise = null;
  }

  async function ensureDebugger(tab) {
    const wc = tab?.webContents;
    if (!wc || wc.isDestroyed?.()) throw new IabError('page unavailable', 404);
    const dbg = wc.debugger;
    if (!dbg) throw new IabError('debugger unavailable', 500);
    if (!tab.debuggerAttached) {
      try {
        if (!dbg.isAttached?.()) dbg.attach('1.3');
        tab.debuggerAttached = true;
      } catch (err) {
        if (dbg.isAttached?.()) tab.debuggerAttached = true;
        else throw new IabError(`debugger attach failed: ${err?.message || err}`, 500);
      }
      if (!tab.debuggerListenersInstalled) {
        tab.debuggerListenersInstalled = true;
        dbg.on?.('detach', () => {
          tab.debuggerAttached = false;
          tab.cdpDomainsEnabled = false;
          clearIsolatedWorld(tab);
        });
        dbg.on?.('message', (_event, method, params) => {
          handleCdpEvent(tab, method, params);
        });
      }
    }
    if (!tab.cdpDomainsEnabled) {
      tab.cdpDomainsEnabled = true;
      await Promise.allSettled([
        dbg.sendCommand('Page.enable'),
        dbg.sendCommand('Runtime.enable'),
        dbg.sendCommand('Log.enable'),
        dbg.sendCommand('Network.enable', { maxPostDataSize: 0 }),
      ]);
    }
    return dbg;
  }

  async function sendCdp(tab, method, params = {}, timeoutMs = 15000) {
    if (typeof method !== 'string' || !CDP_METHOD_RE.test(method)) {
      throw new IabError('invalid cdp method', 400);
    }
    if (BLOCKED_CDP_METHODS.has(method)) {
      throw new IabError('cdp method blocked', 403);
    }
    if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
      throw new IabError('invalid cdp params', 400);
    }
    const dbg = await ensureDebugger(tab);
    const boundedMs = clampInt(timeoutMs, 15000, 500, 30000);
    return withTimeout(dbg.sendCommand(method, params || {}), boundedMs, 'cdp command timed out');
  }

  async function sendBridgeCdp(tabId, method, params = {}, timeoutMs) {
    if (typeof method !== 'string' || !ALLOWED_BRIDGE_CDP_METHODS.has(method)) {
      throw new IabError('cdp method not allowed', 403);
    }
    if (method === 'Runtime.evaluate' && !currentPolicy({ fresh: true }).allowEvaluate) {
      throw new IabError('evaluate disabled by browser settings', 403);
    }
    const tab = requireTab(tabId);
    return sendCdp(tab, method, params, timeoutMs);
  }

  async function ensureIsolatedWorld(tab) {
    if (Number.isInteger(tab.isolatedContextId)) return tab.isolatedContextId;
    if (tab.isolatedWorldPromise) return tab.isolatedWorldPromise;
    const gen = tab.isolatedWorldGen || 0;
    const pending = (async () => {
      const tree = await sendCdp(tab, 'Page.getFrameTree', {}, 5000);
      const frameId = tree?.frameTree?.frame?.id;
      if (typeof frameId !== 'string' || !frameId) {
        throw new IabError('main frame unavailable', 500);
      }
      const created = await sendCdp(tab, 'Page.createIsolatedWorld', {
        frameId,
        worldName: 'xueness-iab-isolated',
        grantUniveralAccess: false,
      }, 5000);
      const contextId = created?.executionContextId;
      if (!Number.isInteger(contextId)) {
        throw new IabError('isolated world unavailable', 500);
      }
      if ((tab.isolatedWorldGen || 0) === gen) {
        tab.isolatedContextId = contextId;
      }
      return contextId;
    })();
    tab.isolatedWorldPromise = pending;
    try {
      return await pending;
    } finally {
      if (tab.isolatedWorldPromise === pending) tab.isolatedWorldPromise = null;
    }
  }

  function waitForLoadSettle(tab, timeoutMs = 20000, { acceptInPage = false, startGraceMs = 0 } = {}) {
    const wc = tab.webContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.once !== 'function') {
      return { promise: Promise.resolve(), cancel: () => {} };
    }
    const boundedMs = clampInt(timeoutMs, 20000, 500, 45000);
    let settled = false;
    let resolveWait;
    let timer;
    let graceTimer;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      wc.removeListener?.('did-start-loading', onStart);
      wc.removeListener?.('dom-ready', done);
      wc.removeListener?.('did-finish-load', done);
      wc.removeListener?.('did-stop-loading', done);
      if (acceptInPage) wc.removeListener?.('did-navigate-in-page', done);
      wc.removeListener?.('did-fail-load', onFail);
      wc.removeListener?.('destroyed', done);
      resolveWait();
    };
    const onStart = () => { clearTimeout(graceTimer); };
    const onFail = (_e, errorCode) => {
      if (errorCode === -3) return; // Ignore ERR_ABORTED from redirect/SPA replace.
      done();
    };
    const promise = new Promise(r => {
      resolveWait = r;
      timer = setTimeout(done, boundedMs);
      if (startGraceMs > 0) {
        graceTimer = setTimeout(() => {
          if (wc.isLoading?.() !== true) done();
        }, startGraceMs);
      }
      wc.once('did-start-loading', onStart);
      wc.once('dom-ready', done);
      wc.once('did-finish-load', done);
      wc.once('did-stop-loading', done);
      if (acceptInPage) wc.once('did-navigate-in-page', done);
      wc.on?.('did-fail-load', onFail);
      wc.once('destroyed', done);
    });
    return { promise, cancel: done };
  }

  function nextTabId() {
    let candidate = `tab_${seq++}`;
    while (tabs.has(candidate)) candidate = `tab_${seq++}`;
    return candidate;
  }

  function requireTab(tabId) {
    const id = tabId || activeTabId;
    if (!id || typeof id !== 'string' || !TAB_ID_RE.test(id)) throw new IabError('invalid page id', 400);
    const tab = tabs.get(id);
    if (!tab || tab.webContents?.isDestroyed?.()) throw new IabError('page unavailable', 404);
    return tab;
  }

  function pruneRecentlyOpened(tabId) {
    if (!recentlyOpened.length) return;
    recentlyOpened = recentlyOpened.filter(entry => entry.tabId !== tabId);
  }

  function destroyTabInternal(tab) {
    if (!tab) return;
    clearIsolatedWorld(tab);
    tabs.delete(tab.tabId);
    pruneRecentlyOpened(tab.tabId);
    if (attachedView === tab.view) detachCurrentView();
    const wc = tab.webContents;
    if (wc && !wc.isDestroyed?.()) {
      try { if (wc.debugger?.isAttached?.()) wc.debugger.detach(); } catch { /* ignore */ }
      try { if (wc.isDevToolsOpened?.()) wc.closeDevTools(); } catch { /* ignore */ }
      try { wc.close?.({ waitForBeforeUnload: false }); } catch { /* ignore */ }
      try { if (!wc.isDestroyed?.()) wc.destroy?.(); } catch { /* ignore */ }
    }
    if (activeTabId === tab.tabId) {
      const remaining = [...tabs.keys()];
      activeTabId = remaining.length ? remaining[remaining.length - 1] : null;
    }
  }

  async function createTab({ tabId, url, source = 'panel', openerTabId = null, activate = true } = {}) {
    if (disposed) throw new IabError('in-app browser disposed', 410);
    if (typeof WebContentsView !== 'function') throw new IabError('WebContentsView unavailable', 500);
    configureSession();
    if (tabId !== undefined && tabId !== null && tabId !== '') {
      if (typeof tabId !== 'string' || !TAB_ID_RE.test(tabId)) throw new IabError('invalid page id', 400);
      const existing = tabs.get(tabId);
      if (existing && !existing.webContents?.isDestroyed?.()) {
        if (activate) { activeTabId = existing.tabId; syncNativePresentation(); }
        if (url && url !== 'about:blank') return navigateTab(existing.tabId, url, { source });
        return { ok: true, tabId: existing.tabId, tab: serializeTab(existing), tabs: listSerializedTabs(), activeTabId };
      }
    }
    if (tabs.size + pendingCreates >= maxTabs) throw new IabError('at most eight browser tabs may be open', 409);
    pendingCreates += 1;
    let reserved = true;
    const releaseReservation = () => {
      if (reserved) {
        reserved = false;
        pendingCreates = Math.max(0, pendingCreates - 1);
      }
    };

    let tab;
    let id;
    const normalizedSource = source === 'agent' ? 'agent' : 'panel';
    try {
      if (url !== undefined && url !== '' && url !== 'about:blank') {
        const check = await isAllowedIabUrl(url, { policy: currentPolicy(), backendOrigin: getOrigin?.(), bridgeOrigin: bridgeUrl, lookupImpl: cachedLookup });
        if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
      }
      if (disposed) throw new IabError('in-app browser disposed', 410);
      if (typeof tabId === 'string' && tabId) {
        const existingAfterWait = tabs.get(tabId);
        if (existingAfterWait && !existingAfterWait.webContents?.isDestroyed?.()) {
          releaseReservation();
          if (activate) { activeTabId = existingAfterWait.tabId; syncNativePresentation(); }
          if (url && url !== 'about:blank') return navigateTab(existingAfterWait.tabId, url, { source: normalizedSource, skipUrlCheck: true });
          return { ok: true, tabId: existingAfterWait.tabId, tab: serializeTab(existingAfterWait), tabs: listSerializedTabs(), activeTabId };
        }
      }

      id = (typeof tabId === 'string' && tabId) ? tabId : nextTabId();
      const policy = currentPolicy();
      const initW = bounds?.width || policy.viewportWidth || defaultViewport.width;
      const initH = bounds?.height || policy.viewportHeight || defaultViewport.height;
      const view = new WebContentsView({
        webPreferences: {
          partition,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          spellcheck: false,
          webviewTag: false,
        },
      });
      view.setBounds?.({ x: 0, y: 0, width: initW, height: initH });
      view.setVisible?.(false);

      const wc = view.webContents;
      tab = {
        tabId: id,
        view,
        webContents: wc,
        source: normalizedSource,
        controlMode: normalizedSource === 'agent' ? 'agent' : 'human',
        openerTabId: typeof openerTabId === 'string' ? openerTabId : null,
        url: 'about:blank',
        title: '',
        isLoading: false,
        devToolsOpen: false,
        lastBounds: { x: 0, y: 0, width: initW, height: initH },
        customViewport: null,
        debuggerAttached: false,
        debuggerListenersInstalled: false,
        cdpDomainsEnabled: false,
        isolatedContextId: null,
        isolatedWorldPromise: null,
        isolatedWorldGen: 0,
        consoleLogs: [],
        pageErrors: [],
        network: [],
        pendingRequests: new Map(),
        downloads: [],
        pendingDialog: null,
      };
      tabs.set(id, tab);
      releaseReservation();
      if (wc && typeof wc === 'object') wcToTabId.set(wc, id);

      const guardNav = (event, targetUrl) => {
        const check = checkQuickIabUrl(targetUrl, {
          policy: currentPolicy(),
          backendOrigin: getOrigin?.(),
          bridgeOrigin: bridgeUrl,
        });
        if (!check.allowed) event?.preventDefault?.();
      };
      const guardFrameNav = (event, maybeUrl) => {
        const targetUrl = typeof maybeUrl === 'string' ? maybeUrl : event?.url;
        if (targetUrl === 'about:blank' || targetUrl === 'about:srcdoc') return;
        const check = checkQuickIabUrl(targetUrl, {
          policy: currentPolicy(),
          backendOrigin: getOrigin?.(),
          bridgeOrigin: bridgeUrl,
        });
        if (!check.allowed) event?.preventDefault?.();
      };
      wc?.on?.('will-attach-webview', event => event?.preventDefault?.());
      wc?.on?.('will-prevent-unload', event => event?.preventDefault?.());
      wc?.on?.('will-navigate', guardNav);
      wc?.on?.('will-redirect', guardNav);
      wc?.on?.('will-frame-navigate', guardFrameNav);
      wc?.setWindowOpenHandler?.(({ url: popupUrl }) => {
        if (!disposed && typeof popupUrl === 'string' && popupUrl && popupUrl !== 'about:blank' && (tabs.size + pendingCreates) < maxTabs) {
          void isAllowedIabUrl(popupUrl, {
            policy: currentPolicy(),
            backendOrigin: getOrigin?.(),
            bridgeOrigin: bridgeUrl,
            lookupImpl: cachedLookup,
          }).then(async check => {
            if (!check.allowed || disposed || (tabs.size + pendingCreates) >= maxTabs) return;
            const opened = await createTab({ url: popupUrl, source: tab.source, openerTabId: tab.tabId, activate: true });
            if (opened?.ok && opened.tab) {
              pushRing(recentlyOpened, { tabId: opened.tab.tabId, url: opened.tab.url, title: opened.tab.title }, MAX_RECENTLY_OPENED);
            }
          }).catch(() => {});
        }
        return { action: 'deny' };
      });

      const notify = () => emitState('tab-updated', tab);
      wc?.on?.('did-start-loading', () => { tab.isLoading = true; notify(); });
      wc?.on?.('did-stop-loading', () => { tab.isLoading = false; notify(); });
      wc?.on?.('did-start-navigation', (event, _nextUrl, isInPlace, isMainFrame) => {
        const sameDoc = isInPlace === true || event?.isSameDocument === true;
        const main = isMainFrame !== false && event?.isMainFrame !== false;
        if (main && !sameDoc) clearIsolatedWorld(tab);
      });
      wc?.on?.('did-navigate', (_e, nextUrl) => {
        clearIsolatedWorld(tab);
        if (typeof nextUrl === 'string') tab.url = clip(nextUrl, MAX_URL_LENGTH);
        notify();
      });
      wc?.on?.('did-navigate-in-page', (_e, nextUrl) => { if (typeof nextUrl === 'string') tab.url = clip(nextUrl, MAX_URL_LENGTH); notify(); });
      wc?.on?.('page-title-updated', (_e, title) => { if (typeof title === 'string') tab.title = clip(title, 300); notify(); });
      wc?.on?.('devtools-opened', () => { tab.devToolsOpen = true; notify(); });
      wc?.on?.('devtools-closed', () => { tab.devToolsOpen = false; notify(); });
      wc?.on?.('console-message', (event, level, message) => {
        if (tab.debuggerAttached) return;
        const lvl = typeof level === 'number' ? consoleLevelFromNumber(level) : consoleLevelFromNumber(event?.level);
        const text = typeof message === 'string' ? clip(message, 500) : clip(event?.message || '', 500);
        if (text) pushRing(tab.consoleLogs, { level: lvl, text, at: Date.now() }, MAX_CONSOLE);
      });
      wc?.once?.('destroyed', () => {
        clearIsolatedWorld(tab);
        if (!tabs.has(id)) return;
        tabs.delete(id);
        pruneRecentlyOpened(id);
        if (attachedView === view) detachCurrentView();
        if (activeTabId === id) {
          const keys = [...tabs.keys()];
          activeTabId = keys.length ? keys[keys.length - 1] : null;
        }
        syncNativePresentation();
        emitState('tabs-changed');
      });

      if (activate || !activeTabId) activeTabId = id;
      syncNativePresentation();
    } finally {
      releaseReservation();
    }

    if (url && url !== 'about:blank') {
      await navigateTab(id, url, { source: normalizedSource, skipUrlCheck: true });
    }
    emitState('tabs-changed', tab);

    return { ok: true, tabId: id, tab: serializeTab(tab), tabs: listSerializedTabs(), activeTabId };
  }

  function activateTab(tabId, { controlMode } = {}) {
    const tab = requireTab(tabId);
    activeTabId = tab.tabId;
    if (controlMode === 'human' || controlMode === 'agent') tab.controlMode = controlMode;
    syncNativePresentation();
    emitState('tabs-changed', tab);
    return { ok: true, tabId: tab.tabId, tab: serializeTab(tab), tabs: listSerializedTabs(), activeTabId };
  }

  function closeTab(tabId) {
    const id = tabId || activeTabId;
    if (!id) return { ok: true, tabs: listSerializedTabs(), activeTabId };
    if (typeof id !== 'string' || !TAB_ID_RE.test(id)) throw new IabError('invalid page id', 400);
    const tab = tabs.get(id);
    if (tab) destroyTabInternal(tab);
    syncNativePresentation();
    emitState('tabs-changed');
    return { ok: true, tabs: listSerializedTabs(), activeTabId };
  }

  function drainOpened() {
    if (!recentlyOpened.length) return [];
    const copy = [...recentlyOpened];
    recentlyOpened = [];
    return copy;
  }

  async function collectTelemetry(tab) {
    const wc = tab.webContents;
    const vp = tab.customViewport || tab.lastBounds || bounds || defaultViewport;
    let scroll = { scrollX: 0, scrollY: 0, maxScrollX: 0, maxScrollY: 0, scrollPercentY: 0 };
    if (wc && !wc.isDestroyed?.() && !tab.pendingDialog && tab.debuggerAttached) {
      try {
        const contextId = await ensureIsolatedWorld(tab);
        const evalRes = await sendCdp(tab, 'Runtime.evaluate', {
          contextId,
          expression: `(() => {
            const doc = document.documentElement;
            const maxScrollX = Math.max(0, (doc?.scrollWidth || 0) - window.innerWidth);
            const maxScrollY = Math.max(0, (doc?.scrollHeight || 0) - window.innerHeight);
            const scrollX = Math.round(window.scrollX || 0);
            const scrollY = Math.round(window.scrollY || 0);
            const scrollPercentY = maxScrollY > 0 ? Math.min(100, Math.round((scrollY / maxScrollY) * 100)) : 0;
            return { scrollX, scrollY, maxScrollX, maxScrollY, scrollPercentY };
          })()`,
          returnByValue: true,
        }, 1500);
        const val = evalRes?.result?.value;
        if (val && typeof val === 'object' && Number.isFinite(val.scrollY)) scroll = val;
      } catch { /* page still loading or unavailable */ }
    }
    return {
      viewportWidth: vp.width || 1280,
      viewportHeight: vp.height || 800,
      ...scroll,
      canGoBack: navCanGoBack(wc),
      canGoForward: navCanGoForward(wc),
      activeTabId: tab.tabId,
      tabCount: tabs.size,
      ...(tab.pendingDialog ? { pendingDialog: { ...tab.pendingDialog } } : {}),
    };
  }

  async function navigateTab(tabId, url, { timeoutMs = 20000, source = 'panel', skipUrlCheck = false } = {}) {
    if (!skipUrlCheck) {
      const check = await isAllowedIabUrl(url, {
        policy: currentPolicy(),
        backendOrigin: getOrigin?.(),
        bridgeOrigin: bridgeUrl,
        lookupImpl: cachedLookup,
      });
      if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
    }

    let tab = tabId ? tabs.get(tabId) : (activeTabId ? tabs.get(activeTabId) : null);
    if (!tab || tab.webContents?.isDestroyed?.()) {
      const created = await createTab({
        tabId: tabId || undefined,
        source: source === 'agent' ? 'agent' : 'panel',
        activate: true,
      });
      tab = tabs.get(created.tabId);
    } else {
      activeTabId = tab.tabId;
      tab.controlMode = source === 'agent' ? 'agent' : 'human';
      syncNativePresentation();
    }

    // Attach debugger best-effort before load so Network/Console diagnostics capture the initial request.
    await ensureDebugger(tab).catch(() => {});
    const waiter = waitForLoadSettle(tab, timeoutMs, { acceptInPage: true });
    let aborted = false;
    try {
      await withTimeout(Promise.resolve(tab.webContents.loadURL(url)), clampInt(timeoutMs, 20000, 1000, 45000), 'page load timed out');
    } catch (err) {
      if (err?.code === 'ERR_ABORTED' || err?.errno === -3) aborted = true;
      else { waiter.cancel(); throw err; }
    }
    if (aborted || tab.webContents.isLoading?.() === true) {
      await waiter.promise;
    } else {
      waiter.cancel();
    }
    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    const openedTabs = drainOpened();
    emitState('tab-updated', tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      tab: serialized,
      telemetry,
      ...(openedTabs.length ? { openedTabs } : {}),
    };
  }

  async function goBackTab(tabId, { timeoutMs = 15000 } = {}) {
    const tab = requireTab(tabId);
    if (!navCanGoBack(tab.webContents)) throw new IabError('no earlier page', 400);
    const waiter = waitForLoadSettle(tab, timeoutMs, { acceptInPage: true, startGraceMs: 150 });
    navGoBack(tab.webContents);
    await waiter.promise;
    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry };
  }

  async function goForwardTab(tabId, { timeoutMs = 15000 } = {}) {
    const tab = requireTab(tabId);
    if (!navCanGoForward(tab.webContents)) throw new IabError('no forward page', 400);
    const waiter = waitForLoadSettle(tab, timeoutMs, { acceptInPage: true, startGraceMs: 150 });
    navGoForward(tab.webContents);
    await waiter.promise;
    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry };
  }

  async function reloadTab(tabId, { ignoreCache = false, timeoutMs = 20000 } = {}) {
    const tab = requireTab(tabId);
    const currentUrl = tab.webContents.getURL?.() || tab.url;
    if (currentUrl && currentUrl !== 'about:blank') {
      const check = await isAllowedIabUrl(currentUrl, {
        policy: currentPolicy(),
        backendOrigin: getOrigin?.(),
        bridgeOrigin: bridgeUrl,
        lookupImpl: cachedLookup,
      });
      if (!check.allowed) throw new IabError(check.reason || 'public HTTPS URL required', 400);
    }
    const waiter = waitForLoadSettle(tab, timeoutMs, { startGraceMs: 150 });
    let usedCdp = false;
    try {
      await sendCdp(tab, 'Page.reload', { ignoreCache: Boolean(ignoreCache) }, timeoutMs);
      usedCdp = true;
    } catch { /* fallback to Electron reload methods */ }
    if (!usedCdp) {
      if (ignoreCache && typeof tab.webContents.reloadIgnoringCache === 'function') {
        tab.webContents.reloadIgnoringCache();
      } else {
        tab.webContents.reload?.();
      }
    }
    await waiter.promise;
    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    emitState('tab-updated', tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      ignoreCache: Boolean(ignoreCache),
      tab: serialized,
      telemetry,
    };
  }

  async function captureScreenshot(tabId, opts = {}) {
    const tab = requireTab(tabId);
    let format = opts.format === 'jpeg' ? 'jpeg' : 'png';
    let quality = clampInt(opts.quality, 80, 10, 100);
    const fullPage = opts.fullPage === true;
    const maxBytes = Number.isSafeInteger(opts.maxBytes)
      ? Math.min(Math.max(opts.maxBytes, 1024), MAX_SCREENSHOT_BYTES)
      : MAX_SCREENSHOT_BYTES;
    const clipRect = opts.clip && typeof opts.clip === 'object'
      && [opts.clip.x, opts.clip.y, opts.clip.width, opts.clip.height].every(n => typeof n === 'number' && Number.isFinite(n))
      ? {
          x: Math.max(0, opts.clip.x),
          y: Math.max(0, opts.clip.y),
          width: Math.max(1, opts.clip.width),
          height: Math.max(1, opts.clip.height),
          scale: Number.isFinite(opts.clip.scale) && opts.clip.scale > 0 ? opts.clip.scale : 1,
        }
      : undefined;

    const captureViaCdp = async (fmt, qual, beyond) => {
      const params = {
        format: fmt,
        ...(fmt === 'jpeg' ? { quality: qual } : {}),
        ...(beyond ? { captureBeyondViewport: true } : {}),
        ...(clipRect ? { clip: clipRect } : {}),
      };
      const res = await sendCdp(tab, 'Page.captureScreenshot', params, 15000);
      if (typeof res?.data !== 'string' || !res.data) throw new IabError('screenshot unavailable', 500);
      return Buffer.from(res.data, 'base64');
    };

    const captureFallback = async (fmt, qual) => {
      if (typeof tab.webContents.capturePage !== 'function') throw new IabError('screenshot unavailable', 500);
      const rect = clipRect
        ? {
            x: Math.max(0, Math.round(clipRect.x)),
            y: Math.max(0, Math.round(clipRect.y)),
            width: Math.max(1, Math.round(clipRect.width)),
            height: Math.max(1, Math.round(clipRect.height)),
          }
        : undefined;
      const image = rect ? await tab.webContents.capturePage(rect) : await tab.webContents.capturePage();
      return fmt === 'jpeg' ? image.toJPEG(qual) : image.toPNG();
    };

    const capture = async (fmt, qual, beyond) => {
      try { return await captureViaCdp(fmt, qual, beyond); }
      catch { return captureFallback(fmt, qual); }
    };

    let bytes = await capture(format, quality, fullPage);
    if (bytes.length > maxBytes) {
      for (const q of [80, 65, 50]) {
        format = 'jpeg';
        quality = q;
        bytes = await capture('jpeg', q, fullPage);
        if (bytes.length <= maxBytes) break;
      }
    }
    if (bytes.length > maxBytes && fullPage) {
      format = 'jpeg';
      bytes = await capture('jpeg', 65, false);
    }
    if (bytes.length > maxBytes) throw new IabError('screenshot exceeds the size limit', 413);

    const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const dataBase64 = bytes.toString('base64');
    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      mimeType,
      dataBase64,
      imageDataUrl: `data:${mimeType};base64,${dataBase64}`,
      bytes: bytes.length,
      telemetry,
    };
  }

  async function evaluateTab(tabId, body = {}) {
    const tab = requireTab(tabId);
    if (!currentPolicy({ fresh: true }).allowEvaluate) {
      throw new IabError('evaluate disabled by browser settings', 403);
    }
    if (typeof body.expression !== 'string' || !body.expression.trim() || body.expression.length > 32768) {
      throw new IabError('invalid expression', 400);
    }
    const timeoutMs = clampInt(body.timeoutMs, 5000, 200, 15000);
    const res = await sendCdp(tab, 'Runtime.evaluate', {
      expression: body.expression,
      awaitPromise: body.awaitPromise !== false,
      returnByValue: body.returnByValue !== false,
      userGesture: body.userGesture === true,
      timeout: timeoutMs,
    }, timeoutMs + 2000);
    if (res?.exceptionDetails) {
      const msg = clip(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate failed', 500);
      return { ok: false, tabId: tab.tabId, error: msg, exceptionDetails: res.exceptionDetails };
    }
    const result = Object.hasOwn(res?.result || {}, 'value')
      ? res.result.value
      : (res?.result?.unserializableValue ?? res?.result?.description);
    return { ok: true, tabId: tab.tabId, result };
  }

  async function internalEvaluateTab(tabId, body = {}) {
    const tab = requireTab(tabId);
    if (typeof body.expression !== 'string' || !body.expression.trim() || body.expression.length > 65536) {
      throw new IabError('invalid expression', 400);
    }
    const timeoutMs = clampInt(body.timeoutMs, 5000, 200, 15000);
    const returnByValue = body.returnByValue !== false;
    let res;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const contextId = await ensureIsolatedWorld(tab);
      try {
        res = await sendCdp(tab, 'Runtime.evaluate', {
          expression: body.expression,
          contextId,
          awaitPromise: body.awaitPromise !== false,
          returnByValue,
          userGesture: body.userGesture === true,
          timeout: timeoutMs,
        }, timeoutMs + 2000);
        break;
      } catch (err) {
        if (attempt === 0 && isStaleContextError(err)) {
          clearIsolatedWorld(tab);
          continue;
        }
        throw err;
      }
    }
    if (res?.exceptionDetails) {
      const msg = clip(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate failed', 500);
      return { ok: false, tabId: tab.tabId, error: msg, exceptionDetails: res.exceptionDetails };
    }
    if (!returnByValue) {
      return {
        ok: true,
        tabId: tab.tabId,
        objectId: res?.result?.objectId || null,
        result: res?.result,
      };
    }
    const result = Object.hasOwn(res?.result || {}, 'value')
      ? res.result.value
      : (res?.result?.unserializableValue ?? res?.result?.description);
    return { ok: true, tabId: tab.tabId, result };
  }

  async function dispatchInput(tabId, body = {}, { signal } = {}) {
    const tab = requireTab(tabId);
    const kind = body.kind;
    if (typeof kind !== 'string') throw new IabError('invalid input kind', 400);
    const modifiers = parseModifiers(body.modifiers);
    if (kind === 'click' || kind === 'move' || kind === 'down' || kind === 'up') {
      const x = Number(body.x);
      const y = Number(body.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 10000 || y < 0 || y > 10000) {
        throw new IabError('valid coordinates required', 400);
      }
      const button = ['left', 'right', 'middle'].includes(body.button) ? body.button : 'left';
      const clickCount = clampInt(body.clickCount, 1, 1, 3);
      if (kind === 'move') {
        await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      } else if (kind === 'down') {
        await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, modifiers });
      } else if (kind === 'up') {
        await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, modifiers });
      } else {
        await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
        for (let step = 1; step <= clickCount; step += 1) {
          await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: step, modifiers });
          await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: step, modifiers });
        }
      }
    } else if (kind === 'wheel') {
      const x = Number.isFinite(Number(body.x)) ? Number(body.x) : 100;
      const y = Number.isFinite(Number(body.y)) ? Number(body.y) : 100;
      const deltaX = Number(body.deltaX ?? 0);
      const deltaY = Number(body.deltaY ?? 0);
      if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || Math.abs(deltaX) > 20000 || Math.abs(deltaY) > 20000) {
        throw new IabError('valid scroll delta required', 400);
      }
      await sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers });
    } else if (kind === 'key') {
      const spec = parseKeyChord(body.key);
      await sendCdp(tab, 'Input.dispatchKeyEvent', {
        type: spec.text ? 'keyDown' : 'rawKeyDown',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
        nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
        modifiers: spec.modifiers,
        ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
      });
      await sendCdp(tab, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
        nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
        modifiers: spec.modifiers,
      });
    } else if (kind === 'type') {
      if (typeof body.text !== 'string' || body.text.length > 5000) throw new IabError('bounded text required', 400);
      const delayMs = clampInt(body.delayMs, 0, 0, 200);
      const chars = Array.from(body.text);
      const effectiveDelay = (delayMs > 0 && chars.length > 0 && chars.length <= 200)
        ? Math.min(delayMs, Math.floor(MAX_TYPE_DURATION_MS / chars.length))
        : 0;
      if (effectiveDelay > 0) {
        const deadline = Date.now() + MAX_TYPE_DURATION_MS;
        for (let i = 0; i < chars.length; i += 1) {
          if (signal?.aborted || disposed || tab.webContents?.isDestroyed?.()) {
            throw new IabError('input aborted', 499);
          }
          if (Date.now() >= deadline) {
            await sendCdp(tab, 'Input.insertText', { text: chars.slice(i).join('') });
            break;
          }
          await sendCdp(tab, 'Input.insertText', { text: chars[i] });
          if (i < chars.length - 1) {
            const remaining = Math.max(0, deadline - Date.now());
            const waitMs = Math.min(effectiveDelay, remaining);
            if (waitMs > 0) await sleepAbortable(waitMs, signal);
          }
        }
      } else {
        if (signal?.aborted || disposed) throw new IabError('input aborted', 499);
        await sendCdp(tab, 'Input.insertText', { text: body.text });
      }
    } else {
      throw new IabError('invalid input kind', 400);
    }

    const serialized = serializeTab(tab);
    const telemetry = await collectTelemetry(tab);
    const openedTabs = drainOpened();
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      telemetry,
      ...(openedTabs.length ? { openedTabs } : {}),
    };
  }

  function getDiagnostics(tabId, { failedOnly = false, clear = false } = {}) {
    const tab = requireTab(tabId);
    const consoleLogs = failedOnly
      ? tab.consoleLogs.filter(entry => entry.level === 'error' || entry.level === 'warning')
      : [...tab.consoleLogs];
    const pageErrors = [...tab.pageErrors];
    const network = failedOnly ? tab.network.filter(entry => entry.failed) : [...tab.network];
    const downloads = [...tab.downloads];
    if (clear) {
      tab.consoleLogs.length = 0;
      tab.pageErrors.length = 0;
      tab.network.length = 0;
    }
    const serialized = serializeTab(tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      consoleLogs,
      pageErrors,
      network,
      downloads,
    };
  }

  async function resizeTab(tabId, body = {}) {
    const tab = requireTab(tabId);
    if (body.clear === true) {
      tab.customViewport = null;
      await sendCdp(tab, 'Emulation.clearDeviceMetricsOverride', {}).catch(() => {});
    } else {
      const width = Math.trunc(Number(body.width));
      const height = Math.trunc(Number(body.height));
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || width > 3840 || height < 320 || height > 2160) {
        throw new IabError('viewport must be 320..3840 by 320..2160', 400);
      }
      tab.customViewport = { width, height };
      await sendCdp(tab, 'Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 500,
      }).catch(() => {});
      if (!visible) tab.view.setBounds?.({ x: 0, y: 0, width, height });
    }
    const telemetry = await collectTelemetry(tab);
    return { ok: true, tabId: tab.tabId, telemetry };
  }

  function setBounds(nextBounds) {
    const normalized = normalizeBounds(nextBounds);
    if (!normalized) return { ok: false, error: 'invalid bounds' };
    bounds = normalized;
    syncNativePresentation();
    return { ok: true, bounds: { ...bounds } };
  }

  function setVisible(nextVisible, tabId) {
    if (typeof nextVisible !== 'boolean') return { ok: false, error: 'invalid visibility' };
    if (typeof tabId === 'string' && tabId) {
      if (!TAB_ID_RE.test(tabId) || !tabs.has(tabId)) return { ok: false, error: 'page unavailable' };
      activeTabId = tabId;
    }
    visible = nextVisible;
    syncNativePresentation();
    emitState('visibility-changed');
    return { ok: true, visible, activeTabId };
  }

  function openDevTools(opts) {
    const tabId = typeof opts === 'string' ? opts : opts?.tabId;
    const mode = typeof opts === 'object' && DEVTOOLS_MODES.has(opts?.mode) ? opts.mode : 'detach';
    const tab = requireTab(tabId);
    tab.webContents.openDevTools?.({ mode });
    tab.devToolsOpen = true;
    emitState('tab-updated', tab);
    return { ok: true, open: true };
  }

  function closeDevTools(tabId) {
    const tab = requireTab(tabId);
    tab.webContents.closeDevTools?.();
    tab.devToolsOpen = false;
    emitState('tab-updated', tab);
    return { ok: true, open: false };
  }

  function setControlMode(tabId, mode) {
    if (mode !== 'human' && mode !== 'agent') throw new IabError('invalid control mode', 400);
    const tab = requireTab(tabId);
    tab.controlMode = mode;
    emitState('tab-updated', tab);
    return { ok: true, tabId: tab.tabId, tab: serializeTab(tab) };
  }

  // ---- Renderer IPC registration ----
  const registeredIpc = [];
  function installIpc() {
    if (!ipcMain || typeof ipcMain.handle !== 'function') return;
    const isTrustedMainFrame = event => {
      if (disposed) return false;
      const win = getWindow?.();
      return Boolean(
        win && !win.isDestroyed?.()
        && event?.sender === win.webContents
        && event?.senderFrame === win.webContents.mainFrame
        && isOwnedUrl(event.senderFrame?.url, getOrigin?.())
      );
    };
    const register = (channel, handler) => {
      ipcMain.handle(channel, async (event, arg) => {
        if (!isTrustedMainFrame(event)) return { ok: false, error: 'unavailable' };
        try { return await handler(arg); }
        catch (err) { return { ok: false, error: err instanceof IabError ? err.message : 'operation failed' }; }
      });
      registeredIpc.push(channel);
    };

    register(IPC_CHANNELS.listTabs, () => ({ ok: true, tabs: listSerializedTabs(), activeTabId, visible }));
    register(IPC_CHANNELS.createTab, opts => createTab(opts && typeof opts === 'object' ? { ...opts, source: opts.source === 'agent' ? 'agent' : 'panel' } : { source: 'panel' }));
    register(IPC_CHANNELS.activateTab, tabId => activateTab(tabId, { controlMode: 'human' }));
    register(IPC_CHANNELS.closeTab, tabId => closeTab(tabId));
    register(IPC_CHANNELS.navigate, opts => {
      if (typeof opts === 'string') return navigateTab(undefined, opts, { source: 'panel' });
      if (!opts || typeof opts !== 'object') throw new IabError('invalid navigation request', 400);
      return navigateTab(opts.tabId, opts.url, { source: 'panel' });
    });
    register(IPC_CHANNELS.goBack, tabId => goBackTab(tabId));
    register(IPC_CHANNELS.goForward, tabId => goForwardTab(tabId));
    register(IPC_CHANNELS.reload, opts => {
      if (typeof opts === 'string') return reloadTab(opts, { ignoreCache: false });
      return reloadTab(opts?.tabId, { ignoreCache: opts?.ignoreCache === true });
    });
    register(IPC_CHANNELS.setBounds, rect => setBounds(rect));
    register(IPC_CHANNELS.setVisible, opts => {
      if (typeof opts === 'boolean') return setVisible(opts);
      return setVisible(opts?.visible, opts?.tabId);
    });
    register(IPC_CHANNELS.openDevTools, opts => openDevTools(opts));
    register(IPC_CHANNELS.closeDevTools, tabId => closeDevTools(tabId));
  }

  // ---- Loopback HTTP/CDP control bridge ----
  async function handleHttpRequest(req, res) {
    if (disposed) { sendJson(res, 503, { ok: false, error: 'shutting down' }); return; }
    if (req.headers.origin !== undefined) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
    const host = String(req.headers.host || '').toLowerCase();
    if (bridgeHost && host !== bridgeHost && host !== '127.0.0.1') {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ') || !safeTokenEqual(auth.slice(7), token)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    let parsedUrl;
    try { parsedUrl = new URL(req.url || '/', bridgeUrl || 'http://127.0.0.1'); }
    catch { sendJson(res, 400, { ok: false, error: 'invalid url' }); return; }
    const method = (req.method || 'GET').toUpperCase();
    const parts = parsedUrl.pathname.split('/').filter(Boolean);

    try {
      if (parts.length === 1 && parts[0] === 'health' && method === 'GET') {
        sendJson(res, 200, { ok: true, ready: true, engine: 'electron-iab', tabCount: tabs.size, activeTabId, visible });
        return;
      }
      if (parts.length === 1 && parts[0] === 'tabs') {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, tabs: listSerializedTabs(), activeTabId, visible });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const result = await createTab({
            tabId: typeof body.tabId === 'string' ? body.tabId : undefined,
            url: typeof body.url === 'string' ? body.url : undefined,
            source: body.source === 'panel' ? 'panel' : 'agent',
            activate: body.activate !== false,
          });
          sendJson(res, 200, result);
          return;
        }
        sendJson(res, 405, { ok: false, error: 'method not allowed' });
        return;
      }
      if (parts[0] === 'tabs' && parts.length >= 2) {
        let tabId;
        try { tabId = decodeURIComponent(parts[1]); }
        catch { throw new IabError('invalid page id', 400); }
        if (!TAB_ID_RE.test(tabId)) throw new IabError('invalid page id', 400);

        if (parts.length === 2 && method === 'DELETE') {
          sendJson(res, 200, closeTab(tabId));
          return;
        }
        if (parts.length === 3) {
          const op = parts[2];
          if (op === 'diagnostics' && method === 'GET') {
            const failedOnly = parsedUrl.searchParams.get('failedOnly') === 'true';
            const clear = parsedUrl.searchParams.get('clear') === 'true';
            sendJson(res, 200, getDiagnostics(tabId, { failedOnly, clear }));
            return;
          }
          if (op === 'telemetry' && method === 'GET') {
            const tab = requireTab(tabId);
            const serialized = serializeTab(tab);
            const telemetry = await collectTelemetry(tab);
            sendJson(res, 200, { ok: true, tabId: tab.tabId, url: serialized.url, title: serialized.title, tab: serialized, telemetry });
            return;
          }
          if (method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method not allowed' });
            return;
          }
          const body = await readJsonBody(req);
          if (op === 'activate') {
            sendJson(res, 200, activateTab(tabId, { controlMode: body.controlMode }));
            return;
          }
          if (op === 'close') {
            sendJson(res, 200, closeTab(tabId));
            return;
          }
          if (op === 'navigate') {
            sendJson(res, 200, await navigateTab(tabId, body.url, {
              timeoutMs: body.timeoutMs,
              source: body.source === 'panel' ? 'panel' : 'agent',
            }));
            return;
          }
          if (op === 'back') {
            sendJson(res, 200, await goBackTab(tabId, { timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'forward') {
            sendJson(res, 200, await goForwardTab(tabId, { timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'reload') {
            sendJson(res, 200, await reloadTab(tabId, { ignoreCache: body.ignoreCache === true, timeoutMs: body.timeoutMs }));
            return;
          }
          if (op === 'screenshot') {
            sendJson(res, 200, await captureScreenshot(tabId, body));
            return;
          }
          if (op === 'evaluate') {
            sendJson(res, 200, await evaluateTab(tabId, body));
            return;
          }
          if (op === 'internal-eval') {
            sendJson(res, 200, await internalEvaluateTab(tabId, body));
            return;
          }
          if (op === 'input') {
            const ac = new AbortController();
            const onAbort = () => {
              if (!res.writableEnded) ac.abort();
            };
            req.once('aborted', onAbort);
            res.once('close', onAbort);
            try {
              sendJson(res, 200, await dispatchInput(tabId, body, { signal: ac.signal }));
            } finally {
              req.removeListener('aborted', onAbort);
              res.removeListener('close', onAbort);
            }
            return;
          }
          if (op === 'cdp') {
            const tab = requireTab(tabId);
            const result = await sendBridgeCdp(tab.tabId, body.method, body.params ?? {}, body.timeoutMs);
            sendJson(res, 200, { ok: true, tabId: tab.tabId, result });
            return;
          }
          if (op === 'diagnostics') {
            sendJson(res, 200, getDiagnostics(tabId, { failedOnly: body.failedOnly === true, clear: body.clear === true }));
            return;
          }
          if (op === 'resize') {
            sendJson(res, 200, await resizeTab(tabId, body));
            return;
          }
          if (op === 'control') {
            sendJson(res, 200, setControlMode(tabId, body.mode));
            return;
          }
        }
      }
      sendJson(res, 404, { ok: false, error: 'not found' });
    } catch (err) {
      const status = err instanceof IabError ? err.status : 500;
      const message = err instanceof IabError ? err.message : 'browser bridge error';
      sendJson(res, status, { ok: false, error: message });
    }
  }

  async function start() {
    if (disposed) throw new IabError('in-app browser disposed', 410);
    if (server && bridgeUrl) return { url: bridgeUrl, token };
    installIpc();
    server = http.createServer((req, res) => {
      void handleHttpRequest(req, res).catch(() => sendJson(res, 500, { ok: false, error: 'internal error' }));
    });
    server.keepAliveTimeout = 5000;
    server.headersTimeout = 10000;
    server.requestTimeout = 35000;
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });
    const addr = server.address();
    if (!addr || typeof addr !== 'object' || !addr.port) {
      throw new Error('Failed to bind in-app browser loopback bridge');
    }
    bridgeHost = `127.0.0.1:${addr.port}`;
    bridgeUrl = `http://${bridgeHost}`;
    return { url: bridgeUrl, token };
  }

  function dispose() {
    if (disposePromise) return disposePromise;
    disposed = true;
    visible = false;
    hiddenByWindow = false;
    disposePromise = (async () => {
      policyCache.close();
      dnsCache.clear();
      recentlyOpened = [];
      for (const entry of [...activeDownloads]) {
        try { entry.item?.cancel?.(); } catch { /* ignore */ }
        if (entry.target) trackedDownloadFiles.add(entry.target);
      }
      activeDownloads.clear();
      if (ipcMain && typeof ipcMain.removeHandler === 'function') {
        for (const channel of registeredIpc.splice(0)) {
          try { ipcMain.removeHandler(channel); } catch { /* ignore */ }
        }
      }
      if (iabSession) {
        try { iabSession.webRequest?.onBeforeRequest?.(null); } catch { /* ignore */ }
        if (downloadListener) {
          try { iabSession.removeListener?.('will-download', downloadListener); } catch { /* ignore */ }
          downloadListener = null;
        }
      }
      detachCurrentView();
      for (const tab of [...tabs.values()]) {
        destroyTabInternal(tab);
      }
      tabs.clear();
      activeTabId = null;
      attachedWindow = null;
      attachedView = null;
      const toUnlink = [...trackedDownloadFiles];
      trackedDownloadFiles.clear();
      await Promise.allSettled(toUnlink.map(filePath => unlinkDownloadFile(filePath)));
      if (server) {
        const current = server;
        server = null;
        bridgeUrl = null;
        bridgeHost = null;
        try { current.closeAllConnections?.(); } catch { /* ignore */ }
        await new Promise(done => {
          try { current.close(() => done()); }
          catch { done(); }
        });
      }
    })();
    return disposePromise;
  }

  return {
    get url() { return bridgeUrl; },
    get token() { return token; },
    get visible() { return visible; },
    get activeTabId() { return activeTabId; },
    start,
    attachWindow,
    dispose,
    listTabs: () => ({ ok: true, tabs: listSerializedTabs(), activeTabId, visible }),
    createTab,
    activateTab,
    closeTab,
    navigate: navigateTab,
    goBack: goBackTab,
    goForward: goForwardTab,
    reload: reloadTab,
    screenshot: captureScreenshot,
    evaluate: evaluateTab,
    internalEvaluate: internalEvaluateTab,
    input: dispatchInput,
    cdp: (tabId, method, params, timeoutMs) => sendBridgeCdp(tabId, method, params, timeoutMs),
    diagnostics: getDiagnostics,
    resize: resizeTab,
    setBounds,
    setVisible,
    openDevTools,
    closeDevTools,
    setControlMode,
  };
}

module.exports = {
  createInAppBrowser,
  readIabPolicy,
  isAllowedIabUrl,
  checkQuickIabUrl,
  normalizeBounds,
  parseKeyChord,
  IAB_PARTITION,
  IPC_CHANNELS,
  IabError,
};
