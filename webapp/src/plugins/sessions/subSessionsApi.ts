/**
 * Sub-sessions (`sessions.sub_sessions`): a parent's child list, creating a
 * child, and starting a child's first run. A child is an ordinary session;
 * these calls only add the parent link and the parent's view of its children.
 */
import { requestGet, requestPost, sessionPath, toErrorMessage } from './sessionHttp';
import { runSession } from './sessionWriteApi';
import type { Result } from './workbenchTypes';

export type SubSessionReport = { at: string; text: string; ok: boolean };
export type SubSessionCard = {
  id: string; title: string; brief: string; origin: 'user' | 'model'; createdAt: string;
  status: string; report: SubSessionReport | null; available: boolean;
};
export type SubSessionPhase = 'pending' | 'running' | 'done' | 'failed' | 'waiting' | 'stopped' | 'missing';

/** Dispatched on `window` whenever a parent's children may have changed; `detail.parentId` names the parent. */
export const SUB_SESSIONS_CHANGED_EVENT = 'xueness:sub-sessions-changed';
const SESSION_ID = /^[0-9a-f]{32}$/u;
const text = (value: unknown, limit: number): string => typeof value === 'string' ? value.slice(0, limit) : '';

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** Only bounded display fields of the server's child list enter the view. */
export function parseSubSessions(payload: unknown): SubSessionCard[] {
  const children = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>).children : null;
  if (!Array.isArray(children)) return [];
  return children.slice(0, 100).flatMap((value): SubSessionCard[] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>, report = row.report as Record<string, unknown> | null | undefined;
    if (!isSessionId(row.id)) return [];
    return [{ id: row.id, title: text(row.title, 120), brief: text(row.brief, 400), origin: row.origin === 'model' ? 'model' : 'user',
      createdAt: text(row.createdAt, 64), status: text(row.status, 40) || 'unknown', available: row.available !== false,
      report: report && typeof report === 'object' && typeof report.at === 'string' ? { at: report.at, text: text(report.text, 400), ok: report.ok === true } : null }];
  });
}

export async function listSubSessions(parentId: string, signal?: AbortSignal): Promise<Result<SubSessionCard[]>> {
  try { return { ok: true, value: parseSubSessions(await requestGet<unknown>(sessionPath(parentId, '/sub-sessions'), signal)) }; }
  catch (error) { return { ok: false, error: toErrorMessage(error) }; }
}

export type SubSessionsChange = { parentId: string; childId?: string; running?: boolean; error?: string };
export function announceSubSessions(change: SubSessionsChange): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<SubSessionsChange>(SUB_SESSIONS_CHANGED_EVENT, { detail: change }));
}

/**
 * Start a child's run on its own saved model and permission mode. The run
 * request stays open for the whole run, so callers never wait on it: the
 * parent's cards follow the child through the change events and by polling.
 */
export function startSubSession(childId: string, parentId: string): void {
  announceSubSessions({ parentId, childId, running: true });
  void runSession(childId, { provider: 'real', mode: 'build' }).then(result =>
    announceSubSessions({ parentId, childId, running: false, ...(result.ok ? {} : { error: result.error }) }));
}

/** Create a sub-session of `parentId` with `brief` as its first message, then start its first run. */
export async function createSubSession(parentId: string, brief: string): Promise<Result<string>> {
  try {
    const created = await requestPost<{ id?: unknown }>('/api/sessions', { task: brief, parent_session_id: parentId }, AbortSignal.timeout(20000));
    const id = created?.id;
    if (!isSessionId(id)) throw new Error('invalid session response');
    startSubSession(id, parentId);
    return { ok: true, value: id };
  } catch (error) { return { ok: false, error: toErrorMessage(error) }; }
}

export function subSessionPhase(card: Pick<SubSessionCard, 'status' | 'available'>): SubSessionPhase {
  if (!card.available) return 'missing';
  switch (card.status) {
    case 'pending': return 'pending';
    case 'running': case 'stopping': case 'queued': return 'running';
    case 'completed': case 'needs_review': return 'done';
    case 'failed': case 'error': case 'provider_error': return 'failed';
    case 'stopped': case 'cancelled': return 'stopped';
    default: return 'waiting';
  }
}

export const SUB_SESSION_PHASE_LABELS: Record<SubSessionPhase, string> = {
  pending: '未开始', running: '运行中', done: '已完成', failed: '失败', waiting: '等待处理', stopped: '已停止', missing: '不可用',
};

/** The child's mark reuses the subagent symbol states (and their existing orbit motion while running). */
export function subSessionSymbolState(phase: SubSessionPhase): string | undefined {
  return phase === 'running' ? 'running' : phase === 'failed' ? 'failed' : phase === 'waiting' ? 'paused' : phase === 'stopped' || phase === 'missing' ? 'cancelled' : undefined;
}
