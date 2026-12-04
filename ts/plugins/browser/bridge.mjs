// Trusted browser worker. It evaluates no model-provided JavaScript and keeps
// one Playwright page alive for the lifetime of this JSON-lines process.
import { createInterface } from 'node:readline';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createActor, failureReply } from './bridge-page.mjs';

const driver = process.env.XUENESS_DESKTOP_PLAYWRIGHT
  ? pathToFileURL(process.env.XUENESS_DESKTOP_PLAYWRIGHT)
  : new URL('../../../webapp/node_modules/playwright/index.mjs', import.meta.url);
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
const profile = resolve(process.argv[2]);
await mkdir(profile, { recursive: true, mode: 0o700 });
let context;
try { context = await chromium.launchPersistentContext(profile, {
  headless: true, viewport: { width: 1280, height: 800 }, executablePath,
}); }
catch { process.stdout.write(JSON.stringify({ ready: false, reason: 'launch_failed' }) + '\n'); process.exit(1); }
// Discard restored pages: restarting the broker must never navigate saved URLs.
for (const restored of context.pages()) await restored.close();
context.on('page', opened => {
  // Popups are not independently authorized tabs.
  opened.on('popup', popup => { void popup.close(); });
});

// Snapshot caps, ref and target helpers live in bridge-page.mjs (kept equal to snapshot.ts).

function inCidr4(address, prefix) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const value = parts.reduce((n, x) => (n * 256 + x) >>> 0, 0);
  const baseParts = prefix[0].split('.').map(Number);
  const base = baseParts.reduce((n, x) => (n * 256 + x) >>> 0, 0);
  const mask = prefix[1] === 0 ? 0 : (0xffffffff << (32 - prefix[1])) >>> 0;
  return (value & mask) === (base & mask);
}

function privateAddress(address) {
  if (isIP(address) === 4) {
    return [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
      ['224.0.0.0', 4], ['240.0.0.0', 4],
    ].some(prefix => inCidr4(address, prefix));
  }
  const value = address.toLowerCase();
  if (value.startsWith('::ffff:')) {
    const v4 = value.slice(7);
    return isIP(v4) !== 4 || privateAddress(v4);
  }
  // Conservative IPv6 deny list: unspecified, loopback, ULA, link-local,
  // multicast and documentation ranges are not public web destinations.
  return value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd') ||
    /^fe[89ab]/.test(value) || value.startsWith('ff') || value.startsWith('2001:db8:');
}

async function publicHttps(urlValue) {
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const addresses = await lookup(url.hostname, { all: true });
  // A proxy in FakeIP mode answers every name from 198.18.0.0/15. Still refused,
  // but named, so the person learns why instead of seeing a generic failure.
  if (addresses.length > 0 && addresses.every(({ address }) => isIP(address) === 4 && inCidr4(address, ['198.18.0.0', 15]))) throw new Error('fakeip DNS answer blocked');
  return addresses.length > 0 && addresses.every(({ address }) => !privateAddress(address));
}

// This is best-effort application filtering, not an OS network sandbox. Every
// top-level and subresource request is checked, but DNS rebinding remains a
// platform/network boundary concern.
await context.route('**/*', async route => {
  try {
    if (await publicHttps(route.request().url())) return route.continue();
  } catch {}
  return route.abort();
});

process.stdout.write(JSON.stringify({ ready: true }) + '\n');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

const act = createActor({ context, publicHttps });

for await (const line of input) {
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
await context.close();
