const { URL } = require('node:url');

function isOwnedUrl(value, origin) {
  try { const url = new URL(value); return url.origin === origin && !url.username && !url.password; }
  catch { return false; }
}
const LOOPBACK_SUBFRAME_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
function isLoopbackSubframeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:'
      && LOOPBACK_SUBFRAME_HOSTS.has(url.hostname)
      && Boolean(url.port)
      && !url.username && !url.password;
  } catch { return false; }
}
function isAllowedSubframeUrl(value) {
  if (value === 'about:blank' || value === 'about:srcdoc') return true;
  if (isLoopbackSubframeUrl(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}
/** The window's own PDF view: first the document, which the page itself made (`blob:` of this origin), then the viewer that is part of the program. */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';
function isPdfSubframeUrl(value, origin) {
  return typeof value === 'string' && Boolean(origin) && (value.startsWith(`blob:${origin}/`) || value.startsWith(PDF_VIEWER));
}
function isExternalUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
}
function readyOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid backend address');
  return url.origin;
}

function canWriteClipboard({ webContents, ownerContents, permission, origin, requestingUrl, isMainFrame }) {
  return webContents === ownerContents && permission === 'clipboard-sanitized-write'
    && (isMainFrame === true ? isOwnedUrl(requestingUrl, origin) : isLoopbackSubframeUrl(requestingUrl));
}

const DEFAULT_DESKTOP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*",
  "frame-src 'self' http://127.0.0.1:* http://localhost:* https: blob: data:",
  "worker-src 'self' blob:",
  "object-src 'self' data: blob:",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** The small windows of the app itself: the tray menu and the talk bar. */
const TALK_PAGE = '/api/desktop/talk', POPUP_PAGES = new Set(['/api/desktop/tray', TALK_PAGE]);
function isPopupUrl(value, origin) {
  if (!isOwnedUrl(value, origin)) return false;
  try { return POPUP_PAGES.has(new URL(value).pathname); }
  catch { return false; }
}

function isVisualizationSubframeUrl(value, origin) {
  if (!isOwnedUrl(value, origin)) return false;
  try { return new URL(value).pathname === '/api/visualizations'; }
  catch { return false; }
}

function shouldAttachDesktopToken(details, { ownerWebContentsId, origin }) {
  if (!details || !isOwnedUrl(details.url, origin)) return false;
  const initiator = typeof details.initiator === 'string' ? details.initiator : '';
  const frame = details.frame || null;
  if (details.resourceType === 'subFrame') {
    return typeof ownerWebContentsId === 'number'
      && details.webContentsId === ownerWebContentsId
      && isVisualizationSubframeUrl(details.url, origin)
      && initiator === origin
      && Boolean(frame?.parent)
      && !frame.parent.parent
      && isOwnedUrl(frame.parent.url, origin);
  }
  if (initiator && initiator !== 'null' && initiator !== origin) return false;
  if (frame && frame.parent !== null && frame.parent !== undefined) return false;

  if (typeof ownerWebContentsId === 'number' && details.webContentsId === ownerWebContentsId) {
    if (details.resourceType === 'mainFrame') return true;
    if (frame && frame.url) return isOwnedUrl(frame.url, origin);
    return !initiator || initiator === origin;
  }

  // Allow only top-level requests belonging to the app's own small windows.
  if (details.resourceType === 'mainFrame' && isPopupUrl(details.url, origin)) return true;
  if (frame && isPopupUrl(frame.url, origin)) return true;
  return false;
}

function hasHeaderCaseInsensitive(headers, target) {
  const lower = target.toLowerCase();
  return Object.keys(headers).some(key => key.toLowerCase() === lower);
}

function applyResponseSecurityHeaders(responseHeaders, { url, origin, resourceType } = {}) {
  if (!isOwnedUrl(url, origin)) return responseHeaders;
  const headers = { ...(responseHeaders || {}) };
  if (!hasHeaderCaseInsensitive(headers, 'X-Content-Type-Options')) {
    headers['X-Content-Type-Options'] = ['nosniff'];
  }
  if (!hasHeaderCaseInsensitive(headers, 'Referrer-Policy')) {
    headers['Referrer-Policy'] = ['no-referrer'];
  }
  if (resourceType === 'mainFrame' || resourceType === 'subFrame') {
    if (!hasHeaderCaseInsensitive(headers, 'X-Frame-Options')) {
      headers['X-Frame-Options'] = ['SAMEORIGIN'];
    }
    if (!hasHeaderCaseInsensitive(headers, 'Content-Security-Policy')) {
      headers['Content-Security-Policy'] = [DEFAULT_DESKTOP_CSP];
    }
  }
  return headers;
}

/** Live voice: sound only, never a camera, and only for the workbench's own page and the talk bar. It asks the person's button first. */
function canListen({ webContents, ownerContents, talkContents = null, permission, origin, requestingUrl, isMainFrame, kinds }) {
  const mine = webContents === ownerContents && isOwnedUrl(requestingUrl, origin) || talkContents !== null && webContents === talkContents && isOwnedUrl(requestingUrl, origin);
  return permission === 'media' && mine && isMainFrame === true
    && Array.isArray(kinds) && kinds.length > 0 && kinds.every(kind => kind === 'audio');
}

function installPermissionPolicy(session, ownerContents, origin, talk = () => null) {
  session.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
    const asked = { webContents, ownerContents, talkContents: talk(), permission, origin, requestingUrl: details?.requestingUrl, isMainFrame: details?.isMainFrame };
    callback(canWriteClipboard(asked) || canListen({ ...asked, kinds: details?.mediaTypes }));
  });
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details = {}) => {
    const asked = { webContents, ownerContents, talkContents: talk(), permission, origin, requestingUrl: details?.requestingUrl || requestingOrigin, isMainFrame: details?.isMainFrame };
    return canListen({ ...asked, kinds: [details?.mediaType] }) || canWriteClipboard({ webContents, ownerContents, permission, origin,
      requestingUrl: details?.requestingUrl || requestingOrigin, isMainFrame: details?.isMainFrame });
  });
}

module.exports = {
  isOwnedUrl,
  isLoopbackSubframeUrl,
  isAllowedSubframeUrl,
  isPdfSubframeUrl,
  isExternalUrl,
  readyOrigin,
  canWriteClipboard,
  canListen,
  shouldAttachDesktopToken,
  applyResponseSecurityHeaders,
  DEFAULT_DESKTOP_CSP,
  installPermissionPolicy,
};
