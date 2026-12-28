// Trusted browser worker. Launches persistent Chromium with policy-driven URL/network
// enforcement, multi-tab management, popup capture, SoM screenshots, diagnostics, and live frames.
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createTabManager } from './bridge-tabs.mjs';
import { createActor, failureReply } from './bridge-page.mjs';

// The desktop names its copy. The command line does not, so the places this file ships in are tried in turn:
// a source checkout, an installed package (resources/backend-ts/node_modules/@xueness/plugin-browser) and a local build.
const drivers = [
  ...(process.env.XUENESS_DESKTOP_PLAYWRIGHT ? [pathToFileURL(process.env.XUENESS_DESKTOP_PLAYWRIGHT)] : []),
  ...['../../../webapp', '../../../../browser-runtime', '../../../../../webapp'].map(place => new URL(`${place}/node_modules/playwright/index.mjs`, import.meta.url)),
];
const driver = drivers.find(url => existsSync(url)) ?? drivers[0];
let chromium;
try { ({ chromium } = await import(driver)); }
catch { process.stdout.write(JSON.stringify({ available: false, ready: false, reason: 'driver_missing' }) + '\n'); process.exit(1); }
const candidates = process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  : process.platform === 'win32' ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter(Boolean).flatMap(root => [resolve(root, 'Google/Chrome/Application/chrome.exe'), resolve(root, 'Microsoft/Edge/Application/msedge.exe')]) : [];
const executablePath = process.env.XUENESS_BROWSER_EXECUTABLE || candidates.find(path => existsSync(path)) || chromium.executablePath();
const available = existsSync(executablePath);
const browser = /msedge/i.test(executablePath) ? 'Edge' : /Google[\\/]Chrome|Google Chrome\.app/i.test(executablePath) ? 'Chrome' : 'Chromium';
if (process.argv[2] === '--probe') {
  process.stdout.write(JSON.stringify({ available, browser: available ? browser : null, reason: available ? null : 'browser_missing' }) + '\n');
  process.exit(0);
}
if (!available) { process.stdout.write(JSON.stringify({ ready: false, reason: 'browser_missing' }) + '\n'); process.exit(1); }

const headed = process.env.XUENESS_BROWSER_HEADED === '1';
const allowLocalhost = process.env.XUENESS_BROWSER_ALLOW_LOCALHOST === '1';
const allowProxyFakeIp = process.env.XUENESS_BROWSER_ALLOW_FAKEIP === '1';
const allowEvaluate = process.env.XUENESS_BROWSER_ALLOW_EVALUATE === '1';
const vpMatch = /^(\d{3,4})x(\d{3,4})$/.exec(process.env.XUENESS_BROWSER_VIEWPORT || '');
const viewport = vpMatch
  ? { width: Math.min(3840, Math.max(320, Number(vpMatch[1]))), height: Math.min(2160, Math.max(320, Number(vpMatch[2]))) }
  : { width: 1280, height: 800 };

const blockedInternalOrigins = (() => {
  const out = [];
  const rawList = [
    process.env.XUENESS_BACKEND_ORIGIN,
    process.env.XUENESS_API_ORIGIN,
    process.env.XUENESS_SERVER_ORIGIN,
    ...(process.env.XUENESS_BLOCKED_ORIGINS || '').split(','),
  ];
  for (const raw of rawList) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
      const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      out.push({ host, port });
    } catch {}
  }
  return out;
})();

const profile = resolve(process.argv[2]);
await mkdir(profile, { recursive: true, mode: 0o700 });
let context;
try { context = await chromium.launchPersistentContext(profile, {
  headless: !headed, viewport, executablePath, acceptDownloads: true,
}); }
catch { process.stdout.write(JSON.stringify({ ready: false, reason: 'launch_failed' }) + '\n'); process.exit(1); }
// Discard restored pages: restarting the broker must never navigate saved URLs.
for (const restored of context.pages()) await restored.close();

const browserPid = (() => {
  try {
    const proc = context.browser?.()?.process?.();
    return Number.isInteger(proc?.pid) && proc.pid > 0 ? proc.pid : 0;
  } catch { return 0; }
})();

let shuttingDown = false;
let watchdog = null;
let tabs = null;

/** A page stuck in a script outlives a browser that merely lost its worker. While this process still is the root, its whole tree can go. */
function reapOwnTree() {
  if (process.platform !== 'win32') return;
  try { spawnSync('taskkill', ['/PID', String(process.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 }); } catch {}
}

function reapBrowserProcess() {
  if (!browserPid) return;
  try { process.kill(browserPid, 0); } catch (err) { if (err?.code === 'ESRCH') return; }
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(browserPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 }); } catch {}
  } else {
    try { process.kill(browserPid, 'SIGKILL'); } catch {}
  }
}

async function shutdownAndExit(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
  const closed = await Promise.race([
    Promise.allSettled([tabs?.dispose?.(), context.close()]).then(() => true),
    new Promise((done) => setTimeout(() => done(false), 2500)),
  ]);
  reapBrowserProcess();
  if (!closed) reapOwnTree();
  process.exit(code);
}

const parentPid = Number.parseInt(process.env.XUENESS_BROWSER_PARENT_PID || '', 10);
if (Number.isInteger(parentPid) && parentPid > 0 && parentPid !== process.pid) {
  watchdog = setInterval(() => {
    try { process.kill(parentPid, 0); } catch (err) {
      if (err?.code === 'ESRCH') void shutdownAndExit(0);
    }
  }, 2000);
  watchdog.unref();
}
process.on('SIGTERM', () => { void shutdownAndExit(0); });
process.on('SIGINT', () => { void shutdownAndExit(0); });
process.on('SIGHUP', () => { void shutdownAndExit(0); });
process.on('exit', () => { reapBrowserProcess(); });

function stripZone(address) {
  const idx = address.indexOf('%');
  return (idx >= 0 ? address.slice(0, idx) : address).trim().toLowerCase();
}

function inCidr4(address, prefix) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const value = parts.reduce((n, x) => (n * 256 + x) >>> 0, 0);
  const baseParts = prefix[0].split('.').map(Number);
  const base = baseParts.reduce((n, x) => (n * 256 + x) >>> 0, 0);
  const mask = prefix[1] === 0 ? 0 : (0xffffffff << (32 - prefix[1])) >>> 0;
  return (value & mask) === (base & mask);
}

function parseIPv6Words(raw) {
  let text = stripZone(raw);
  if (isIP(text) !== 6) return null;
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':');
    const v4Part = text.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const parts = [...left, ...new Array(missing).fill('0'), ...right];
  if (parts.length !== 8) return null;
  const words = parts.map(p => Number.parseInt(p, 16));
  if (words.some(w => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function wordsToIPv4(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isLoopbackAddress(address) {
  const clean = stripZone(address);
  if (isIP(clean) === 4) return inCidr4(clean, ['127.0.0.0', 8]);
  const words = parseIPv6Words(clean);
  if (!words) return false;
  // ::1
  if (words.slice(0, 7).every(w => w === 0) && words[7] === 1) return true;
  // ::ffff:127.0.0.0/104
  if (words.slice(0, 5).every(w => w === 0) && words[5] === 0xffff) {
    return inCidr4(wordsToIPv4(words[6], words[7]), ['127.0.0.0', 8]);
  }
  return false;
}

function privateAddress(address) {
  const clean = stripZone(address);
  if (isIP(clean) === 4) {
    return [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
      ['224.0.0.0', 4], ['240.0.0.0', 4],
    ].some(prefix => inCidr4(clean, prefix));
  }
  const words = parseIPv6Words(clean);
  if (!words) return true;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  // ::/96 (unspecified, ::1, and deprecated IPv4-compatible ::127.0.0.1)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return privateAddress(wordsToIPv4(w6, w7));
  }
  // ::ffff:0:0:0/96 (IPv4-translated / SIIT)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return true;
  // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (w0 === 0x0064 && w1 === 0xff9b && ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 0x0001)) return true;
  // 6to4 2002::/16 (block or reject embedded private IPv4 — treat entire transition prefix as private)
  if (w0 === 0x2002) return true;
  // Teredo 2001::/32
  if (w0 === 0x2001 && w1 === 0x0000) return true;
  // Discard 100::/64
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  // Documentation / Orchid / Benchmarking
  if (w0 === 0x2001 && (w1 === 0x0db8 || w1 === 0x0002 || (w1 & 0xfff0) === 0x0010)) return true;
  // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8
  if ((w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0 || (w0 & 0xff00) === 0xff00) return true;
  return false;
}

function isLoopbackHostName(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function isBlockedInternalTarget(url, host) {
  if (!blockedInternalOrigins.length) return false;
  const defaultPort = (url.protocol === 'https:' || url.protocol === 'wss:') ? '443' : '80';
  const port = url.port || defaultPort;
  return blockedInternalOrigins.some(entry => {
    if (entry.port !== port) return false;
    if (entry.host === host) return true;
    return isLoopbackHostName(entry.host) && isLoopbackHostName(host);
  });
}

/** Names that only exist inside a home or a company. */
const PRIVATE_NAME = /(?:^|\.)(?:local|localhost|localdomain|lan|home|internal|intranet|corp|private|home\.arpa)$/;

async function allowedUrl(urlValue, { allowWs = false } = {}) {
  if (!allowWs && urlValue === 'about:blank') return true;
  const url = new URL(urlValue);
  if (url.username || url.password) return false;
  const isHttp = url.protocol === 'https:' || url.protocol === 'http:';
  const isWs = allowWs && (url.protocol === 'wss:' || url.protocol === 'ws:');
  if (!isHttp && !isWs) return false;
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!host) return false;
  if (isBlockedInternalTarget(url, host)) return false;
  if (isLoopbackHostName(host)) {
    if (!allowLocalhost) return false;
    if (host === '127.0.0.1' || host === '::1') return true;
    const addrs = await lookup(host, { all: true }).catch(() => []);
    return addrs.length > 0 && addrs.every(({ address }) => isLoopbackAddress(address));
  }
  if (!secure && !allowProxyFakeIp) return false;
  if (url.port && ((secure && url.port !== '443') || (!secure && url.port !== '80'))) return false;
  if (isIP(stripZone(host))) {
    const cleanIp = stripZone(host);
    if (allowProxyFakeIp && isIP(cleanIp) === 4 && inCidr4(cleanIp, ['198.18.0.0', 15])) return true;
    return !privateAddress(cleanIp);
  }
  const addresses = await lookup(host, { all: true });
  const allFakeIp = addresses.length > 0 && addresses.every(({ address }) => isIP(address) === 4 && inCidr4(address, ['198.18.0.0', 15]));
  if (allFakeIp) {
    // The address is the proxy's own and says nothing about the host. With https the certificate still has to belong to the name.
    if (allowProxyFakeIp || secure && host.includes('.') && !PRIVATE_NAME.test(host)) return true;
    throw new Error('fakeip DNS answer blocked');
  }
  return addresses.length > 0 && addresses.every(({ address }) => {
    if (allowProxyFakeIp && isIP(address) === 4 && inCidr4(address, ['198.18.0.0', 15])) return true;
    return !privateAddress(address);
  });
}

await context.route('**/*', async route => {
  try {
    if (await allowedUrl(route.request().url())) return route.continue().catch(() => {});
  } catch {}
  return route.abort().catch(() => {});
});

if (typeof context.routeWebSocket === 'function') {
  await context.routeWebSocket(/.*/, async ws => {
    try {
      if (await allowedUrl(ws.url(), { allowWs: true })) {
        ws.connectToServer();
        return;
      }
    } catch {}
    try { ws.close({ code: 1008, reason: 'blocked' }); } catch {}
  });
}

process.stdout.write(JSON.stringify({ ready: true }) + '\n');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

tabs = createTabManager({ context, profile, allowedUrl, maxPages: 8 });
const act = createActor({ tabs, allowedUrl, allowEvaluate });

process.stdin.once('close', () => {
  if (!shuttingDown) setTimeout(() => { void shutdownAndExit(0); }, 1500).unref();
});

for await (const line of input) {
  if (shuttingDown) break;
  if (line.length > 100000) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'request too large' }) + '\n');
    continue;
  }
  try {
    const result = await act(JSON.parse(line));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify(failureReply(error)) + '\n');
  }
}
await shutdownAndExit(0);
