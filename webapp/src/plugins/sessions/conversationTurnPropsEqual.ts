import type { ConversationTurn, ZCodeConversationProps } from './ZCodeConversation';
import type { ConversationCompactionMarker } from './conversationCompaction';
import { timelineRowTurnId } from './conversationRows';

const sharedTurnPropKeys = [
  'showReasoning', 'jsonToolProtocol',
  'onFork', 'onFeedback', 'onEdit', 'onRetry',
  'sessionId', 'workspaceRoot', 'collapseTools',
  'messageEditSessionId', 'messageEditPreviewTransport', 'messageEditTransport', 'isSessionsEffective',
  'presentation', 'onReplyAction', 'onRewind', 'onReturnTo',
] as const satisfies readonly (keyof ZCodeConversationProps)[];

const latestOnlyTurnPropKeys = [
  'streamingPending', 'startingTurn', 'activityPhase', 'replyVersions', 'onUseSuggestion',
] as const satisfies readonly (keyof ZCodeConversationProps)[];

function sameStringSet(a?: ReadonlySet<string>, b?: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function sameTurnWorkActivity(prev: unknown, next: unknown, turn: ConversationTurn): boolean {
  if (Object.is(prev, next)) return true;
  const turnId = turn.rows.map(timelineRowTurnId).find(Boolean);
  if (!turnId) return true;
  const prevItems = Array.isArray(prev) ? prev.slice(-256) : [];
  const nextItems = Array.isArray(next) ? next.slice(-256) : [];
  const prevMatched: Record<string, unknown>[] = [];
  const nextMatched: Record<string, unknown>[] = [];
  for (const item of prevItems) {
    if (item && typeof item === 'object' && (item as Record<string, unknown>).turn_id === turnId) prevMatched.push(item as Record<string, unknown>);
  }
  for (const item of nextItems) {
    if (item && typeof item === 'object' && (item as Record<string, unknown>).turn_id === turnId) nextMatched.push(item as Record<string, unknown>);
  }
  if (prevMatched.length !== nextMatched.length) return false;
  for (let i = 0; i < prevMatched.length; i++) {
    const a = prevMatched[i]!;
    const b = nextMatched[i]!;
    if (a === b) continue;
    if (a.id !== b.id || a.state !== b.state || a.active_ms !== b.active_ms || a.wait_ms !== b.wait_ms
      || a.reason !== b.reason || a.prefix_missing !== b.prefix_missing) return false;
  }
  return true;
}

function sameTurnTimelineMarkers(prev: unknown, next: unknown, turn: ConversationTurn): boolean {
  if (Object.is(prev, next)) return true;
  const anchors = new Set<string>();
  for (const row of turn.rows) {
    if ((row.kind === 'user' || row.kind === 'assistant') && row.messageId) anchors.add(row.messageId);
  }
  if (anchors.size === 0) return true;
  const prevItems = Array.isArray(prev) ? prev.slice(-400) : [];
  const nextItems = Array.isArray(next) ? next.slice(-400) : [];
  const prevMatched: Record<string, unknown>[] = [];
  const nextMatched: Record<string, unknown>[] = [];
  for (const item of prevItems) {
    if (item && typeof item === 'object' && anchors.has(String((item as Record<string, unknown>).message_id ?? ''))) {
      prevMatched.push(item as Record<string, unknown>);
    }
  }
  for (const item of nextItems) {
    if (item && typeof item === 'object' && anchors.has(String((item as Record<string, unknown>).message_id ?? ''))) {
      nextMatched.push(item as Record<string, unknown>);
    }
  }
  if (prevMatched.length !== nextMatched.length) return false;
  for (let i = 0; i < prevMatched.length; i++) {
    const a = prevMatched[i]!;
    const b = nextMatched[i]!;
    if (a === b) continue;
    if (a.id !== b.id || a.kind !== b.kind || a.message_id !== b.message_id || a.placement !== b.placement
      || a.label !== b.label || a.effect !== b.effect || a.context_kind !== b.context_kind) return false;
  }
  return true;
}

type TurnProps = { turn: ConversationTurn; latest: boolean; props: ZCodeConversationProps; activeFindRowKey: string | null; compactionMarker?: ConversationCompactionMarker | null };
export function conversationTurnPropsEqual(previous: TurnProps, next: TurnProps): boolean {
  if (previous.latest !== next.latest || previous.activeFindRowKey !== next.activeFindRowKey
    || previous.compactionMarker !== next.compactionMarker
    || !sameStringSet(previous.props.pendingToolIds, next.props.pendingToolIds)
    || !sameStringSet(previous.props.effectivePluginIds, next.props.effectivePluginIds)
    || previous.turn.key !== next.turn.key || previous.turn.rows.length !== next.turn.rows.length
    || !previous.turn.rows.every((row, index) => row === next.turn.rows[index])
    || !sharedTurnPropKeys.every(key => Object.is(previous.props[key], next.props[key]))) {
    return false;
  }
  if (next.latest || next.turn.rows.some(row => row.kind === 'assistant' && row.streaming)) {
    if (!latestOnlyTurnPropKeys.every(key => Object.is(previous.props[key], next.props[key]))) return false;
  }
  return sameTurnWorkActivity(previous.props.workActivity, next.props.workActivity, next.turn)
    && sameTurnTimelineMarkers(previous.props.timelineMarkers, next.props.timelineMarkers, next.turn);
}
