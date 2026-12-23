/**
 * Append-only, hash-chained revisions next to the JSON snapshot
 * (`sessions/history.py`, schema `xueness.session-history.v1`).
 *
 * Every saved revision appends one line to `<sid>.history.jsonl`:
 * `{schema, seq, sessionId, timestamp, parentHash, stateHash, reset,
 * operations, recordHash}`. `stateHash` is the digest of the session without
 * `history_revision` / `history_hash`; `recordHash` signs the rest of the
 * line; `parentHash` links the chain. A missing publication (the snapshot
 * moved on without a line) is repaired with a `reset` record holding the
 * whole state, and only a torn final line is ignored.
 *
 * A reply that is still being written is not a revision: `streaming` while it
 * streams and `tool_activity` stay out of the log (they changed five times a
 * second, and each line repeated the whole text so far). The snapshot has them
 * for a restart; the finished or interrupted reply is logged like any state.
 *
 * The format, digests and validation match Python, so either backend can
 * extend a log the other wrote. Python orders `delete` operations by hash;
 * this port uses key order (equivalent on replay).
 */
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, ftruncateSync, fsyncSync, lstatSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  isDict, isPyIntValue, pyDecodeUtf8, pyDeepCopy, pyDictGet, pyEncodeUtf8, pyEquals, PyJsonDecodeError, pyJsonDumps, pyJsonLoads,
  PyAttributeError, pyTypeName, PyUnicodeDecodeError, pyUtcNow, PyValueError, setOwn,
} from "@xueness/contracts";
import { apply, compareInts, difference, digest, getItem, normalizeInt, type HistoryOperation } from "./history-ops.ts";
import { exists, fsyncDirectory, isLink, protectPrivateFile, readAll, replaceFile, writeAll } from "./journal-fs.ts";

export const SCHEMA = "xueness.session-history.v1";
export const MAX_LINE_BYTES = 32 * 1024 * 1024;
export const META: ReadonlySet<string> = new Set(["history_revision", "history_hash"]);
const MAX_CACHE_ENTRIES = 64;

export type HistoryRecord = Record<string, unknown> & { seq: number | bigint; recordHash: string; stateHash: string };

export interface HistoryRecordHeader {
  seq: number | bigint;
  recordHash: string;
  stateHash: string;
  reset: boolean;
  offset: number;
  length: number;
}

/** What history needs from the store: id validation and the journal directory. */
export interface HistoryHost {
  readonly directory: string;
  pathFor(sid: string): string;
}

export interface HistoryToken {
  path: string;
  row: Record<string, unknown>;
  value: Record<string, unknown>;
  headers: HistoryRecordHeader[];
  goodSize: number;
  quarantineBeforeCommit?: boolean;
}

export interface HeadSnapshot {
  state: unknown;
  last: HistoryRecordHeader | null;
  headers: HistoryRecordHeader[];
  size: number;
}

interface Snapshot {
  state: unknown;
  records: HistoryRecord[];
  size: number;
}

const HEAD_CACHE = new Map<string, HeadSnapshot & { signature: string | null }>();
const listeners = new Set<() => void>();

function setHeadCache(path: string, entry: HeadSnapshot & { signature: string | null }): void {
  HEAD_CACHE.delete(path);
  while (HEAD_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = HEAD_CACHE.keys().next().value;
    if (oldest === undefined) break;
    HEAD_CACHE.delete(oldest);
  }
  HEAD_CACHE.set(path, entry);
}

const inProgress = (key: string, value: unknown): boolean => key === "tool_activity" || key === "streaming" && isDict(value) && value.status === "streaming";

/** The session without history metadata and without the reply in progress (`content`). */
export function content(session: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(session)) if (!META.has(key) && !inProgress(key, session[key])) setOwn(out, key, session[key]);
  return out;
}

/** Is `hash` this snapshot's state? Also accepts logs written while the reply in progress still counted as state. */
export function matchesStateHash(session: Record<string, unknown>, hash: unknown): boolean {
  if (digest(content(session)) === hash) return true;
  const all: Record<string, unknown> = {};
  for (const key of Object.keys(session)) if (!META.has(key)) setOwn(all, key, session[key]);
  return digest(all) === hash;
}

/** `_path`: `<directory>/<sid>.history.jsonl`, refusing links. */
export function historyPath(host: HistoryHost, sid: string): string {
  host.pathFor(sid);
  const path = join(host.directory, sid + ".history.jsonl");
  if (isLink(path)) throw new PyValueError("session history is a symbolic link or reparse point");
  return path;
}

function rowItems(row: unknown): Record<string, unknown> {
  if (!isDict(row)) throw new PyAttributeError(`'${pyTypeName(row)}' object has no attribute 'items'`);
  return row;
}

function isHistoryCorruption(error: unknown): boolean {
  if (error instanceof PyJsonDecodeError || error instanceof PyUnicodeDecodeError || error instanceof PyAttributeError) return true;
  if (error instanceof PyValueError) {
    return error.message === "session history chain is invalid"
      || error.message === "session history state is invalid"
      || error.message === "session history record is too large";
  }
  return false;
}

/** Move a corrupt regular history log aside so a valid `.json` journal can rebase cleanly. */
export function quarantineCorruptHistory(path: string): string | null {
  HEAD_CACHE.delete(path);
  if (!exists(path) || isLink(path)) return null;
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink() || !info.isFile()) return null;
  } catch {
    return null;
  }
  const quarantine = `${path}.corrupt-${Date.now()}-${randomBytes(4).toString("hex")}`;
  replaceFile(path, quarantine);
  fsyncDirectory(dirname(path));
  return quarantine;
}

function toHeader(row: HistoryRecord, offset: number, length: number): HistoryRecordHeader {
  return { offset, length, seq: row.seq, recordHash: row.recordHash, stateHash: row.stateHash, reset: row.reset === true };
}

function scanInternal(path: string, keepRecords: boolean): { state: unknown; records: HistoryRecord[]; headers: HistoryRecordHeader[]; size: number } {
  let state: unknown = {};
  const records: HistoryRecord[] = [];
  const headers: HistoryRecordHeader[] = [];
  let size = 0;
  if (!exists(path)) return { state, records, headers, size };
  if (!(constants.O_NOFOLLOW ?? 0) && isLink(path)) throw new PyValueError("session history is a symbolic link or reparse point");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let data: Buffer;
  try {
    if (!fstatSync(fd).isFile()) throw new PyValueError("session history is not a regular file");
    data = readAll(fd);
  } finally {
    closeSync(fd);
  }
  let offset = 0;
  while (offset < data.length) {
    const newline = data.indexOf(0x0a, offset);
    if (newline < 0) break; // only a torn final publication may be repaired
    const raw = data.subarray(offset, newline + 1);
    if (raw.length > MAX_LINE_BYTES) throw new PyValueError("session history record is too large");
    const row = rowItems(pyJsonLoads(pyDecodeUtf8(raw), { lossless: true }));
    const previous = headers.length ? headers[headers.length - 1]! : null;
    const unsigned: Record<string, unknown> = {};
    for (const key of Object.keys(row)) if (key !== "recordHash") setOwn(unsigned, key, row[key]);
    const seq = pyDictGet(row, "seq");
    if (!pyEquals(pyDictGet(row, "schema"), SCHEMA) || !isPyIntValue(seq) || compareInts(seq, 1) < 0
      || !pyEquals(pyDictGet(row, "recordHash"), digest(unsigned))
      || !pyEquals(pyDictGet(row, "parentHash"), previous ? previous.recordHash : "")
      || (previous !== null && compareInts(seq, previous.seq) <= 0)) {
      throw new PyValueError("session history chain is invalid");
    }
    state = apply(state, getItem(row, "operations"));
    if (digest(state) !== getItem(row, "stateHash")) throw new PyValueError("session history state is invalid");
    const typed = row as HistoryRecord;
    headers.push(toHeader(typed, offset, raw.length));
    if (keepRecords) records.push(typed);
    size += raw.length;
    offset = newline + 1;
  }
  return { state, records, headers, size };
}

/** `_scan`: replay and validate every complete line. */
export function scan(path: string): Snapshot {
  const { state, records, size } = scanInternal(path, true);
  return { state, records, size };
}

/** `_signature`: size, mtime, ctime and inode, or null when missing. */
function signature(path: string): string | null {
  if (!exists(path)) return null;
  const info = statSync(path, { bigint: true });
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`;
}

/** Lightweight cached replay keeping only current state and record headers (no historical operations). */
export function currentHead(path: string): HeadSnapshot {
  const stamp = signature(path);
  const cached = HEAD_CACHE.get(path);
  if (cached && cached.signature === stamp) {
    setHeadCache(path, cached);
    return cached;
  }
  const { state, headers, size } = scanInternal(path, false);
  const snapshot: HeadSnapshot = { state, last: headers.length ? headers[headers.length - 1]! : null, headers, size };
  setHeadCache(path, { ...snapshot, signature: stamp });
  return snapshot;
}

/** `_current`: full replay without retaining full historical record arrays in RAM. */
export function current(path: string): Snapshot {
  return scan(path);
}

/** Read only the requested range of a verified chain under the journal lock.
 * A changed file signature forces currentHead to replay and validate the chain. */
export function readHistoryRange(path: string, cursor: number | bigint, limit: number) {
  const { headers, last } = currentHead(path);
  let lo = 0, hi = headers.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (compareInts(headers[mid]!.seq, cursor) <= 0) lo = mid + 1;
    else hi = mid;
  }
  const head = last?.seq ?? 0;
  const selected: HistoryRecord[] = [];
  if (lo === headers.length) return { head, selected };
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile() || isLink(path)) throw new PyValueError("session history is not a regular file");
    for (const header of headers.slice(lo, lo + limit)) {
      const raw = Buffer.allocUnsafe(header.length);
      let n = 0;
      while (n < raw.length) {
        const count = readSync(fd, raw, n, raw.length - n, header.offset + n);
        if (!count) throw new PyValueError("session history chain is invalid");
        n += count;
      }
      const row = rowItems(pyJsonLoads(pyDecodeUtf8(raw), { lossless: true }));
      const { recordHash, ...unsigned } = row;
      if (recordHash !== header.recordHash || digest(unsigned) !== recordHash) throw new PyValueError("session history chain is invalid");
      selected.push(row as HistoryRecord);
    }
    if (signature(path) !== HEAD_CACHE.get(path)?.signature) throw new PyValueError("session history changed during read");
    return { head, selected };
  } finally { closeSync(fd); }
}

function encodeRow(row: Record<string, unknown>): string {
  return pyJsonDumps(row, { separators: [",", ":"] });
}

/**
 * `prepare`: stage the next revision before the snapshot is published. The
 * caller holds the journal lock. Returns null when nothing changed.
 */
export function prepare(host: HistoryHost, session: Record<string, unknown>, options: { quarantineCorrupt?: boolean } = {}): HistoryToken | null {
  const sid = getItem(session, "id") as string;
  const path = historyPath(host, sid);
  let previous: unknown = {};
  let headers: HistoryRecordHeader[] = [];
  let goodSize = 0;
  let quarantineBeforeCommit = false;
  try {
    const head = currentHead(path);
    previous = head.state;
    headers = head.headers;
    goodSize = head.size;
  } catch (error) {
    if (options.quarantineCorrupt === false || !isHistoryCorruption(error)) throw error;
    quarantineBeforeCommit = true;
  }
  const value = content(session);
  const stateHash = digest(value);
  const last = headers.length ? headers[headers.length - 1]! : null;
  if (last && last.stateHash === stateHash) {
    setOwn(session, "history_revision", last.seq);
    setOwn(session, "history_hash", stateHash);
    return null;
  }
  const raw = Object.hasOwn(session, "history_revision") ? session.history_revision : 0;
  const claimed = isPyIntValue(raw) && compareInts(raw, 0) >= 0 ? raw : 0;
  const lastSeq = last ? last.seq : 0;
  const seq = normalizeInt(BigInt(compareInts(lastSeq, claimed) >= 0 ? lastSeq : claimed) + 1n);
  const reset = !headers.length || compareInts(claimed, lastSeq) !== 0;
  const operations: HistoryOperation[] = reset ? [{ op: "set", path: [], value: pyDeepCopy(value) }] : difference(previous, value);
  const row: Record<string, unknown> = {
    schema: SCHEMA, seq, sessionId: sid, timestamp: pyUtcNow(), parentHash: last ? last.recordHash : "",
    stateHash, reset, operations,
  };
  row.recordHash = digest(row);
  if (pyEncodeUtf8(encodeRow(row)).length + 1 > MAX_LINE_BYTES) throw new PyValueError("session history record is too large");
  setOwn(session, "history_revision", seq);
  setOwn(session, "history_hash", stateHash);
  return { path, row, value: pyDeepCopy(value), headers, goodSize, ...(quarantineBeforeCommit ? { quarantineBeforeCommit: true } : {}) };
}

/** `commit`: append the staged line after the snapshot was published. */
export function commit(token: HistoryToken | null): void {
  if (token === null) return;
  const { path, row, value, headers, goodSize, quarantineBeforeCommit } = token;
  const raw = pyEncodeUtf8(encodeRow(row) + "\n");
  if (raw.length > MAX_LINE_BYTES) throw new PyValueError("session history record is too large");
  if (quarantineBeforeCommit) quarantineCorruptHistory(path);
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!fstatSync(fd).isFile() || isLink(path)) throw new PyValueError("session history is not a regular file");
    protectPrivateFile(fd);
    ftruncateSync(fd, goodSize);
    writeAll(fd, raw, goodSize);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const nextHeader = toHeader(row as HistoryRecord, goodSize, raw.length);
  const nextHeaders = [...headers, nextHeader];
  setHeadCache(path, { state: value, last: nextHeader, headers: nextHeaders, size: goodSize + raw.length, signature: signature(path) });
  for (const listener of [...listeners]) listener();
}

/** Subscribe to history publications in this process (`_CHANGED.notify_all`). */
export function onHistoryChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `wait`: resolve on the next publication or after `timeoutMs`. */
export function waitForHistory(timeoutMs = 250): Promise<void> {
  return new Promise((resolve) => {
    const stop = onHistoryChanged(() => {
      clearTimeout(timer);
      stop();
      resolve();
    });
    const timer = setTimeout(() => {
      stop();
      resolve();
    }, timeoutMs);
  });
}

/** Drop cached replays (tests and external rewrites). */
export function clearHistoryCache(): void {
  HEAD_CACHE.clear();
}
