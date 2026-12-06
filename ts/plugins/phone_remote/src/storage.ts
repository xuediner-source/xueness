/** Hardened private file I/O under `<state>/phone-remote/`, reusing `@xueness/sessions` primitives. */
import { closeSync, fsyncSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  exists, fsyncDirectory, isLink, mkstemp, protectPrivateDirectory, protectPrivateFile, readRegularBytes,
  replaceFile, rotateJournalBackup, writeAll,
} from "@xueness/sessions";

/** Ensure `<stateDir>/<...subpaths>` exists as real, owner-protected directories (refusing symlinks). */
export function ensurePrivateDir(stateDir: string, ...subpaths: string[]): string {
  if (isLink(stateDir)) throw new Error("refusing symbolic link state directory");
  mkdirSync(stateDir, { recursive: true });
  let current = stateDir;
  for (const part of subpaths) {
    current = join(current, part);
    if (isLink(current)) throw new Error(`refusing symbolic link directory: ${part}`);
    mkdirSync(current, { recursive: true, mode: 0o700 });
    protectPrivateDirectory(current);
  }
  return current;
}

/** Read a regular non-symlink UTF-8 file up to `maxBytes`, or null if missing/unreadable/oversized. */
export function readPrivateText(path: string, maxBytes = 256 * 1024): string | null {
  if (isLink(dirname(path)) || isLink(path)) return null;
  try {
    const raw = readRegularBytes(path);
    if (raw.length > maxBytes) return null;
    return raw.toString("utf8");
  } catch {
    return null;
  }
}

/** Atomically write an owner-only file using `mkstemp`, DACL/0600 protection, `fsync` and `replaceFile`. */
export function writePrivateFile(dir: string, name: string, content: string, options: { backup?: boolean } = {}): void {
  const target = join(dir, name);
  if (isLink(dir) || isLink(target)) throw new Error(`refusing symbolic link path: ${name}`);
  const temp = mkstemp(dir, ".phone-remote-");
  try {
    try {
      protectPrivateFile(temp.fd);
      writeAll(temp.fd, Buffer.from(content, "utf8"));
      fsyncSync(temp.fd);
    } finally {
      closeSync(temp.fd);
    }
    if (options.backup && exists(target)) rotateJournalBackup(target);
    replaceFile(temp.path, target);
  } finally {
    if (exists(temp.path)) {
      try { unlinkSync(temp.path); } catch { /* best-effort */ }
    }
  }
  fsyncDirectory(dir);
}
