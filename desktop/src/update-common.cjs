'use strict';
const { join } = require('node:path');

const OWNER = 'xuediner-source';
const REPO = 'xueness';
const RELEASES_API = 'https://api.github.com/repos/' + OWNER + '/' + REPO + '/releases/latest';
const REDIRECT_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const AUTO_CHECK_MS = 6 * 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const MAX_DMG_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_CHECKSUMS_BYTES = 64 * 1024;
const MAX_RELEASE_METADATA_BYTES = 1024 * 1024;
const REQUEST_ID = /^[a-f0-9]{32}$/;
const STABLE_VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseStableVersion(value) {
  if (typeof value !== 'string') return null;
  const match = STABLE_VERSION.exec(value);
  if (!match) return null;
  return match.slice(1).map(Number);
}

function compareVersions(left, right) {
  const a = parseStableVersion(left);
  const b = parseStableVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] > b[index]) return 1;
    if (a[index] < b[index]) return -1;
  }
  return 0;
}

function normalizeVersion(value) {
  const parts = parseStableVersion(value);
  return parts ? parts.join('.') : null;
}

function supportsRedirect(url) {
  return url.protocol === 'https:' && REDIRECT_HOSTS.has(url.hostname)
    && !url.username && !url.password && (!url.port || url.port === '443');
}

function nonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function positiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonNegativeFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function responseError(response, operation) {
  return new Error(operation + ' failed (' + response.status + ')');
}

async function cancelResponseBody(response) {
  try { await response?.body?.cancel?.(); } catch {}
}

module.exports = { OWNER, REPO, RELEASES_API, REDIRECT_HOSTS, AUTO_CHECK_MS, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS, MAX_DMG_BYTES, MAX_CHECKSUMS_BYTES, MAX_RELEASE_METADATA_BYTES, REQUEST_ID, STABLE_VERSION, parseStableVersion, compareVersions, normalizeVersion, supportsRedirect, nonNegativeSafeInteger, positiveSafeInteger, nonNegativeFiniteNumber, responseError, cancelResponseBody };
