/**
 * Which tab each conversation works in. Conversations, sub-agents and the person share one browser; a call that names no tab
 * means the tab its own conversation was in last, not the one that happens to be in front. A conversation that opens its first
 * page gets a tab of its own, so that it neither loses the page of another one nor the one the person is reading.
 */
import { browserStateKey } from "./tabs-state.ts";

type Row = Record<string, unknown>;
type Ask = (command: Row) => Promise<Row>;
interface Place { current?: string; readonly own: Set<string>; usedAt: number }

/** A tab whose conversation has not touched it for so long may make room for another one. */
const IDLE_MS = 5 * 60_000;
const MAX_KEPT = 200;
const FULL = /at most \w+ browser tabs/u;
/** The tab is gone; nothing was done in it. */
const GONE = /^(?:page unavailable|page closed|target closed)/iu;
/** One table for a state directory, as there is one browser for it; it lives as long as the service. */
const tables = new Map<string, Map<string, Place>>();

const idOf = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
const blank = (url: unknown): boolean => url === undefined || url === "" || url === "about:blank";

export class OwnTabs {
  readonly #places: Map<string, Place>;

  constructor(stateDir?: string) {
    const key = stateDir === undefined ? undefined : browserStateKey(stateDir), held = key === undefined ? undefined : tables.get(key);
    this.#places = held ?? new Map();
    if (key !== undefined && !held) tables.set(key, this.#places);
  }

  #place(owner: string): Place {
    let place = this.#places.get(owner);
    if (!place) {
      place = { own: new Set(), usedAt: 0 };
      this.#places.set(owner, place);
      if (this.#places.size > MAX_KEPT) this.#places.delete([...this.#places].sort((a, b) => a[1].usedAt - b[1].usedAt)[0]![0]);
    }
    place.usedAt = Date.now();
    return place;
  }
  #holder(tabId: string): string | undefined { for (const [owner, place] of this.#places) if (place.own.has(tabId)) return owner; return undefined; }

  /**
   * The tab a call without one is meant for. Undefined: nothing is known, and the browser takes the tab in front, which is what
   * "this page" means when the person asks about it. Only opening an address never takes a tab that is somebody else's.
   */
  async tabFor(owner: string, action: string, ask: Ask): Promise<string | undefined> {
    const place = this.#place(owner);
    if (action !== "navigate") return place.current;
    if (place.current && place.own.has(place.current)) return place.current;
    const own = [...place.own].at(-1);
    if (own) return own;
    const list = await ask({ action: "tabs", op: "list", source: "model" }).catch(() => null);
    const tabs = list?.ok === true && Array.isArray(list.tabs) ? (list.tabs as Row[]).filter((tab) => idOf(tab?.tabId)) : [];
    // The browser opens its first tab by itself.
    if (!tabs.length) return undefined;
    const held = (tab: Row): string | undefined => idOf(tab.owner) ?? this.#holder(String(tab.tabId));
    const free = tabs.find((tab) => held(tab) === owner) ?? tabs.find((tab) => !held(tab) && (blank(tab.url) || tab.source === "agent"));
    const tabId = free ? String(free.tabId) : await this.#open(owner, tabs, held, ask);
    place.own.add(tabId);
    return tabId;
  }

  async #open(owner: string, tabs: readonly Row[], held: (tab: Row) => string | undefined, ask: Ask): Promise<string> {
    const open = (): Promise<Row> => ask({ action: "tabs", op: "new", source: "model", owner });
    let made = await open();
    if (made.ok !== true && FULL.test(String(made.error))) {
      const since = (tab: Row): number => this.#places.get(held(tab) ?? "")?.usedAt ?? 0;
      const old = tabs.filter((tab) => tab.source === "agent" && tab.active !== true && Date.now() - since(tab) > IDLE_MS).sort((a, b) => since(a) - since(b))[0];
      if (old) { await ask({ action: "tabs", op: "close", tabId: old.tabId, source: "model" }); this.forget(String(old.tabId)); made = await open(); }
    }
    const tabId = idOf(made.tabId);
    if (made.ok !== true || !tabId) throw Object.assign(new Error(typeof made.error === "string" ? made.error : "browser action failed"), { code: "execution_error" });
    return tabId;
  }

  /** Keeps what a call says about where the conversation is now. */
  note(owner: string, action: string, input: Row, result: Row): void {
    const place = this.#place(owner), tabId = idOf(result.tabId), opened = Array.isArray(result.openedTabs) ? (result.openedTabs as Row[]).map((tab) => idOf(tab?.tabId)).filter((id) => id !== undefined) : [];
    if (result.ok !== true && result.pageFailure !== true) {
      const named = idOf(input.tabId) ?? place.current;
      if (named && GONE.test(String(result.error))) this.forget(named);
      return;
    }
    if (action === "tabs") {
      if (input.op === "close") { const closed = idOf(input.tabId) ?? place.current; if (closed) this.forget(closed); return; }
      if (input.op !== "new" && input.op !== "select") return;
      if (input.op === "new" && tabId) place.own.add(tabId);
    } else if (action === "navigate" && tabId && input.tabId === undefined) place.own.add(tabId);
    if (tabId) place.current = tabId;
    // What a click opened is where the work goes on, as for a person.
    for (const id of opened) { place.own.add(id); place.current = id; }
  }

  forget(tabId: string): void {
    for (const place of this.#places.values()) { place.own.delete(tabId); if (place.current === tabId) { const last = [...place.own].at(-1); if (last) place.current = last; else delete place.current; } }
  }

  /** The list of tabs as this conversation should read it: where it is itself, and which ones others work in. */
  marked(owner: string, tabs: readonly Row[]): Row[] {
    const current = this.#places.get(owner)?.current;
    return tabs.map((tab) => {
      const held = idOf(tab.owner) ?? this.#holder(String(tab.tabId));
      return { ...tab, ...(current ? { active: tab.tabId === current } : {}), ...(held && held !== owner ? { others: true } : {}) };
    });
  }
}
