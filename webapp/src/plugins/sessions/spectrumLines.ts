/**
 * The run spectrum: one emission line per step of a turn, in order. Its colour
 * is the kind of step (styles/tokens.css `--xn-line-*`), so the shape of a run
 * (mostly reading, one edit, a failed check) shows before anything is opened.
 */
import { conversationFindRowKey } from './conversationFindMatches';
import type { TimelineRow } from './workbenchTypes';

export type SpectrumKind = 'think' | 'look' | 'edit' | 'run' | 'agent';
export type SpectrumState = 'ok' | 'running' | 'wait' | 'fail';
export type SpectrumLine = { key: string; kind: SpectrumKind; state: SpectrumState; name: string; target: string; count: number };

/** Past this many lines, neighbours of one kind share a wider line. */
export const SPECTRUM_LINE_LIMIT = 160;

const LOOK = new Set(['read', 'list', 'glob', 'grep', 'search_web', 'web_search', 'web_fetch', 'todo_read', 'memory_recall', 'memory_list', 'inspect_image', 'exec_output', 'task_collect']);
const EDIT = new Set(['write', 'edit', 'todo_write', 'memory_remember', 'memory_forget']);

function toolKind(name: string): SpectrumKind {
  if (EDIT.has(name)) return 'edit';
  if (LOOK.has(name)) return 'look';
  return name.startsWith('task') ? 'agent' : 'run';
}

const lastSegment = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** A short, single-line name for what the step acted on. */
function toolTarget(row: Extract<TimelineRow, { kind: 'tool' }>): string {
  const input = row.input;
  for (const key of ['path', 'file_path']) if (typeof input?.[key] === 'string') return lastSegment(input[key] as string);
  for (const key of ['pattern', 'query', 'command', 'cmd', 'url']) if (typeof input?.[key] === 'string') return (input[key] as string).slice(0, 80);
  return '';
}

export function spectrumLines(rows: readonly TimelineRow[], options: { pendingToolIds?: ReadonlySet<string>; showReasoning?: boolean } = {}): SpectrumLine[] {
  const lines: SpectrumLine[] = [];
  for (const row of rows) {
    if (row.kind === 'assistant') {
      if (options.showReasoning !== false && row.reasoning) {
        lines.push({ key: conversationFindRowKey(row), kind: 'think', state: row.streaming && !row.text ? 'running' : 'ok', name: 'think', target: '', count: 1 });
      }
    } else if (row.kind === 'tool') {
      const state: SpectrumState = options.pendingToolIds?.has(row.toolCallId) ? 'wait'
        : row.status === 'ok' ? 'ok' : row.status === 'running' || row.status === 'queued' ? 'running' : 'fail';
      lines.push({ key: conversationFindRowKey(row), kind: toolKind(row.name), state, name: row.name, target: toolTarget(row), count: 1 });
    } else if (row.kind === 'subagent') {
      lines.push({ key: conversationFindRowKey(row), kind: 'agent', state: row.status === 'running' ? 'running' : row.status === 'failed' ? 'fail' : 'ok', name: 'task', target: row.label, count: 1 });
    }
  }
  return condense(lines, SPECTRUM_LINE_LIMIT);
}

/** Joins finished neighbours of one kind until the band fits. Lines that failed, wait or run always stay their own. */
function condense(lines: SpectrumLine[], limit: number): SpectrumLine[] {
  let current = lines;
  while (current.length > limit) {
    const next: SpectrumLine[] = [];
    let excess = current.length - limit;
    for (let index = 0; index < current.length; index++) {
      const line = current[index]!, following = current[index + 1];
      if (excess > 0 && following && line.kind === following.kind && line.state === 'ok' && following.state === 'ok') {
        next.push({ ...line, count: line.count + following.count });
        index++; excess--;
      } else next.push(line);
    }
    if (next.length === current.length) return current;
    current = next;
  }
  return current;
}

/** How many steps of each kind, plus those that failed or wait: the text form of the band. */
export function spectrumSummary(lines: readonly SpectrumLine[]): Record<SpectrumKind | 'fail' | 'wait' | 'steps', number> {
  const total = { think: 0, look: 0, edit: 0, run: 0, agent: 0, fail: 0, wait: 0, steps: 0 };
  for (const line of lines) {
    total[line.kind] += line.count;
    if (line.kind !== 'think') total.steps += line.count;
    if (line.state === 'fail') total.fail += line.count;
    if (line.state === 'wait') total.wait += line.count;
  }
  return total;
}
