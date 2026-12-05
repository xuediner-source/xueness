/** Shared private sidecar publication and native locks; never opens a link. */
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { join, normalize } from "node:path";
import { isDict, pyDecodeUtf8, pyEncodeUtf8, pyJsonDumps, pyJsonLoads, PyValueError } from "@xueness/contracts";
import { foldHostPath, fsyncDirectory, isLink, KeyedMutex, mkstemp, protectPrivateDirectory, protectPrivateFile, readRegularBytes, replaceFile, SHARED_NATIVE_LOCKS, writeAll, type FileLockHandle, type FileLockProvider } from "@xueness/sessions";
import { SID, type Row } from "./queue-types.ts";
const threads = new KeyedMutex();
export class Sidecar {
  readonly root: string;
  readonly directory: string;
  readonly privateDirectory: boolean;
  readonly locks: FileLockProvider;
  constructor(root: string, folder: string, privateDirectory = false, locks: FileLockProvider = SHARED_NATIVE_LOCKS) {
    this.root = root; this.directory = join(root, folder); this.privateDirectory = privateDirectory; this.locks = locks;
  }
  path(sid: string): string {
    if (sid !== "create_session" && !SID.test(sid)) throw new PyValueError("invalid session id");
    return join(this.directory, `${sid}.json`);
  }
  checkDirectory(path = this.directory): void {
    if (isLink(path) || existsSync(path) && !lstatSync(path).isDirectory()) throw new PyValueError("message queue path is a reparse point");
  }
  async locked<T>(sid: string, body: () => T | Promise<T>): Promise<T> {
    this.path(sid); this.checkDirectory(this.root);
    const key = foldHostPath(normalize(join(this.directory, sid)));
    const release = await threads.acquire(key);
    let handle: FileLockHandle | undefined;
    let global: FileLockHandle | undefined;
    try {
      if (this.privateDirectory) global = await this.locks.acquire(join(this.root, ".locks"), "session-command-receipts.lock", 8);
      this.checkDirectory(); mkdirSync(this.directory, { mode: 0o700, recursive: true }); this.checkDirectory(); if (this.privateDirectory) protectPrivateDirectory(this.directory);
      const locks = join(this.directory, ".locks"); this.checkDirectory(locks); mkdirSync(locks, { mode: 0o700, recursive: true }); this.checkDirectory(locks); if (this.privateDirectory) protectPrivateDirectory(locks);
      handle = await this.locks.acquire(locks, `${sid}.lock`, 8);
      return await body();
    } finally { if (handle) await handle.release(); if (global) await global.release(); release(); }
  }
  read(sid: string, limit: number): Row | null {
    this.checkDirectory(); const path = this.path(sid);
    if (!existsSync(path)) { if (isLink(path)) throw new PyValueError("invalid message queue file"); return null; }
    const info = lstatSync(path);
    if (info.isSymbolicLink() || !info.isFile()) throw new PyValueError("invalid message queue file");
    if (info.size > limit) throw new PyValueError("message queue file is too large");
    const raw = readRegularBytes(path);
    if (raw.length > limit) throw new PyValueError("message queue file is too large");
    const record = pyJsonLoads(pyDecodeUtf8(raw), { lossless: true });
    if (!isDict(record)) throw new PyValueError("invalid sidecar record");
    return record;
  }
  save(sid: string, record: Row, limit: number, indent?: number): void {
    const path = this.path(sid);
    if (isLink(path) || existsSync(path) && !lstatSync(path).isFile()) throw new PyValueError("invalid message queue file");
    const bytes = pyEncodeUtf8(pyJsonDumps(record, { ensureAscii: false, ...(indent ? { indent } : { separators: [",", ":"] as [string, string] }) }));
    if (bytes.length > limit) throw new PyValueError("message queue is full");
    const temp = mkstemp(this.directory, ".queue-"); let fd: number | null = temp.fd;
    try {
      protectPrivateFile(fd); writeAll(fd, bytes); fsyncSync(fd); closeSync(fd); fd = null;
      replaceFile(temp.path, path); fsyncDirectory(this.directory);
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      try { if (existsSync(temp.path)) unlinkSync(temp.path); } catch { /* Do not mask primary error. */ }
    }
  }
}
