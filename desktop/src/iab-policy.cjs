'use strict';
const http = require('node:http');
const { lookup } = require('node:dns/promises');
const { readFileSync, realpathSync } = require('node:fs');
const { isIP } = require('node:net');
const { join, resolve } = require('node:path');
const { URL } = require('node:url');
const { MAX_URL_LENGTH, NETWORK_PROTOCOLS, SAFE_DATA_SUBRESOURCE_TYPES, SAFE_BLOB_SUBRESOURCE_TYPES, clampInt, isLink } = require('./iab-shared.cjs');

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

/** Names that only exist inside a home or a company. */
const PRIVATE_NAME = /(?:^|\.)(?:local|localhost|localdomain|lan|home|internal|intranet|corp|private|home\.arpa)$/;
/**
 * A proxy in TUN or FakeIP mode answers every name with an address of its own from 198.18.0.0/15 and connects to the
 * real host itself. Such an answer says nothing about the host. With https the certificate still has to belong to the
 * name, so public names are opened; plain http, private names and bare 198.18 addresses wait for the user's switch.
 */
function proxyAnswerAllowed(protocol, host, policy) {
  return policy.allowProxyFakeIp === true
    || (protocol === 'https:' || protocol === 'wss:') && host.includes('.') && !PRIVATE_NAME.test(host);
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
    return proxyAnswerAllowed(quick.parsed.protocol, quick.host, policy)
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
    return proxyAnswerAllowed(parsed.protocol, host, policy) ? { allowed: true } : { allowed: false, reason: 'fakeip DNS answer blocked' };
  }
  const allSafe = addresses.every(({ address }) => {
    if (policy.allowProxyFakeIp && isFakeIpAddress(address)) return true;
    return !privateAddress(address);
  });
  return allSafe ? { allowed: true } : { allowed: false, reason: 'private ip blocked' };
}

module.exports = { readIabPolicy, normalizeHost, checkQuickIabUrl, isAllowedIabUrl, isAllowedSubresourceUrl };
