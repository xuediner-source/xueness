'use strict';
const { timingSafeEqual } = require('node:crypto');
const { join, resolve } = require('node:path');
const { MAX_BODY_BYTES, SPECIAL_KEYS, MODIFIER_BITS, IabError, clip } = require('./iab-shared.cjs');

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

module.exports = { normalizeBounds, clampBoundsToWindow, parseModifiers, parseKeyChord, safeTokenEqual, readJsonBody, sendJson, navCanGoBack, navCanGoForward, navGoBack, navGoForward, formatCdpArgs, consoleLevelFromNumber, withTimeout, sleepAbortable, isStaleContextError };
