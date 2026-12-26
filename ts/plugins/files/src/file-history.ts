/** Before/after bytes for authorized file-tool changes; no command-side inference. */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDict, pyJsonLoads, uuid4Hex } from '@xueness/contracts';
import { parseStructuredPatch, PathOutsideWorkspaceError, resolveWorkspacePath } from '@xueness/engine-tools';
import { atomicWriteJson, type Session } from '@xueness/sessions';
import type { AgentContext, AgentExtension, Row } from '@xueness/agent';
type ToolCall = Parameters<NonNullable<AgentExtension['toolExecutionStarted']>>[1];

export const MAX_FILE_HISTORY_SNAPSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_HISTORY_RECORDS = 200;
const HASH_CHUNK_BYTES = 64 * 1024;

export interface FileImage { exists: boolean; hash: string | null; bytes?: string; mode?: number }
export interface FileChange { path: string; before: FileImage; after?: FileImage }
export interface FileHistoryRecord { id: string; callId: string; messageId: string; at: string; status: string; changes: FileChange[] }
export const fileHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function streamFileHash(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let offset = 0;
    for (;;) {
      const count = readSync(fd, buf, 0, buf.length, offset);
      if (count === 0) break;
      hash.update(count === buf.length ? buf : buf.subarray(0, count));
      offset += count;
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

export function fileImage(path: string, includeBytes = true): FileImage {
  if (!existsSync(path)) return { exists: false, hash: null };
  const info = statSync(path);
  if (!info.isFile()) throw new Error('File rewind only supports regular files');
  const mode = info.mode & 0o7777;
  if (!includeBytes || info.size > MAX_FILE_HISTORY_SNAPSHOT_BYTES) {
    return { exists: true, hash: streamFileHash(path), mode };
  }
  const bytes = readFileSync(path);
  return { exists: true, hash: fileHash(bytes), mode, bytes: bytes.toString('base64') };
}
function recordPath(stateDir: string, sessionId: string, id: string): string {
  if (!/^[0-9a-f]{32}$/.test(sessionId) || !/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid file history identity');
  return join(stateDir, 'file-history', sessionId, id + '.json');
}
export function loadFileHistoryRecord(stateDir: string, sid: string, id: string): FileHistoryRecord {
  return pyJsonLoads(readFileSync(recordPath(stateDir, sid, id), 'utf8')) as unknown as FileHistoryRecord;
}
export function saveFileHistoryRecord(stateDir: string, sid: string, record: FileHistoryRecord): void {
  atomicWriteJson(recordPath(stateDir, sid, record.id), record as unknown as Row);
}
const history = (session: Session): Row[] => Array.isArray(session.file_history) ? session.file_history.filter(isDict) : [];
export function fileHistoryRows(session: Session): Row[] { return history(session); }

function pruneOldRecords(stateDir: string, sessionId: string, rows: Row[]): Row[] {
  if (rows.length <= MAX_FILE_HISTORY_RECORDS) return rows;
  const kept = rows.slice(-MAX_FILE_HISTORY_RECORDS);
  const keptIds = new Set(kept.map(r => String(r.id ?? '')));
  for (const dropped of rows.slice(0, rows.length - MAX_FILE_HISTORY_RECORDS)) {
    const id = String(dropped.id ?? '');
    if (!id || keptIds.has(id)) continue;
    try { unlinkSync(recordPath(stateDir, sessionId, id)); } catch { /* ignore already-deleted or invalid record */ }
  }
  return kept;
}

function pathsFor(call: ToolCall): string[] {
  if (!isDict(call.input)) return [];
  if (['write', 'edit', 'xops_write_file', 'xops_edit_file', 'xops_remove', 'xops_replace'].includes(call.name)) {
    return typeof call.input.path === 'string' && call.input.path ? [call.input.path] : [];
  }
  if (call.name === 'xops_copy') {
    return typeof call.input.to === 'string' && call.input.to ? [call.input.to] : [];
  }
  if (call.name === 'xops_move') {
    return [call.input.path, call.input.to].filter((v): v is string => typeof v === 'string' && Boolean(v));
  }
  if (call.name !== 'apply_patch') return [];
  const patch = call.input.patch_text;
  if (typeof patch !== 'string') return [];
  return parseStructuredPatch(patch).flatMap(part => part.type === 'update' && part.movePath ? [part.path, part.movePath] : [part.path]);
}

function captureAfterBestEffort(root: string, path: string): FileImage | undefined {
  try {
    if (!existsSync(path)) return { exists: false, hash: null };
    const info = statSync(path);
    if (!info.isFile()) return undefined;
    return fileImage(path, false);
  } catch {
    void root;
    return undefined;
  }
}

/** The transcript still says these files were changed; the person has put them back since. */
export function undoneChanges(session: Session): string | null {
  const kept = new Set((Array.isArray(session.messages) ? session.messages : []).filter(isDict).map(m => m._message_id)), last = new Map<string, { at: string; action: string }>();
  for (const undo of Array.isArray(session.file_rewind_history) ? session.file_rewind_history.filter(isDict) : []) if (kept.has(undo.messageId)) {
    for (const item of Array.isArray(undo.results) ? undo.results.filter(isDict) : []) last.set(String(item.path), { at: String(undo.at), action: String(item.action) });
  }
  for (const row of history(session)) if (row.status !== 'rewound') for (const path of Array.isArray(row.paths) ? row.paths : []) if (String(row.at) > (last.get(String(path))?.at ?? '')) last.delete(String(path));
  if (!last.size) return null;
  const files = [...last].slice(-20).map(([path, { action }]) => `${JSON.stringify(path)} ${action === 'delete' ? 'was removed again' : 'was put back to its earlier content'}`);
  return `The user undid file changes made earlier in this conversation: ${files.join('; ')}. Read a file before relying on it, and do not repeat an undone change unless asked.`;
}

export function filesHistoryExtension(): AgentExtension {
  const pending = new WeakMap<AgentContext, Map<string, FileHistoryRecord>>();
  return { id: 'files', capabilities: ['files.rewind_snapshots'],
    completionInstructions(context) { const note = undoneChanges(context.session); return note ? [note] : []; },
    async toolExecutionStarted(context, call) {
      const paths = [...new Set(pathsFor(call))];
      if (!paths.length) return;
      const changes: FileChange[] = [];
      for (const path of paths) {
        let resolved: Awaited<ReturnType<typeof resolveWorkspacePath>>;
        try { resolved = await resolveWorkspacePath(path, context.root, [context.root]); }
        catch (error) { if (error instanceof PathOutsideWorkspaceError) continue; throw error; }
        let before: FileImage;
        try { before = fileImage(resolved.absolute); }
        catch { continue; }
        changes.push({ path: resolved.display, before });
      }
      if (!changes.length) return;
      const messages = (context.session.messages as Row[]).filter(isDict);
      const assistant = messages.findLast(m => Array.isArray(m.tool_calls) && m.tool_calls.some(c => isDict(c) && c.id === call.id));
      const record: FileHistoryRecord = { id: uuid4Hex(), callId: call.id, messageId: String(assistant?._message_id ?? ''), at: new Date().toISOString(), status: 'captured', changes };
      const sid = String(context.session.id);
      saveFileHistoryRecord(context.stateDir, sid, record);
      const rows = history(context.session);
      rows.push({ id: record.id, callId: call.id, messageId: record.messageId, at: record.at, status: record.status, paths: changes.map(c => c.path) });
      context.session.file_history = pruneOldRecords(context.stateDir, sid, rows);
      await context.save();
      let calls = pending.get(context); if (!calls) pending.set(context, calls = new Map()); calls.set(call.id, record);
    },
    async toolResultRecorded(context, call, result) {
      const record = pending.get(context)?.get(call.id); if (!record) return;
      try {
        let allCaptured = true;
        for (const change of record.changes) {
          try {
            const resolved = await resolveWorkspacePath(change.path, context.root, [context.root]);
            const after = captureAfterBestEffort(context.root, resolved.absolute);
            if (after) change.after = after;
            else allCaptured = false;
          } catch {
            allCaptured = false;
          }
        }
        record.status = !allCaptured ? 'incomplete' : result.ok === true ? 'completed' : 'failed';
        try { saveFileHistoryRecord(context.stateDir, String(context.session.id), record); } catch { /* best-effort record save */ }
        const row = history(context.session).find(item => item.id === record.id); if (row) row.status = record.status;
        try { await context.save(); } catch { /* best-effort session save */ }
      } finally {
        pending.get(context)?.delete(call.id);
      }
    },
    close(context) {
      const active = pending.get(context);
      if (active && active.size > 0) {
        const sid = String(context.session.id ?? '');
        for (const record of active.values()) {
          if (record.status !== 'captured') continue;
          record.status = 'interrupted';
          try { saveFileHistoryRecord(context.stateDir, sid, record); } catch { /* ignore on close */ }
          const row = history(context.session).find(item => item.id === record.id);
          if (row && row.status === 'captured') row.status = 'interrupted';
        }
      }
      pending.delete(context);
    },
  };
}
