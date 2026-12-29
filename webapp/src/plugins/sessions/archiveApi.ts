import type { ArchivedSummary } from '../../xuenessWorkbench';
import { requestGet, requestMutation, requestPost } from './sessionHttp';
import { registerLocaleLoader, t as tr } from '../../i18n';

registerLocaleLoader('sessions.archive', () => import('./archiveEnglish'));

/** What went wrong with one archived conversation, in words that say what to do. */
function refusal(status: unknown, message: string): string {
  if (status === 404) return tr('该归档会话已删除或已恢复，请刷新列表。');
  if (status === 409) return tr(message.includes('in use') || message.includes('run already') ? '会话正在被其他窗口使用，请稍后重试。' : '归档记录已变化或会话已恢复，请刷新列表后重试。');
  return message;
}

/** Permanent deletion is separate from the live session's soft archive API. */
export async function deleteArchivedSession(id: string, expectedRevision: string, signal?: AbortSignal): Promise<void> {
  if (!/^[0-9a-f]{32}$/u.test(id) || !/^[0-9a-f]{64}$/u.test(expectedRevision)) {
    throw new Error(tr('归档记录缺少有效版本，请刷新列表后重试。'));
  }
  try {
    const result = await requestMutation<{ id: string; deleted: boolean; permanent: boolean }>('DELETE',
      `/api/sessions/archived/${encodeURIComponent(id)}`, { confirmed: true, expectedRevision }, signal);
    if (result.id !== id || result.deleted !== true || result.permanent !== true) {
      throw new Error(tr('删除结果暂时无法确认，请刷新列表查看。'));
    }
  } catch (error) {
    if (error instanceof Error && 'status' in error && (error.status === 404 || error.status === 409)) throw new Error(refusal(error.status, error.message));
    throw error;
  }
}

/** The newest archived conversations, and how many there are in all. */
export async function listArchivedPage(signal?: AbortSignal): Promise<{ entries: ArchivedSummary[]; total: number }> {
  const { sessions = [], total } = await requestGet<{ sessions?: ArchivedSummary[]; total?: number }>('/api/sessions/archived', signal);
  return { entries: sessions, total: Math.max(sessions.length, typeof total === 'number' ? total : 0) };
}

export type ArchiveFailure = { id: string; error: string };
export type ArchiveDeletion = { deleted: number; failed: ArchiveFailure[]; stopped: boolean };
const BATCH = 20;

/**
 * Deletes the chosen conversations, or with `all` everything that lay in the archive when the person said so. It goes in
 * small batches: `onProgress` says how far it is, and `signal` stops it between two of them; what is gone stays gone.
 */
export async function deleteArchived({ entries, all = false, signal, onProgress }: { entries: readonly ArchivedSummary[]; all?: boolean; signal: AbortSignal; onProgress(done: number): void }): Promise<ArchiveDeletion> {
  const since = Date.now(), tried = new Set<string>(), failed: ArchiveFailure[] = [];
  let deleted = 0, waiting = entries.filter(entry => entry.revision);
  for (const entry of entries) if (!entry.revision) { tried.add(entry.id); failed.push({ id: entry.id, error: tr('归档记录缺少有效版本，请刷新列表后重试。') }); }
  while (waiting.length || all) {
    if (signal.aborted) return { deleted, failed, stopped: true };
    if (!waiting.length) {
      // Only so many are listed at a time. What was archived after the question is not part of the answer.
      waiting = (await listArchivedPage(signal)).entries.filter(entry => entry.revision && !tried.has(entry.id) && !(Date.parse(String(entry.archivedAt)) > since));
      if (!waiting.length) break;
    }
    const batch = waiting.splice(0, BATCH);
    for (const entry of batch) tried.add(entry.id);
    const result = await requestPost<{ deleted?: string[]; failed?: { id: string; status: number; error: string }[] }>('/api/sessions/archived/delete',
      { confirmed: true, items: batch.map(entry => ({ id: entry.id, expectedRevision: entry.revision })) });
    deleted += result.deleted?.length ?? 0;
    for (const row of result.failed ?? []) failed.push({ id: row.id, error: refusal(row.status, row.error) });
    onProgress(deleted + failed.length);
  }
  return { deleted, failed, stopped: false };
}
