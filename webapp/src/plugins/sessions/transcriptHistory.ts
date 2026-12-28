/**
 * A conversation reaches the page through a window on its last messages, and that window moves on as new ones arrive. What
 * was on the page when it moved is kept here, so that nothing read a moment ago disappears; what the page never had is loaded
 * on demand. The main view, split panes and the phone page share it.
 */
import { t as tr } from '../../i18n';
import { mergeTimelineRowsByIdentity } from './timelineRowSharing';
import type { ConversationSnapshot, Result, TimelineRow } from './workbenchTypes';

/** Messages asked for at once when kept ones are read again, and how often; what lies further back stays as it was. */
const PAGE = 120, MOST_PAGES = 5;

type Placed = { row: TimelineRow; /** Position of its message in the whole conversation. */ place: number };
type Earlier = {
  sessionId: string;
  /** Position of the first message kept; the live window's own first one while nothing is. */
  before: number;
  /** One id per message, from there up to the live window. */
  ids: readonly string[];
  rows: readonly Placed[];
  /** The message right before all of them; null at the beginning, undefined when the host does not say. */
  olderId: string | null | undefined;
  /** The state of the conversation that their edit data belongs to. */
  revision: string;
};
type Seen = { snapshot: ConversationSnapshot; rows: readonly TimelineRow[] };
export type LoadPage = (before: number, options: { limit?: number; revision?: string }) => Promise<Result<ConversationSnapshot>>;
export type Project = (snapshot: ConversationSnapshot) => TimelineRow[];

const messagesOf = (snapshot: ConversationSnapshot): unknown[] => Array.isArray(snapshot.journal.messages) ? snapshot.journal.messages : [];
const textOf = (value: unknown): string => typeof value === 'string' ? value : '';
const idsOf = (snapshot: ConversationSnapshot): string[] => messagesOf(snapshot).map(message => textOf((message as Record<string, unknown> | null)?._message_id));

/** Each row with the place of the message it comes from. A question that waits belongs to now, not to the past. */
function placed(snapshot: ConversationSnapshot, rows: readonly TimelineRow[]): Placed[] {
  const start = snapshot.window?.start ?? 0, message = new Map<string, number>(), call = new Map<string, number>(), turn = new Map<string, number>();
  messagesOf(snapshot).forEach((value, index) => {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>, at = start + index;
    if (textOf(item._message_id)) message.set(textOf(item._message_id), at);
    if (textOf(item._turn_id)) turn.set(textOf(item._turn_id), at);
    for (const one of Array.isArray(item.tool_calls) ? item.tool_calls : []) if (textOf(one?.id)) call.set(one.id, at);
    if (textOf(item.tool_call_id) && !call.has(textOf(item.tool_call_id))) call.set(textOf(item.tool_call_id), at);
  });
  return rows.flatMap(row => {
    if (row.kind === 'pending_question') return [];
    const own = row.kind === 'tool' || row.kind === 'subagent' ? call.get(row.toolCallId)
      : row.kind === 'completion' ? undefined : row.messageId ? message.get(row.messageId) : undefined;
    const place = own ?? (row.turnId ? turn.get(row.turnId) : undefined);
    return place === undefined ? [] : [{ row, place }];
  });
}

const nothing = (snapshot: ConversationSnapshot): Earlier => ({ sessionId: snapshot.session.id, before: snapshot.window?.start ?? 0, ids: [], rows: [],
  olderId: snapshot.window?.olderId, revision: snapshot.window?.messageRevision ?? '' });

/** How many of the known messages come before the new window; -1 when they do not lead up to it. */
function leadingTo(next: ConversationSnapshot, seen: Seen, ids: readonly string[], before: number): number {
  const window = next.window!, old = seen.snapshot.window;
  if (window.olderId !== undefined) return window.olderId === null ? -1 : ids.lastIndexOf(window.olderId) + 1 || -1;
  // An older host does not name the message before its window: the places have to fit, and what both windows show.
  const count = window.start - before;
  if (!old || window.total < old.total || count <= 0 || count > ids.length) return -1;
  return count === ids.length || ids[count] === idsOf(next)[0] ? count : -1;
}

/** What is kept once the window has moved from `seen` to `next`. */
function advance(kept: Earlier | null, seen: Seen | null, next: ConversationSnapshot): Earlier {
  const window = next.window;
  if (!window || !window.start || !kept || !seen || kept.sessionId !== next.session.id || seen.snapshot.session.id !== next.session.id) return nothing(next);
  // It has not moved, as nearly always.
  if (window.start === kept.before + kept.ids.length && seen.snapshot.window?.start === window.start
    && (window.olderId === undefined || window.olderId === (kept.ids.length ? kept.ids.at(-1) : kept.olderId))) return kept;
  const ids = [...kept.ids, ...idsOf(seen.snapshot)], count = leadingTo(next, seen, ids, kept.before);
  if (count < 0) return nothing(next);
  // Condensing the context can leave out a message at the beginning, which moves all others by one.
  const before = Math.max(0, window.start - count), shift = before - kept.before;
  return { ...kept, before, ids: ids.slice(0, count), rows: [...kept.rows, ...placed(seen.snapshot, seen.rows)].filter(item => item.place < kept.before + count).map(item => shift ? { ...item, place: item.place + shift } : item) };
}

export class TranscriptHistory {
  private kept: Earlier | null = null;
  private seen: Seen | null = null;

  /** The next state of the conversation, with the rows of its window; returns all rows to show. */
  accept(snapshot: ConversationSnapshot, rows: readonly TimelineRow[]): TimelineRow[] {
    this.kept = advance(this.kept, this.seen, snapshot);
    this.seen = { snapshot, rows };
    return this.rows();
  }
  rows(): TimelineRow[] {
    const window = this.seen ? [...this.seen.rows] : [];
    return this.kept?.rows.length ? mergeTimelineRowsByIdentity(this.kept.rows.map(item => item.row), window) : window;
  }
  /** There are messages before the ones on the page. */
  get hasOlder(): boolean { return (this.kept?.before ?? 0) > 0; }
  get sessionId(): string | null { return this.seen?.snapshot.session.id ?? null; }
  clear(): void { this.kept = null; this.seen = null; }

  /** One page further back. Null when it was added or there is nothing to add; else what to tell the person. */
  async loadOlder(load: LoadPage, project: Project, current: () => boolean = () => true): Promise<string | null> {
    const from = this.kept, window = this.seen?.snapshot.window;
    if (!from || !window || from.before <= 0) return null;
    // While a run writes, the conversation changes all the time; the message in front tells that the page still fits.
    const result = await load(from.before, from.olderId === undefined ? { revision: window.messageRevision } : {});
    if (!current()) return null;
    if (!result.ok) return result.error;
    const page = result.value, kept = this.kept, ids = idsOf(page);
    if (!page.window) return tr('无法读取更早的会话记录，请刷新后重试。');
    if (!kept || kept.sessionId !== page.session.id || page.window.end !== kept.before || kept.olderId !== undefined && ids.at(-1) !== kept.olderId) return tr('会话内容已变化，请重试加载。');
    this.kept = { ...kept, before: page.window.start, olderId: page.window.olderId, ids: [...ids, ...kept.ids], rows: [...placed(page, project(page)), ...kept.rows],
      revision: kept.ids.length ? kept.revision : page.window.messageRevision };
    return null;
  }

  /**
   * Reads what is kept once more after the conversation has changed: an answer that was rated or replaced, and the data that
   * editing needs. For a conversation at rest; true when the rows have to be drawn again.
   */
  async reread(load: LoadPage, project: Project): Promise<boolean> {
    const from = this.kept, window = this.seen?.snapshot.window;
    if (!from?.ids.length || !window || from.revision === window.messageRevision) return false;
    const pages: ConversationSnapshot[] = [];
    let before = window.start;
    while (before > from.before && pages.length < MOST_PAGES) {
      const result = await load(before, { limit: PAGE, revision: window.messageRevision });
      if (!result.ok || !result.value.window || result.value.window.end !== before || result.value.window.start >= before) return false;
      pages.unshift(result.value);
      before = result.value.window.start;
    }
    if (this.kept !== from || this.seen?.snapshot.window?.messageRevision !== window.messageRevision) return false;
    this.kept = { ...from, revision: window.messageRevision, before: Math.min(before, from.before), olderId: before <= from.before ? pages[0]!.window!.olderId : from.olderId,
      ids: [...from.ids.slice(0, Math.max(0, before - from.before)), ...pages.flatMap(idsOf)],
      rows: [...from.rows.filter(item => item.place < before), ...pages.flatMap(page => placed(page, project(page)))] };
    return true;
  }
}
