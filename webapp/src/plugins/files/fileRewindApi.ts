import { get, post } from "../../xuenessBridge";
import { t as tr, tf } from "../../i18n";

export type FileRewindPreview = { files: Array<{ path: string; action: string; conflict: boolean }>; canApply: boolean; revision: string };

/** The files changed from this message on, and which of them were changed again by somebody else. Changes nothing. */
export const filesChangedSince = (sessionId: string, messageId: string, signal?: AbortSignal): Promise<FileRewindPreview> => get<FileRewindPreview>(`/api/sessions/${encodeURIComponent(sessionId)}/file-rewind?messageId=${encodeURIComponent(messageId)}`, signal);

/**
 * Restore every file the session changed from this user message onward to its snapshot from
 * before that turn (files plugin `file-rewind`). Refuses, without touching anything, when a
 * file changed again afterwards. Returns the restored paths and, when files were restored, the
 * conversation's new revision (the rewind is recorded on the session).
 */
export async function rewindFilesFrom(sessionId: string, messageId: string): Promise<{ restored: string[]; revision?: string }> {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/file-rewind`;
  const preview = await filesChangedSince(sessionId, messageId);
  if (!preview.canApply) throw new Error(tf("这些文件之后又被改过，不能自动撤销：{0}", [preview.files.filter(file => file.conflict).map(file => file.path).join("、")]));
  if (!preview.files.length) return { restored: [] };
  const result = await post<{ restored?: string[]; revision?: string }>(base, { messageId, confirmed: true, revision: preview.revision });
  return { restored: Array.isArray(result.restored) ? result.restored : [], revision: typeof result.revision === "string" ? result.revision : undefined };
}

export const FILE_REWIND_NOTE = (): string => tr("同时撤销这条消息之后的文件修改");
