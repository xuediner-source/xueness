/**
 * Small files of the data folder that a crash, a full disk or a hand edit can leave unreadable.
 *
 * `guardedRead` returns what `read` makes of a file. Content that `read` refuses is never overwritten: the file is
 * moved aside under a name of its own, the last content that could be read takes its place, and without such a copy
 * the owner starts from its defaults. Each of these events is noted in `<state>/state-repairs.json` until a person has
 * seen it. A link, or a file that cannot be opened at all, is left alone and the refusal goes on to the caller.
 */
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDict } from "@xueness/contracts";
import { exists, isLink, mkstemp, protectPrivateFile, replaceFile, writeAll } from "./journal-fs.ts";
import { sleepSync } from "./sync-locks.ts";

/** `restored`: the last good copy is back. `reset`: the owner starts from its defaults. `unreadable`: left where it is. */
export type RepairOutcome = "restored" | "reset" | "unreadable";
export interface StateRepair {
  id: string;
  /** Relative to the data folder, with forward slashes. */
  file: string;
  at: string;
  outcome: RepairOutcome;
  /** When the copy that is back was written. */
  copyFrom: string | null;
  /** The damaged file's new name beside the old one. */
  keptAs: string | null;
}
export interface GuardOptions {
  /** Keep a copy of the last content that could be read; off for one conversation's messages. */
  copy?: boolean;
}

const REPAIRS_FILE = "state-repairs.json", MAX_REPAIRS = 30, MAX_REPAIRS_BYTES = 262_144;
const SETTLE_MS = 120, LARGE_BYTES = 65_536, COPY_PAUSE_MS = 5_000, MAX_KEPT = 10, MAX_KNOWN = 4096;
const copied = new Map<string, { stamp: string; at: number }>();
type Noted = StateRepair & { seen: boolean; stamp: string | null };

function look(path: string): { stamp: string; size: number } | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return stat.isFile() ? { stamp: `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`, size: Number(stat.size) } : null;
  } catch { return null; }
}

/** The content is at fault, not the disk: system errors carry an errno code. */
function isDamage(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return !(typeof code === "string" && /^(?:E[A-Z0-9]+|ERRNO_\d+)$/u.test(code));
}

function place(bytes: Uint8Array, target: string): void {
  const temporary = mkstemp(dirname(target), ".guard-");
  let open = true;
  try {
    protectPrivateFile(temporary.fd); writeAll(temporary.fd, bytes); fsyncSync(temporary.fd); closeSync(temporary.fd); open = false;
    replaceFile(temporary.path, target);
  } finally {
    if (open) closeSync(temporary.fd);
    try { if (exists(temporary.path)) unlinkSync(temporary.path); } catch { /* The first error counts. */ }
  }
}

function sameContent(path: string, bytes: Buffer): boolean {
  try { return !isLink(path) && lstatSync(path).size === bytes.length && readFileSync(path).equals(bytes); } catch { return false; }
}

/** The content just read becomes the copy; a large file that changes all the time is copied now and then. */
function remember(path: string, seen: { stamp: string; size: number }): void {
  const last = copied.get(path);
  if (last?.stamp === seen.stamp || last && seen.size > LARGE_BYTES && Date.now() - last.at < COPY_PAUSE_MS) return;
  try {
    const bytes = readFileSync(path);
    if (look(path)?.stamp !== seen.stamp) return;
    if (!sameContent(path + ".bak", bytes)) place(bytes, path + ".bak");
    if (copied.size >= MAX_KNOWN) copied.clear();
    copied.set(path, { stamp: seen.stamp, at: Date.now() });
  } catch { /* A copy is a courtesy: reading goes on without one. */ }
}

/** What was removed for good must not live on in the copy; the next read makes a new one. */
export function dropCopy(stateDir: string, file: string): void {
  const path = join(stateDir, ...file.split("/"));
  copied.delete(path);
  try { if (!isLink(path + ".bak")) unlinkSync(path + ".bak"); } catch { /* There was none. */ }
}
/** Text of a settings file as an editor may have saved it: with a byte order mark in front. */
export function settingsText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Moves the damaged file beside itself and drops the oldest of many. */
function setAside(path: string): string {
  const now = new Date(), stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), "-", now.getHours(), now.getMinutes(), now.getSeconds()].map((part) => String(part).padStart(part === "-" ? 1 : 2, "0")).join("");
  const kept = `${path}.damaged-${stamp}-${randomBytes(2).toString("hex")}`, prefix = `${basename(path)}.damaged-`;
  renameSync(path, kept);
  try {
    const older = readdirSync(dirname(path)).filter((name) => name.startsWith(prefix)).sort();
    for (const name of older.slice(0, Math.max(0, older.length - MAX_KEPT))) unlinkSync(join(dirname(path), name));
  } catch { /* Tidying up never stands in the way. */ }
  return basename(kept);
}

function readNoted(stateDir: string): Noted[] {
  try {
    const path = join(stateDir, REPAIRS_FILE);
    if (isLink(path) || lstatSync(path).size > MAX_REPAIRS_BYTES) return [];
    const stored: unknown = JSON.parse(readFileSync(path, "utf8")), rows = isDict(stored) ? stored.repairs : null;
    return Array.isArray(rows) ? rows.filter((row): row is Noted => isDict(row) && typeof row.id === "string" && typeof row.file === "string" && typeof row.at === "string"
      && ["restored", "reset", "unreadable"].includes(String(row.outcome))) : [];
  } catch { return []; }
}
function saveNoted(stateDir: string, rows: readonly Noted[]): void {
  try { place(Buffer.from(JSON.stringify({ schema: 1, repairs: rows.slice(-MAX_REPAIRS) }, null, 2) + "\n"), join(stateDir, REPAIRS_FILE)); }
  catch { /* The repair itself is done; only the note is missing. */ }
}
function note(stateDir: string, repair: Omit<Noted, "id" | "at" | "seen">): void {
  saveNoted(stateDir, [...readNoted(stateDir), { id: randomBytes(8).toString("hex"), at: new Date().toISOString(), seen: false, ...repair }]);
}

/** What happened to damaged files and has not been seen yet, oldest first. */
export function stateRepairs(stateDir: string): StateRepair[] {
  return readNoted(stateDir).filter((row) => row.seen !== true)
    .map(({ id, file, at, outcome, copyFrom, keptAs }) => ({ id, file, at, outcome, copyFrom: copyFrom ?? null, keptAs: keptAs ?? null }));
}
/** Marks notes as seen; returns what is left. */
export function seenStateRepairs(stateDir: string, ids: readonly string[]): StateRepair[] {
  const rows = readNoted(stateDir);
  if (rows.some((row) => !row.seen && ids.includes(row.id))) saveNoted(stateDir, rows.map((row) => ids.includes(row.id) ? { ...row, seen: true } : row));
  return stateRepairs(stateDir);
}

/** A file that stays where it is although nothing can be made of it (a model with its key, a hook): said once for this content. */
export function noteUnreadable(stateDir: string, file: string): void {
  const path = join(stateDir, ...file.split("/")), found = look(path);
  if (!found || isLink(path)) return;
  try { readFileSync(path); } catch { return; }
  if (!readNoted(stateDir).some((row) => row.file === file && row.stamp === found.stamp)) note(stateDir, { file, outcome: "unreadable", copyFrom: null, keptAs: null, stamp: found.stamp });
}

/** `read` answers with the owner's defaults when the file is absent, and throws when it cannot make anything of the content. */
export function guardedRead<T>(stateDir: string, file: string, read: () => T, options: GuardOptions = {}): T {
  const path = join(stateDir, ...file.split("/")), copy = options.copy !== false;
  let found = look(path);
  const attempt = (): { value: T } | { error: unknown } => {
    try { const value = read(); if (copy && found) remember(path, found); return { value }; }
    catch (error) { return { error }; }
  };
  let result = attempt();
  if ("value" in result) return result.value;
  if (!found || !isDamage(result.error) || isLink(path)) throw result.error;
  // Another program may be in the middle of writing it.
  sleepSync(SETTLE_MS);
  found = look(path); result = attempt();
  if ("value" in result) return result.value;
  if (!found || !isDamage(result.error) || isLink(path)) throw result.error;

  let keptAs: string;
  try { keptAs = setAside(path); } catch { throw result.error; }
  let copyFrom: string | null = null;
  if (copy) {
    try {
      const backup = look(path + ".bak");
      if (backup) { place(readFileSync(path + ".bak"), path); copyFrom = new Date(lstatSync(path + ".bak").mtimeMs).toISOString(); }
    } catch { copyFrom = null; }
  }
  found = look(path); result = attempt();
  if ("error" in result && copyFrom !== null && isDamage(result.error)) {
    // The copy is no better: start from the defaults.
    try { unlinkSync(path); } catch { /* read decides */ }
    copyFrom = null; found = null; result = attempt();
  }
  note(stateDir, { file, outcome: copyFrom === null ? "reset" : "restored", copyFrom, keptAs, stamp: null });
  if ("error" in result) throw result.error;
  return result.value;
}
