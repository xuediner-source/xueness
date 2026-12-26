/**
 * The folders this app knows, and whether the drive they are on answers.
 *
 * Nearly every request compares a path with the project folders. A hard disk that has gone to sleep, a lost network share or
 * an unplugged drive answers such a look only after seconds, and a synchronous look holds up the whole service meanwhile:
 * no conversation opens and no view loads, whatever project is on the screen.
 *
 * So the known folders are looked at in the background before a request is handled. One that answers at once is then used as
 * ever. One that is slow is used from what it answered last. One that does not answer is refused with PlaceSilentError.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { constants, promises as fs } from "node:fs";
import { resolve } from "node:path";

export const PLACE_SILENT = "The folder is on a drive that is not answering right now";
/** How long an answer counts, how long a request waits for one, what counts as quick, how often the list is read again. */
const FRESH_MS = 15_000, GRACE_MS = 400, QUICK_MS = 120, LIST_MS = 3_000;
/** Each look that hangs keeps one of the four threads Node has for files. Two that hang on one drive speak for all of it. */
const AT_ONCE = 3, SPEAK_FOR_DRIVE = 2;
const WINDOWS = process.platform === "win32";

const refusals = new AsyncLocalStorage<{ silent: boolean }>();
export class PlaceSilentError extends Error {
  readonly code = "ETIMEDOUT";
  constructor() { super(PLACE_SILENT); this.name = "PlaceSilentError"; const request = refusals.getStore(); if (request) request.silent = true; }
}
/** Runs one request. Most callers turn every failure into "not permitted"; when a silent drive was behind it, `refused` is the answer. */
export async function noticeSilence<T>(work: () => Promise<T>, failed: (reply: T) => boolean, refused: T): Promise<T> {
  const request = { silent: false };
  try {
    const reply = await refusals.run(request, work);
    return request.silent && failed(reply) ? refused : reply;
  } catch (error) { if (request.silent) return refused; throw error; }
}

export interface PlaceFacts { real: string | null; directory: boolean; writable: boolean }
interface Place { path: string; facts: PlaceFacts | null; /** When it answered last. */ at: number; took: number; /** Asked and not answered in good time. */ overdue: boolean; settled: Promise<void> | null }

const key = (path: string): string => { const full = resolve(path); return WINDOWS ? full.toLowerCase() : full; };
const inside = (path: string, base: string): boolean => path === base || path.startsWith(base.endsWith("\\") || base.endsWith("/") ? base : base + (WINDOWS ? "\\" : "/"));
/** Folders of one drive mostly fall silent together; elsewhere every folder speaks for itself. */
const drive = (path: string): string => WINDOWS ? /^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)/u.exec(path)?.[0] ?? path : path;

const lists = new Set<() => Iterable<string>>(), places = new Map<string, Place>(), asked = new Map<string, Place>();
let listed = 0;

const driveSilent = (name: string): boolean => { let hanging = 0; for (const [other, { overdue }] of asked) if (overdue && drive(other) === drive(name)) hanging += 1; return hanging >= SPEAK_FOR_DRIVE; };
const fresh = (place: Place): boolean => place.facts !== null && Date.now() - place.at < Math.max(FRESH_MS, place.took * 6);

/** Names folders to look after; the answer ends that. */
export function watchPlaces(list: () => Iterable<string>): () => void {
  lists.add(list); listed = 0;
  return () => { lists.delete(list); listed = 0; };
}

function readLists(): void {
  if (Date.now() - listed < LIST_MS) return;
  const named = new Map<string, string>();
  for (const list of lists) try { for (const path of list()) if (path) named.set(key(path), path); } catch { /* an unreadable setting names nothing */ }
  for (const name of places.keys()) if (!named.has(name)) places.delete(name);
  for (const [name, path] of named) if (!places.has(name)) places.set(name, asked.get(name) ?? { path, facts: null, at: 0, took: 0, overdue: false, settled: null });
  listed = Date.now();
}

async function look(path: string): Promise<PlaceFacts> {
  try {
    const real = await fs.realpath(path), directory = (await fs.stat(real)).isDirectory();
    return { real, directory, writable: await fs.access(real, constants.W_OK | constants.X_OK).then(() => true, () => false) };
  } catch { return { real: null, directory: false, writable: false }; }
}

/** One look at a place. Settles with the answer, or once it is overdue; the look itself goes on. */
function ask(name: string, place: Place): Promise<void> {
  if (place.settled) return place.settled;
  const began = Date.now(), patience = place.facts && place.took > QUICK_MS ? place.took * 2 + 1000 : GRACE_MS;
  asked.set(name, place);
  return place.settled = new Promise((settle) => {
    const watch = (left: number): NodeJS.Timeout => { const due = Date.now() + left; return setTimeout(() => {
      // The service itself was busy: the answer may lie here already, unread.
      if (Date.now() - due > 100) { timer = watch(150); return; }
      place.overdue = true; settle();
    }, left).unref(); };
    let timer = watch(patience);
    void look(place.path).then((facts) => {
      clearTimeout(timer);
      Object.assign(place, { facts, at: Date.now(), took: Date.now() - began, overdue: false, settled: null });
      asked.delete(name); settle(); askDue();
    });
  });
}

/** Looks under way that a request should wait for: those at places that usually answer at once, until they are overdue. */
const expected = (): Promise<void>[] => [...asked.values()].flatMap((place) => place.settled && !place.overdue && place.took <= QUICK_MS ? [place.settled] : []);
/** Starts the looks that are due, quick places first. */
function askDue(): void {
  const due = [...places].filter(([, place]) => !fresh(place) && !place.settled).sort((a, b) => a[1].took - b[1].took);
  for (const [name, place] of due) {
    if (asked.size >= AT_ONCE) break;
    if (driveSilent(name)) continue;
    void ask(name, place);
  }
}

/** Before a request is handled: every known folder has answered lately, or is known not to. Null when there is nothing to wait for. */
export function placesAnswer(graceMs = GRACE_MS): Promise<void> | null {
  if (!lists.size) return null;
  readLists();
  askDue();
  if (!expected().length) return null;
  return (async () => {
    // As one answers the next is asked, so the looks under way change while this waits.
    for (const until = Date.now() + Math.max(graceMs, GRACE_MS * 2); Date.now() < until; askDue()) { const waits = expected(); if (!waits.length) return; await Promise.all(waits); }
  })();
}

/** Whether the drive of a known folder keeps the service waiting, for the folder itself or anything in it. */
export function placeSilent(path: string): boolean {
  let late = false;
  for (const place of asked.values()) if (place.overdue) { late = true; break; }
  if (!late) return false;
  const wanted = key(path);
  for (const [name, { overdue }] of asked) if (overdue && inside(wanted, name)) return true;
  return driveSilent(wanted) && [...places].some(([known, place]) => !fresh(place) && inside(wanted, known));
}

/** What a known folder answered, when looking again could take long; null means: look yourself. Throws while its drive is silent. */
export function placeFacts(path: string): PlaceFacts | null {
  if (placeSilent(path)) throw new PlaceSilentError();
  const place = places.size ? places.get(key(path)) : undefined;
  return place?.facts && (place.took > QUICK_MS || !fresh(place)) ? place.facts : null;
}
