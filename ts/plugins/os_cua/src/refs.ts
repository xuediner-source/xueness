/**
 * Stable element refs per (session, window) and what changed between two views of a window.
 *
 * Design borrowed from ZCode's Computer Use (zai-org/ZCode, Apache-2.0: `zcode-cua-plugin/skills/computer-use/SKILL.md`):
 * an element keeps its ref across observations, so a view after an action can list only what was added,
 * changed or removed while every unchanged ref stays valid. Adapters that report a runtime id (`rid`) get
 * stable refs; others keep positional refs and are always shown in full.
 */
import type { OsSnapshotNode, SnapshotFilter } from "./platform.ts";

export const REF = /^w\d{1,4}$/;
const MAX_REF = 9999;

export interface View { nodes: OsSnapshotNode[]; byRef: Map<string, OsSnapshotNode>; filter: SnapshotFilter; stable: boolean }
interface Book { byRid: Map<string, string>; next: number; view: View | null }
export interface ViewChanges { added: OsSnapshotNode[]; changed: OsSnapshotNode[]; removed: string[] }

/** What a person (or model) can see change on one element. */
const signature = (node: OsSnapshotNode): string => JSON.stringify([node.role, node.label ?? null, node.value ?? null, node.toggle ?? null,
  node.selected ?? null, node.enabled ?? null, node.password ?? null, node.expanded ?? null, node.focused ?? null, node.point?.x ?? null, node.point?.y ?? null]);

export class RefBooks {
  readonly #books = new Map<string, Book>();
  readonly #max: number;
  constructor(max = 32) { this.#max = max; }

  /**
   * Give `nodes` their refs (in place) and keep them as the window's latest view. Returns the view before
   * this one when the two can be compared (same filter, stable refs), else null.
   */
  record(key: string, nodes: OsSnapshotNode[], filter: SnapshotFilter): View | null {
    let book = this.#books.get(key);
    this.#books.delete(key);
    const stable = nodes.length > 0 && nodes.every((node) => typeof node.rid === "string" && node.rid.length > 0);
    if (!book || !stable || book.next + nodes.length > MAX_REF) book = { byRid: new Map(), next: 0, view: null };
    const previous = book.view && book.view.stable && stable && book.view.filter === filter ? book.view : null;
    if (stable) {
      for (const node of nodes) {
        let ref = book.byRid.get(node.rid!);
        if (!ref) { ref = "w" + book.next++; book.byRid.set(node.rid!, ref); }
        node.ref = ref;
      }
    } else {
      nodes.forEach((node, index) => { if (typeof node.ref !== "string" || !REF.test(node.ref)) node.ref = "w" + index; });
    }
    book.view = { nodes, byRef: new Map(nodes.map((node) => [node.ref!, node])), filter, stable };
    this.#books.set(key, book);
    while (this.#books.size > this.#max) this.#books.delete(this.#books.keys().next().value!);
    return previous;
  }

  /** Gives refs to elements of a part of the window and keeps them usable beside those of the latest whole view. */
  join(key: string, nodes: OsSnapshotNode[]): void {
    const book = this.#books.get(key) ?? { byRid: new Map<string, string>(), next: 0, view: null };
    const byRef = book.view?.byRef ?? new Map<string, OsSnapshotNode>();
    for (const node of nodes) {
      let ref = node.rid ? book.byRid.get(node.rid) : undefined;
      // Without an id of its own an element goes by a new ref, never by one that names another element.
      if (!ref) { ref = "w" + Math.min(book.next++, MAX_REF); if (node.rid) book.byRid.set(node.rid, ref); }
      node.ref = ref; byRef.set(ref, node);
    }
    book.view ??= { nodes: [], byRef, filter: "all", stable: false };
    this.#books.set(key, book);
  }

  view(key: string): View | null { return this.#books.get(key)?.view ?? null; }
  node(key: string, ref: string): OsSnapshotNode | undefined { return this.#books.get(key)?.view?.byRef.get(ref); }
  forget(key: string): void { this.#books.delete(key); }
}

export function changesBetween(previous: View, nodes: readonly OsSnapshotNode[]): ViewChanges {
  const added: OsSnapshotNode[] = [], changed: OsSnapshotNode[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    seen.add(node.ref!);
    const before = previous.byRef.get(node.ref!);
    if (!before) added.push(node);
    else if (signature(before) !== signature(node)) changed.push(node);
  }
  const removed = previous.nodes.map((node) => node.ref!).filter((ref) => !seen.has(ref));
  return { added, changed, removed };
}

/** A change list is worth showing instead of the whole tree only while it is clearly the smaller of the two. */
export function changesAreCompact(changes: ViewChanges, total: number): boolean {
  const count = changes.added.length + changes.changed.length + changes.removed.length;
  return total <= 20 || count <= Math.ceil(total * 0.5);
}
