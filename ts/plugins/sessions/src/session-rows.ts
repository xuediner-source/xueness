/**
 * The few fields that lists show of a conversation, kept so that a list does not read every conversation again.
 *
 * The sidebar asks for its lists every few seconds and the composer whenever the project changes. A conversation is
 * several megabytes of JSON, and reading a hundred of them holds this host up for seconds, streaming replies included.
 * A journal is only ever replaced as a whole, so the identity of its file (device, inode, size, times) stands for its
 * content: the same identity means the same row. A conversation that could not be read is never remembered, so the
 * store's own recovery gets its chance each time. Rows also go to a file in the state directory, for the next start.
 */
import { closeSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyDecodeUtf8, pyEncodeUtf8, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { HOST_VERSION } from "@xueness/kernel";
import { cleanupStaleSessionTemps, foldHostPath, isLink, mkstemp, protectPrivateFile, readRegularBytes, replaceFile, writeAll, type SessionStore } from "@xueness/sessions";

type Row = Record<string, any>;
type Kept = { signature: string; variant: string; value: Row };
export interface SessionFile { sid: string; name: string; size: bigint; mtimeNs: bigint; signature: string }

const FOLDER = ".xueness-session-lists", MAX_FILE_BYTES = 32 * 1024 * 1024;
const SAVE_DELAY_MS = 20_000, FORGET_DELAY_MS = 1_000;

function describe(store: SessionStore, name: string): SessionFile | null {
  try {
    const info = lstatSync(join(store.directory, name), { bigint: true });
    if (!info.isFile() || info.isSymbolicLink()) return null;
    return { sid: name.slice(0, -5), name, size: info.size, mtimeNs: info.mtimeNs, signature: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` };
  } catch { return null; }
}

/** Every conversation's file, by id. Links and anything that is no journal are left out. */
export function sessionFiles(store: SessionStore): SessionFile[] {
  if (isLink(store.directory)) return [];
  let names: string[];
  try { names = readdirSync(store.directory); } catch { return []; }
  return names.filter((name) => /^[0-9a-f]{32}\.json$/.test(name)).sort().flatMap((name) => describe(store, name) ?? []);
}
export const newestFirst = (a: SessionFile, b: SessionFile): number =>
  a.mtimeNs > b.mtimeNs ? -1 : a.mtimeNs < b.mtimeNs ? 1 : a.name > b.name ? -1 : a.name < b.name ? 1 : 0;

/** Lets other work of this host run whenever the caller has been busy for a while. */
export function pauses(busyMs = 12): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < busyMs) return;
    await new Promise<void>((resume) => { setImmediate(resume); });
    since = performance.now();
  };
}

export class RowCache {
  readonly name: string;
  readonly #stores = new Map<string, Map<string, Kept>>();
  readonly #reading = new Map<string, Promise<Row | null>>();
  readonly #saves = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  constructor(name: string) { this.name = name; }

  /** The remembered row of exactly this file. `variant` names whatever else the row depends on. */
  known(store: SessionStore, file: SessionFile, variant = ""): Row | undefined {
    const kept = this.#rows(store).get(file.sid);
    return kept?.signature === file.signature && kept.variant === variant ? kept.value : undefined;
  }

  /** The row of this file, made by `make` when it is not known yet. Requests for the same file share one reading. */
  async read(store: SessionStore, file: SessionFile, variant: string, make: () => Promise<Row | null> | Row | null): Promise<Row | null> {
    const known = this.known(store, file, variant);
    if (known) return known;
    const key = JSON.stringify([foldHostPath(store.directory), file.sid, file.signature, variant]), running = this.#reading.get(key);
    if (running) return running;
    const reading = (async () => {
      const value = await make();
      // A save that came in between belongs to another identity.
      if (value && describe(store, file.name)?.signature === file.signature) {
        this.#rows(store).set(file.sid, { signature: file.signature, variant, value });
        this.#saveLater(store, SAVE_DELAY_MS);
      }
      return value;
    })();
    this.#reading.set(key, reading);
    try { return await reading; } finally { this.#reading.delete(key); }
  }

  /** Forgets the conversations that are no longer among `files`, on disk as well. */
  keepOnly(store: SessionStore, files: readonly SessionFile[]): void {
    const rows = this.#rows(store), present = new Set(files.map((file) => file.sid)), size = rows.size;
    for (const sid of rows.keys()) if (!present.has(sid)) rows.delete(sid);
    if (rows.size !== size) this.#saveLater(store, FORGET_DELAY_MS);
  }

  #path(store: SessionStore): string { return join(store.directory, FOLDER, `${this.name}.json`); }

  #rows(store: SessionStore): Map<string, Kept> {
    const key = foldHostPath(store.directory);
    let rows = this.#stores.get(key);
    if (!rows) this.#stores.set(key, rows = this.#load(store));
    return rows;
  }

  #load(store: SessionStore): Map<string, Kept> {
    const rows = new Map<string, Kept>(), path = this.#path(store);
    try {
      if (isLink(join(store.directory, FOLDER)) || isLink(path) || lstatSync(path).size > MAX_FILE_BYTES) return rows;
      const saved = pyJsonLoads(pyDecodeUtf8(readRegularBytes(path)), { lossless: true });
      // Another version may describe a conversation differently.
      if (!isDict(saved) || saved.host !== HOST_VERSION || !isDict(saved.rows)) return rows;
      for (const [sid, kept] of Object.entries(saved.rows)) {
        if (/^[0-9a-f]{32}$/.test(sid) && isDict(kept) && typeof kept.signature === "string" && typeof kept.variant === "string" && isDict(kept.value)) rows.set(sid, kept as Kept);
      }
    } catch { /* nothing remembered: the lists are read once */ }
    return rows;
  }

  #saveLater(store: SessionStore, delay: number): void {
    const key = foldHostPath(store.directory), planned = this.#saves.get(key), at = Date.now() + delay;
    if (planned && planned.at <= at) return;
    if (planned) clearTimeout(planned.timer);
    const timer = setTimeout(() => { this.#saves.delete(key); this.#save(store); }, delay);
    timer.unref();
    this.#saves.set(key, { at, timer });
  }

  #save(store: SessionStore): void {
    const folder = join(store.directory, FOLDER);
    let temp: string | null = null;
    try {
      const raw = pyEncodeUtf8(pyJsonDumps({ host: HOST_VERSION, rows: Object.fromEntries(this.#rows(store)) }));
      if (raw.length > MAX_FILE_BYTES || isLink(store.directory) || isLink(folder) || isLink(this.#path(store))) return;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      cleanupStaleSessionTemps(folder);
      const made = mkstemp(folder, ".session-");
      temp = made.path;
      try { protectPrivateFile(made.fd); writeAll(made.fd, raw); } finally { closeSync(made.fd); }
      replaceFile(temp, this.#path(store));
      temp = null;
    } catch { /* only the next start is slower */ } finally {
      if (temp) try { unlinkSync(temp); } catch { /* removed with the next save */ }
    }
  }
}
