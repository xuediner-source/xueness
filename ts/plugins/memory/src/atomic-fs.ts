/** Atomic file persistence helpers with non-spinning Windows rename retry. */
import { randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, openSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fsyncDirectory, protectPrivateFile, writeAll } from "@xueness/sessions";

const SHARING_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms: number): void {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

/** Rename over destination, retrying brief Windows sharing errors without CPU spin. */
export function replaceFile(source: string, destination: string): void {
  const deadline = performance.now() + 500;
  let delay = 5;
  for (;;) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !SHARING_CODES.has(code) || performance.now() >= deadline) throw error;
      const remaining = Math.max(1, Math.min(delay, Math.ceil(deadline - performance.now())));
      sleepMs(remaining);
      delay = Math.min(25, delay * 2);
    }
  }
}

/** Write a temp file in target's directory, fsync, rename atomically, and clean up temp on failure. */
export function writeAtomicBytes(
  target: string,
  bytes: Uint8Array,
  prefix = ".tmp-",
  options: { privateFile?: boolean } = {},
): void {
  const dir = dirname(target);
  const tmp = join(dir, `${prefix}${randomBytes(8).toString("hex")}`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  let replaced = false;
  try {
    try {
      if (options.privateFile) protectPrivateFile(fd);
      writeAll(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    replaceFile(tmp, target);
    replaced = true;
    fsyncDirectory(dir);
  } finally {
    if (!replaced) {
      try { unlinkSync(tmp); } catch { /* best-effort temp cleanup on failure */ }
    }
  }
}
