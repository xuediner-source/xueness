/** Fixed 4-stage expert pipeline (research -> plan -> implement -> review) with horizontal orbital stepper. */
import { useEffect, useRef, useState } from 'react';
import { startSessionPolling } from '../sessions/SessionPolling';
import { get, post } from '../../xuenessApi';
import { t as tr } from '../../i18n';
import { IconWorkflow } from '../../ui/icons';
import { OperationStatus } from '../shared';

export type ExpertPhaseState = { status: string; summary: string; error?: string };
export type ExpertRun = {
  id: string;
  session: string | null;
  task: string;
  root: string;
  permission_mode: string;
  status: string;
  phase: string;
  phases: Record<string, ExpertPhaseState>;
  created_at: number;
  updated_at: number;
  error?: string;
};

export const EXPERT_PHASES = [
  { id: 'research', label: '调研', summary: '调研纪要' },
  { id: 'plan', label: '计划', summary: '计划文本' },
  { id: 'implement', label: '实现', summary: '改动摘要' },
  { id: 'review', label: '审查', summary: '审查结论' },
] as const;

const EXPERT_ACTIVE = new Set(['running', 'paused']);

/** The run the panel shows: the session's active one, else the latest. */
export function selectExpertRun(runs: ExpertRun[]): ExpertRun | null {
  const active = runs.find((run) => EXPERT_ACTIVE.has(run.status));
  return active ?? runs[0] ?? null;
}

/** Phase pipeline states for tests and rendering, in fixed order. */
export function expertPhaseStates(run: Pick<ExpertRun, 'phases'>): { id: string; label: string; status: string }[] {
  return EXPERT_PHASES.map((phase) => ({
    id: phase.id,
    label: phase.label,
    status: run.phases[phase.id]?.status || 'pending',
  }));
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

type ExpertPanelRefresh = {
  sessionId: string | null;
  signal: AbortSignal;
  isCurrent: () => boolean;
  onRuns: (runs: ExpertRun[]) => void;
};

/** Refresh the expert view for one session (or all sessions when unbound). */
export async function refreshExpertPanel(options: ExpertPanelRefresh): Promise<void> {
  const query = options.sessionId ? `?session=${encodeURIComponent(options.sessionId)}` : '';
  const result = await get<{ expert_runs: ExpertRun[] }>(`/api/workflows/expert${query}`, options.signal);
  if (options.isCurrent()) options.onRuns(result.expert_runs);
}

export function ExpertPanel({ sessionId }: { sessionId: string | null }) {
  const [runs, setRuns] = useState<ExpertRun[]>([]);
  const [root, setRoot] = useState('');
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [pollTrigger, setPollTrigger] = useState(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!sessionId) { setRoot(''); return; }
    const controller = new AbortController();
    get<{ root: string }>(`/api/sessions/${encodeURIComponent(sessionId)}`, controller.signal)
      .then((s) => { if (mounted.current && !controller.signal.aborted) setRoot(s.root); })
      .catch(() => { /* start row stays hidden without a root */ });
    return () => { controller.abort(); };
  }, [sessionId]);

  useEffect(() => {
    setRuns([]);
    setError('');
    setLoaded(false);
  }, [sessionId]);

  const hasActiveExpert = runs.some((item) => EXPERT_ACTIVE.has(item.status));
  const shouldPoll = !loaded || hasActiveExpert;

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const refresh = async () => {
      if (!live || controller.signal.aborted) return;
      try {
        await refreshExpertPanel({
          sessionId,
          signal: controller.signal,
          isCurrent: () => live && !controller.signal.aborted,
          onRuns: (nextRuns) => { setRuns(nextRuns); setLoaded(true); },
        });
      } catch (e) {
        if (live && !controller.signal.aborted && !(e instanceof DOMException && e.name === 'AbortError')) {
          setError(errorText(e));
        }
      }
    };
    if (!shouldPoll) {
      void refresh();
      return () => { live = false; controller.abort(); };
    }
    const stop = startSessionPolling({ refresh, initialDelayMs: 0, visibleDelayMs: 2000 });
    return () => { live = false; stop(); controller.abort(); };
  }, [sessionId, shouldPoll, pollTrigger]);

  async function perform(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const run = selectExpertRun(runs);
  const terminal = Boolean(run && !EXPERT_ACTIVE.has(run.status));
  const phaseStates = run ? expertPhaseStates(run) : [];

  return (
    <div className="xn-operation-card xn-expert-card" aria-label={tr('专家工作流')}>
      <h3><IconWorkflow size={16} /> {tr('专家工作流')}</h3>
      <p className="xn-expert-intro">{tr('固定四阶段流水线：调研 → 计划 → 实现 → 审查，逐阶段推进并保留各阶段摘要。')}</p>
      {error && <p role="alert">{error}</p>}
      {sessionId && root && (
        <div className="xn-expert-start">
          <label>{tr('任务')}
            <input
              aria-label={tr('专家工作流任务')}
              value={task}
              maxLength={5000}
              placeholder={tr('描述要交给专家工作流完成的任务')}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="xn-operation-primary"
            disabled={busy || !task.trim()}
            onClick={() => void perform(async () => {
              await post<ExpertRun>('/api/workflows/expert', { task: task.trim(), root, ...(sessionId ? { session: sessionId } : {}) });
              if (mounted.current) { setTask(''); setPollTrigger((n) => n + 1); }
            })}
          >
            {tr('启动')}
          </button>
        </div>
      )}

      {run ? (
        <div className="xn-expert-run">
          <div className="xn-subtask-row">
            <code>{run.id.slice(0, 8)}</code>
            <OperationStatus status={run.status} />
            <span>{tr('许可模式')} {run.permission_mode}</span>
            {run.error && <p role="alert">{run.error}</p>}
          </div>
          <p className="xn-expert-task">{run.task}</p>

          <div className="xn-expert-stepper" aria-label={tr('四阶段流水线')}>
            {phaseStates.map((phase, idx) => {
              const state = run.phases[phase.id];
              const preview = state?.error || state?.summary || tr('等待执行');
              return (
                <div className="xn-expert-step" key={phase.id} data-status={phase.status}>
                  <div className="xn-expert-step__head">
                    <span className="xn-expert-step__orb" aria-hidden="true">0{idx + 1}</span>
                    {idx < phaseStates.length - 1 && <span className="xn-expert-step__connector" aria-hidden="true" />}
                  </div>
                  <div className="xn-expert-step__title">
                    <span>{tr(phase.label)}</span>
                    <OperationStatus status={phase.status} />
                  </div>
                  <div className="xn-expert-step__summary">{preview}</div>
                </div>
              );
            })}
          </div>

          {EXPERT_PHASES.map((phase) => {
            const state = run.phases[phase.id];
            if (!state || (!state.summary && !state.error)) return null;
            return (
              <details key={phase.id} className="xn-expert-phase-detail" open={run.phase === phase.id || Boolean(state.error)}>
                <summary>{tr(phase.summary)}</summary>
                {state.error && <p role="alert">{state.error}</p>}
                <pre>{state.summary}</pre>
              </details>
            );
          })}

          <div className="xn-operations-actions">
            <button type="button" disabled={busy || terminal} onClick={() => void perform(async () => { await post(`/api/workflows/expert/${encodeURIComponent(run.id)}/resume`, {}); if (mounted.current) setPollTrigger((n) => n + 1); })}>
              {tr('继续')}
            </button>
            <button type="button" className="xn-operation-danger" disabled={busy || terminal} onClick={() => void perform(async () => { await post(`/api/workflows/expert/${encodeURIComponent(run.id)}/stop`, {}); if (mounted.current) setPollTrigger((n) => n + 1); })}>
              {tr('停止')}
            </button>
          </div>
        </div>
      ) : (
        <p>{sessionId ? tr('当前会话暂无专家工作流；输入任务后启动。') : tr('选择会话后查看专家工作流。')}</p>
      )}
    </div>
  );
}
