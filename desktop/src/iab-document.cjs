'use strict';
// The in-app browser's account of the document on show, from raw DevTools events. It has the same fields as
// ts/plugins/browser/bridge-document.mjs, so the browser tools judge both browsers alike.
const { clip } = require('./iab-shared.cjs');

const MAX_ITEMS = 5;
const MAX_COMING = 32;
const fresh = () => ({ status: 0, statusText: '', redirects: [], errors: [], errorCount: 0, failed: [], failedCount: 0 });

function missing(tab, type, url, status, reason) {
  if (!tab.document || (type !== 'Script' && type !== 'Stylesheet')) return;
  tab.document.failedCount += 1;
  if (tab.document.failed.length < MAX_ITEMS) tab.document.failed.push({ type: type.toLowerCase(), url: clip(url, 300), status, ...(reason ? { reason: clip(reason, 80) } : {}) });
}

/** One DevTools event; `known` is the pending request it belongs to, if any. */
function noteDocumentEvent(tab, method, params, known) {
  const coming = tab.comingDocuments ??= new Map();
  if (method === 'Network.requestWillBeSent' && params.type === 'Document' && typeof params.requestId === 'string') {
    if (!coming.has(params.requestId)) coming.set(params.requestId, fresh());
    if (coming.size > MAX_COMING) coming.delete(coming.keys().next().value);
    const redirects = coming.get(params.requestId)?.redirects;
    if (params.redirectResponse && redirects && redirects.length < MAX_ITEMS) redirects.push(clip(String(params.redirectResponse.url || ''), 300));
  } else if (method === 'Network.responseReceived') {
    const status = Number(params.response?.status) || 0;
    const record = params.type === 'Document' ? coming.get(params.requestId) : undefined;
    if (record) { record.status = status; record.statusText = clip(String(params.response?.statusText || ''), 80); }
    else if (status >= 400) missing(tab, String(params.type || ''), String(params.response?.url || ''), status);
  } else if (method === 'Network.loadingFailed') {
    if (!params.canceled && !/ABORTED/i.test(String(params.errorText || ''))) missing(tab, String(params.type || ''), known?.url || '', 0, params.errorText);
  } else if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
    // The loader id of a new document is the id of the request that brought it.
    const url = String(params.frame.url || '');
    tab.document = /^about:/i.test(url) ? null : coming.get(params.frame.loaderId) ?? fresh();
    coming.clear();
  } else if (method === 'Runtime.exceptionThrown' && tab.document) {
    const detail = params.exceptionDetails || {};
    tab.document.errorCount += 1;
    if (tab.document.errors.length < MAX_ITEMS) tab.document.errors.push(clip(String(detail.exception?.description || detail.text || 'Uncaught exception').split('\n')[0], 300));
  }
}

module.exports = { noteDocumentEvent };
