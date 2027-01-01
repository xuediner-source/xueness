/** Reading a window through the adapter: all of it, what has certain words, and waiting for words to come or go. */
import type { InspectOptions, OsAdapterPort, OsBounds, OsSnapshot } from "./platform.ts";
import { inside, linesOf, tellsLittle, withWords, type SeenLine } from "./words.ts";

const WAIT_STEP_MS = 200;
/** Reading a picture takes longer than asking a program. */
const WORDS_STEP_MS = 700;
export const validBounds = (bounds: OsBounds | undefined): boolean => !!bounds && [bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite) && bounds.w > 0 && bounds.h > 0;

export async function inspect(adapter: OsAdapterPort, windowId: string, signal: AbortSignal | undefined, options: InspectOptions | undefined): Promise<OsSnapshot> {
  if (!adapter.inspectWindow) throw Object.assign(new Error("Accessibility snapshots are unavailable on this adapter."), { code: "os_cua_unavailable" });
  const snapshot = await adapter.inspectWindow(windowId, signal, options);
  if (snapshot.window?.id !== windowId || !validBounds(snapshot.window.bounds) || !Array.isArray(snapshot.nodes)) throw Object.assign(new Error("adapter returned an invalid snapshot"), { code: "invalid_argument" });
  return snapshot;
}
/** Elements with these words. An adapter that cannot look for them itself gives its whole view to look through. */
export async function search(adapter: OsAdapterPort, windowId: string, query: string, signal?: AbortSignal): Promise<OsSnapshot> {
  const snapshot = await inspect(adapter, windowId, signal, { query });
  if (snapshot.matches !== undefined) return snapshot;
  const wanted = query.toLowerCase(), nodes = snapshot.nodes.filter((node) => [node.label, node.value, node.role].some((text) => String(text ?? "").toLowerCase().includes(wanted)));
  return { ...snapshot, nodes, matches: nodes.length };
}

/** The words in the picture of a window; undefined where nothing can read them. */
export async function pictureWords(adapter: OsAdapterPort, windowId: string, signal?: AbortSignal): Promise<SeenLine[] | undefined> {
  if (!adapter.readWords) return undefined;
  const words = await adapter.readWords(windowId, signal).catch(() => null);
  if (!words?.readings?.length || !validBounds(words.bounds)) return undefined;
  return linesOf(words).filter((line) => inside(line, words.bounds));
}

export async function waitForText(adapter: OsAdapterPort, windowId: string, wanted: string, gone: boolean, seconds: number, now: () => number, signal?: AbortSignal): Promise<boolean> {
  let little: boolean | undefined;
  for (const deadline = now() + seconds * 1000; ;) {
    let there = ((await search(adapter, windowId, wanted, signal)).matches ?? 0) > 0;
    // A program that says nothing of itself is looked at instead.
    little ??= !there && Boolean(adapter.readWords) && tellsLittle(await inspect(adapter, windowId, signal, undefined));
    if (!there && little) there = withWords(await pictureWords(adapter, windowId, signal) ?? [], wanted).length > 0;
    if (there !== gone) return true;
    if (now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, little ? WORDS_STEP_MS : WAIT_STEP_MS));
    if (signal?.aborted) throw Object.assign(new Error("OS Computer Use was cancelled."), { code: "cancelled" });
  }
}
