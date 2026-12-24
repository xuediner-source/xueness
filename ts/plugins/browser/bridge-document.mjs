// What the server and the page itself said about the document on show: HTTP status, redirects,
// uncaught errors, and scripts or styles that did not load. Facts only: src/page-outcome.ts
// decides what they mean. desktop/src/iab-document.cjs reports the same for the in-app browser.
const MAX_ITEMS = 5;
const PARTS = new Set(['script', 'stylesheet']);

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const fresh = () => ({ status: 0, statusText: '', redirects: [], errors: [], errorCount: 0, failed: [], failedCount: 0 });

/** Keeps `tab.document` in step with the main frame. A download or a 204 leaves the old document on show. */
export function watchDocument(tab) {
  const { page } = tab;
  let coming = null;
  tab.document = null;
  const mainNavigation = (request) => {
    try { return request.isNavigationRequest() && request.frame() === page.mainFrame(); } catch { return false; }
  };
  const missing = (request, status, reason) => {
    if (!tab.document || !PARTS.has(request.resourceType())) return;
    tab.document.failedCount += 1;
    if (tab.document.failed.length < MAX_ITEMS) tab.document.failed.push({ type: request.resourceType(), url: clip(request.url(), 300), status, ...(reason ? { reason: clip(reason, 80) } : {}) });
  };
  page.on('request', (request) => { if (mainNavigation(request) && !request.redirectedFrom()) coming = fresh(); });
  page.on('response', (response) => {
    const request = response.request(), status = response.status();
    if (!mainNavigation(request)) { if (status >= 400) missing(request, status); return; }
    coming ??= fresh();
    if (status >= 300 && status < 400 && status !== 304) { if (coming.redirects.length < MAX_ITEMS) coming.redirects.push(clip(response.url(), 300)); return; }
    coming.status = status;
    coming.statusText = clip(response.statusText(), 80);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    if (!mainNavigation(request) && !/ABORTED/i.test(reason)) missing(request, 0, reason);
  });
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    if (/^about:/i.test(frame.url())) tab.document = null;
    // Without a request of its own this is a move within the same document (hash, pushState).
    else if (coming) tab.document = coming;
    else return;
    coming = null;
  });
  page.on('pageerror', (error) => {
    if (!tab.document) return;
    tab.document.errorCount += 1;
    if (tab.document.errors.length < MAX_ITEMS) tab.document.errors.push(clip(error?.message || error, 300));
  });
}
