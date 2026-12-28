import type { TimelineRow } from '../../xuenessWorkbench';
import { internalToolName } from '../../xuenessToolNames';
import { resolveToolRenderer } from './toolRenderers';

export const TOOL_INPUT_PREVIEW_LIMIT = 4096;
/** The tools whose input the finished step shows as well; the same list as in ts/plugins/sessions/src/tool-activity.ts. */
const SAFE_INPUT_TOOLS = new Set(['read', 'read_file', 'read_text', 'list', 'glob', 'grep', 'exec', 'exec_start', 'exec_poll', 'write', 'edit', 'apply_patch', 'todo_write', 'web_search', 'web_fetch']);
type Tool = Extract<TimelineRow, { kind: 'tool' }>;
export type ToolActivityOptions = {
  running?: boolean;
  currentTurnId?: string;
  currentStreamId?: string;
  effectivePluginIds?: ReadonlySet<string>;
  /** Call identities only, never raw input. Scoped to the mounted session. */
  identities?: Map<string, string>;
};

const toolIdentityCache = new WeakMap<Tool, { id: string; row: Tool }>();

function attachToolIdentity(row: Tool, id: string): Tool {
  if (row.toolActivityId === id) return row;
  const cached = toolIdentityCache.get(row);
  if (cached && cached.id === id) return cached.row;
  const next: Tool = { ...row, toolActivityId: id };
  toolIdentityCache.set(row, { id, row: next });
  return next;
}

/** Ephemeral presentation only. Partial input is text, never executable arguments. */
export function toolActivityRows(rows: TimelineRow[], value: unknown, options: ToolActivityOptions): TimelineRow[] {
  const withIdentities = () => {
    const identities = options.identities;
    if (!identities?.size) return rows;
    let changed = false;
    const mapped = rows.map(row => {
      if (row.kind !== 'tool') return row;
      const activityId = identities.get(row.toolCallId);
      if (!activityId) return row;
      const next = attachToolIdentity(row, activityId);
      if (next !== row) changed = true;
      return next;
    });
    return changed ? mapped : rows;
  };
  if (!options.running || !options.effectivePluginIds?.has('sessions') || !Array.isArray(value)) return withIdentities();
  let latestTurnId: string | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if ('turnId' in row && row.turnId) { latestTurnId = row.turnId; break; }
  }
  const currentTurnId = options.currentTurnId ?? latestTurnId;
  if (!currentTurnId) return withIdentities();
  const finalized = new Set(rows.filter((row): row is Tool => row.kind === 'tool').map(row => row.toolCallId));
  const previews = new Map<string, Tool>();
  let maxSeq = -1;
  for (const row of rows) if (row.seq > maxSeq) maxSeq = row.seq;
  let seq = maxSeq + 1;
  for (const raw of value.slice(-32)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (item.phase !== 'input_streaming' || typeof item.id !== 'string' || item.id.length > 200 || typeof item.stream_id !== 'string'
      || !item.stream_id || !item.id.startsWith(`${item.stream_id}:`) || !/^\d+$/.test(item.id.slice(item.stream_id.length + 1))
      || item.turn_id !== currentTurnId || options.currentStreamId && item.stream_id !== options.currentStreamId
      || typeof item.name !== 'string' || !item.name || item.name.length > 160
      || typeof item.input_chars !== 'number' || !Number.isSafeInteger(item.input_chars) || item.input_chars < 0) continue;
    const callId = typeof item.call_id === 'string' && item.call_id ? item.call_id : undefined;
    if (callId) {
      options.identities?.set(callId, item.id);
      if (options.identities && options.identities.size > 256) options.identities.delete(options.identities.keys().next().value!);
    }
    if (callId && finalized.has(callId) || finalized.has(item.id)) continue;
    const name = internalToolName(item.name), renderer = resolveToolRenderer(name, options.effectivePluginIds);
    const allowed = SAFE_INPUT_TOOLS.has(name) && renderer.id !== 'fallback';
    const rawInput = allowed && typeof item.partial_input === 'string' ? item.partial_input : '';
    const previous = previews.get(item.id);
    previews.set(item.id, { kind: 'tool', seq: previous?.seq ?? seq++, turnId: currentTurnId,
      toolCallId: item.id, toolActivityId: item.id, name, subject: '', status: 'running', error: '', errorCode: '',
      inputActivity: { phase: 'input_streaming', inputChars: item.input_chars,
        partialInput: rawInput.slice(0, TOOL_INPUT_PREVIEW_LIMIT), truncated: allowed && (item.truncated === true || rawInput.length > TOOL_INPUT_PREVIEW_LIMIT) } });
  }
  const settled = withIdentities();
  return previews.size ? [...settled, ...previews.values()] : settled;
}
