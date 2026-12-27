import type { ConversationSnapshot, TimelineRow } from '../../xuenessWorkbench';
import {
  hydrateTimelineJournalRows,
  hydrateTimelineTools,
  toTimelineRows,
  withInitialUserMessage,
} from '../../xuenessWorkbench';
import { markArchivedToolRows } from './conversationCompaction';
import { withPlainAnswers } from './plainWords';
import { projectReferenceRows } from './referenceRows';
import { withSentFiles } from './sentFiles';
import { projectSubagentRows } from './subagentRows';

/** The task list itself shows what a list update changed (planning/TaskPlan.tsx); only one that failed says something more. */
const isListUpdate = (row: TimelineRow): boolean => row.kind === 'tool' && row.name === 'todo_write' && row.status !== 'error';

/** Project one conversation snapshot into timeline rows. Each pane calls this
 * on its own transport snapshot; it does not read or write another pane. */
export function projectSnapshotTimelineRows(snapshot: ConversationSnapshot, filesEffective: boolean): TimelineRow[] {
  const journal = snapshot.journal;
  const history = Array.isArray(journal.reasoning_history)
    ? journal.reasoning_history as { message_index: number; text: string }[]
    : snapshot.session.reasoning_history ?? [];
  const timing = Array.isArray(journal.reasoning_timing)
    ? journal.reasoning_timing as { message_index: number; started_at: string; ended_at: string }[]
    : snapshot.session.reasoning_timing ?? [];
  const rowsWithTask = withInitialUserMessage(
    hydrateTimelineTools(toTimelineRows(snapshot.timeline.events), journal),
    journal,
    snapshot.session.task,
  );
  const rows = hydrateTimelineJournalRows(rowsWithTask, journal, history, timing).filter(row => !isListUpdate(row));
  return projectSubagentRows(withPlainAnswers(withSentFiles(projectReferenceRows(markArchivedToolRows(rows, journal), journal, { filesEffective }), journal)), journal);
}
