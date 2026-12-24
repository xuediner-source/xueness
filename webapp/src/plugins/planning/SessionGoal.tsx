import { useState } from 'react';
import { del, post } from '../../xuenessApi';
import { t, tf } from '../../i18n';
import './SessionGoal.css';

export type SessionGoalHistoryEntry = {
  action: 'set' | 'replace' | 'clear' | 'achieved' | 'complete' | 'pause' | 'resume' | 'blocked' | 'budget_limited' | 'needs_review' | 'amend' | 'budget';
  at: string;
  text?: string;
  source?: string;
};

export type SessionGoalRecord = {
  id?: string;
  summaryTitle?: string;
  text: string;
  status: 'active' | 'paused' | 'blocked' | 'budget_limited' | 'needs_review' | 'complete' | 'achieved' | 'cleared';
  setAt: string;
  updatedAt: string;
  history: SessionGoalHistoryEntry[];
  budget?: { maxRounds?: number; maxWallSeconds?: number; maxTokens?: number };
  runtime?: { reason?: string; rounds?: number; elapsedSeconds?: number; reportedTokens?: number };
  /** Why there is no verdict, when the independent check itself failed or ran out of time. */
  verification?: { passed?: boolean; kind?: string; reason?: string };
  /** Set by persistent mode from the message itself (planning.persistent_mode). */
  mode?: 'persistent';
};

const STATUS_LABEL: Record<SessionGoalRecord['status'], string> = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  budget_limited: '达到预算',
  needs_review: '待复核',
  complete: '已完成',
  achieved: '已达成',
  cleared: '已清除',
};

const ACTION_LABEL: Record<SessionGoalHistoryEntry['action'], string> = {
  set: '设为目标',
  replace: '替换目标',
  clear: '清除目标',
  achieved: '达成目标',
  complete: '完成目标',
  pause: '暂停目标',
  resume: '继续目标',
  blocked: '目标受阻',
  budget_limited: '达到目标预算',
  needs_review: '核验没有结论',
  amend: '补充要求',
  budget: '调整目标预算',
};

/** A check without a verdict is neither done nor failed work; the bar says which of the two happened. */
function statusLabel(goal: SessionGoalRecord): string {
  if (goal.status !== 'needs_review') return STATUS_LABEL[goal.status];
  return goal.verification?.kind === 'verifier_timeout' ? '核验超时，待复核' : goal.verification?.kind === 'verifier_error' ? '核验失败，待复核' : STATUS_LABEL.needs_review;
}

const minutes = (seconds: number): string => seconds < 60 ? tf('{0} 秒', [Math.round(seconds)]) : tf('{0} 分钟', [Math.round(seconds / 60)]);
/** What a persistent task has used so far; the larger share of a limit fills the line under the bar. */
function persistentProgress(goal: SessionGoalRecord): { text: string; share: number } {
  const rounds = goal.runtime?.rounds ?? 0, seconds = goal.runtime?.elapsedSeconds ?? 0;
  const share = Math.max(goal.budget?.maxRounds ? rounds / goal.budget.maxRounds : 0, goal.budget?.maxWallSeconds ? seconds / goal.budget.maxWallSeconds : 0);
  return { text: rounds ? tf('{0} 轮 · {1}', [rounds, minutes(seconds)]) : t('第 1 轮'), share: Math.min(1, share) };
}
const stamp = (at: string): string => { const date = new Date(at); return Number.isNaN(date.valueOf()) ? at : date.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

/** 会话目标的一行徽标：摘要只显示状态与文本，展开后查看完整目标、变更历史和清除。 */
export function SessionGoal({ sessionId, goal, disabled, running, onChanged }: {
  sessionId: string;
  goal?: SessionGoalRecord | null;
  disabled?: boolean;
  running?: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A cleared goal leaves the conversation without a one-line reminder to show.
  if (!goal || goal.status === 'cleared') return null;
  const clear = async () => {
    setBusy(true);
    setError('');
    try {
      await del(`/api/sessions/${encodeURIComponent(sessionId)}/goal`);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('清除失败'));
    } finally {
      setBusy(false);
    }
  };
  const transition = async (action: 'pause' | 'resume') => {
    setBusy(true);
    setError('');
    try {
      await post(`/api/sessions/${encodeURIComponent(sessionId)}/goal`, { action });
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('更新失败'));
    } finally {
      setBusy(false);
    }
  };
  const lasting = goal.mode === 'persistent', progress = lasting ? persistentProgress(goal) : null;
  const canPause = goal.status === 'active';
  const stopped = ['paused', 'blocked', 'budget_limited', 'needs_review'].includes(goal.status);
  // Persistent work goes on with the next message, with fresh limits; there is nothing to switch on first.
  const canResume = stopped && !lasting;
  return (
    <details className="xn-session-goal" data-status={goal.status} data-mode={goal.mode} data-testid="session-goal">
      <summary className="xn-session-goal__bar">
        {lasting && <svg className="xn-session-goal__wave" viewBox="0 0 24 16" width="24" height="16" aria-hidden="true"><path d="M-8 8c1.3-4 2.7-4 4 0s2.7 4 4 0 2.7-4 4 0 2.7 4 4 0 2.7-4 4 0 2.7 4 4 0 2.7-4 4 0 2.7 4 4 0 2.7-4 4 0" /></svg>}
        <span className="xn-session-goal__label">{t(lasting ? '持续' : '会话目标')}</span>
        <span className="xn-session-goal__text" title={goal.text}>{goal.summaryTitle || goal.text}</span>
        {progress && <span className="xn-session-goal__progress">{progress.text}</span>}
        <span className="xn-session-goal__status">{t(lasting && goal.status === 'active' && !running ? '等你' : statusLabel(goal))}</span>
        {progress && goal.status === 'active' && <span className="xn-session-goal__meter" style={{ transform: `scaleX(${progress.share})` }} aria-hidden="true" />}
      </summary>
      <div className="xn-session-goal__body">
        <p className="xn-session-goal__full">{goal.text}</p>
        {goal.history.length > 0 && (
          <ul className="xn-session-goal__history">
            {goal.history.slice(-6).reverse().map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <span>{t(ACTION_LABEL[entry.action] ?? entry.action)}</span>
                <time dateTime={entry.at}>{stamp(entry.at)}</time>
              </li>
            ))}
          </ul>
        )}
        <p className="xn-session-goal__scope">
          {lasting ? goal.budget?.maxRounds && goal.budget.maxWallSeconds
            ? tf('最多 {0} 轮、{1} 分钟；每轮结束由独立核验判断是否真的完成。', [goal.budget.maxRounds, Math.round(goal.budget.maxWallSeconds / 60)]) : t('每轮结束由独立核验判断是否真的完成。')
            : t('目标受轮次和时间预算限制；完成需要独立核验与交付检查。')}
          {lasting && stopped && ' ' + t('发下一条消息就会接着做，上限重新计算。')}
        </p>
        {goal.runtime?.reason && <p className="xn-session-goal__reason">{goal.runtime.reason}</p>}
        {canPause && <button className="xn-session-goal__button" type="button"
          disabled={disabled || busy} onClick={() => void transition('pause')}>
          {t(busy ? '更新中…' : '暂停目标')}
        </button>}
        {canResume && <button className="xn-session-goal__button" type="button"
          disabled={disabled || running || busy} onClick={() => void transition('resume')}>
          {t(busy ? '更新中…' : '继续目标')}
        </button>}
        <button className="xn-session-goal__button" type="button" disabled={disabled || running || busy} onClick={() => void clear()}>
          {t(busy ? '清除中…' : '清除目标')}
        </button>
        {error && <p className="xn-session-goal__error" role="alert">{error}</p>}
      </div>
    </details>
  );
}
