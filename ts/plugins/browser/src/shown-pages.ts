/**
 * What a conversation was last shown of a tab, so that the answer to an action can name only what changed. Refs stay with
 * their elements in both browsers, so everything that is not named is as it was and can still be used.
 */
const MAX_KEPT = 48;
/** Short pages are shown whole; so is a page of which more than this part changed. */
const SHORT = 24;
const MOST_CHANGED = 0.35;
/** Changes that are nearly as long as the page say nothing shorter. */
const MOST_TEXT = 0.75;
/** After this many answers with changes only, the page is shown whole again: earlier messages may be gone by then. */
const IN_A_ROW = 8;

interface Shown { url: string; lines: string[]; changes: number }
const REF = /\[ref=([^\]]+)\]/u;
const isMarker = (line: string): boolean => line.startsWith("[truncated:");

export interface PageChanges { text: string; added: number; changed: number; removed: number }

export class ShownPages {
  readonly #kept = new Map<string, Shown>();

  /**
   * Keeps what is known now. Gives the changes when they say it shorter, null when the whole tree should be shown. `compared`
   * is the same page with more of its lines than `tree`, which is cut where it gets too long to show.
   */
  next(key: string, url: string, tree: string, mayShorten: boolean, compared = tree): PageChanges | null {
    const before = this.#kept.get(key), lines = compared.split("\n").filter((line) => line.trim());
    const found = mayShorten && before && before.url === url && before.changes < IN_A_ROW ? changesOf(before.lines, lines, tree.length * MOST_TEXT) : null;
    this.#kept.delete(key);
    this.#kept.set(key, { url, lines, changes: found ? before!.changes + 1 : 0 });
    while (this.#kept.size > MAX_KEPT) this.#kept.delete(this.#kept.keys().next().value!);
    return found;
  }
  /** Whether this page was the last thing shown of the tab. */
  knows(key: string, url: string): boolean { return this.#kept.get(key)?.url === url; }
  forget(key: string): void { this.#kept.delete(key); }
}

function counts(lines: readonly string[]): Map<string, number> {
  const all = new Map<string, number>();
  for (const line of lines) { const text = line.trim(); all.set(text, (all.get(text) ?? 0) + 1); }
  return all;
}

/** The lines of `after` that `before` does not have, under the elements they belong to, and what is gone. */
export function changesOf(before: readonly string[], after: readonly string[], most = Infinity): PageChanges | null {
  if (after.length <= SHORT || before.some(isMarker) !== after.some(isMarker)) return null;
  const old = counts(before), kept = counts(after), known = new Set(before.map((line) => REF.exec(line)?.[1]).filter(Boolean));
  const out: string[] = [], above: [number, string][] = [], named = new Set<string>();
  let added = 0, changed = 0;
  for (const line of after) {
    const text = line.trim(), depth = line.length - line.trimStart().length;
    while (above.length && above.at(-1)![0] >= depth) above.pop();
    const left = old.get(text) ?? 0;
    if (left > 0) old.set(text, left - 1);
    else if (!isMarker(line)) {
      // The elements around it are named once, so that it is clear where it is.
      for (const [, parent] of above) if (!named.has(parent)) { named.add(parent); out.push(`  ${parent}`); }
      const ref = REF.exec(line)?.[1], was = ref !== undefined && known.has(ref);
      if (was) changed += 1; else added += 1;
      out.push(`${was ? "~" : "+"} ${line}`); named.add(line);
    }
    above.push([depth, line]);
  }
  const gone: string[] = [], refsNow = new Set(after.map((line) => REF.exec(line)?.[1]).filter(Boolean));
  for (const line of before) {
    const text = line.trim(), left = kept.get(text) ?? 0;
    if (left > 0) { kept.set(text, left - 1); continue; }
    const ref = REF.exec(line)?.[1];
    if (!isMarker(line) && !(ref !== undefined && refsNow.has(ref))) gone.push(text.replace(/^- /u, ""));
  }
  const total = added + changed + gone.length;
  if (total > after.length * MOST_CHANGED) return null;
  const head = "Changes since your last view (+ new, ~ changed; the rest is as before, its refs too):";
  const removed = gone.length ? [`Gone: ${gone.slice(0, 12).join("; ")}${gone.length > 12 ? `; and ${gone.length - 12} more` : ""}`] : [];
  const told = [head, ...out, ...removed].join("\n");
  if (total && told.length > Math.max(most, 800)) return null;
  return { text: total ? told : "No change on the page since your last view. If you expected one, the action may have done nothing: check before repeating it.", added, changed, removed: gone.length };
}
