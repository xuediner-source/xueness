/**
 * A parent's sub-sessions at the end of its conversation (`sessions.sub_sessions`):
 * one compact card each — the child's symbol mark, title, status and the
 * excerpt it reported back — with 开始 for a child nobody has started yet
 * (one the model proposed) and 打开 to go to it. The list is re-read when the
 * parent changes, when a child is created or started here, and every few
 * seconds while a child is running.
 */
import React, { useEffect, useState } from 'react';
import { t as tr, useLocale } from '../../i18n';
import { subagentSymbol } from './subagentRows';
import { listSubSessions, startSubSession, subSessionPhase, subSessionSymbolState, SUB_SESSION_PHASE_LABELS, SUB_SESSIONS_CHANGED_EVENT,
  type SubSessionCard, type SubSessionsChange } from './subSessionsApi';
import './sub-sessions.css';

const POLL_MS = 4000;
type LocalRun = { running: boolean; error?: string };

export function SubSessionCards({ sessionId, revision, disabled = false, onOpen }: {
  sessionId: string;
  /** Changes whenever the parent's snapshot does, so the list follows it. */
  revision: string;
  disabled?: boolean;
  onOpen: (id: string) => void;
}): React.JSX.Element | null {
  useLocale();
  const [cards, setCards] = useState<{ parentId: string; items: SubSessionCard[] }>({ parentId: sessionId, items: [] });
  const [tick, setTick] = useState(0);
  // Runs started from this window: shown as running at once, and a refused start keeps its reason.
  const [local, setLocal] = useState<Record<string, LocalRun>>({});
  useEffect(() => {
    const controller = new AbortController();
    void listSubSessions(sessionId, controller.signal).then(result => {
      if (!controller.signal.aborted && result.ok) setCards({ parentId: sessionId, items: result.value });
    });
    return () => controller.abort();
  }, [sessionId, revision, tick]);
  useEffect(() => {
    const changed = (event: Event) => {
      const change = (event as CustomEvent<SubSessionsChange>).detail;
      if (change?.parentId !== sessionId) return;
      if (change.childId) setLocal(previous => ({ ...previous, [change.childId!]: { running: change.running === true, ...(change.error ? { error: change.error } : {}) } }));
      setTick(value => value + 1);
    };
    window.addEventListener(SUB_SESSIONS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(SUB_SESSIONS_CHANGED_EVENT, changed);
  }, [sessionId]);
  const items = cards.parentId === sessionId ? cards.items : [];
  const phaseOf = (card: SubSessionCard) => local[card.id]?.running && subSessionPhase(card) === 'pending' ? 'running' : subSessionPhase(card);
  const running = items.some(card => phaseOf(card) === 'running');
  useEffect(() => {
    if (!running) return;
    let timer: number | null = null;
    const start = () => {
      if (timer !== null || (typeof document !== 'undefined' && document.hidden)) return;
      timer = window.setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) setTick(value => value + 1);
      }, POLL_MS);
    };
    const stop = () => {
      if (timer !== null) { window.clearInterval(timer); timer = null; }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setTick(value => value + 1);
        start();
      }
    };
    start();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [running]);
  if (!items.length) return null;
  return <section className="xn-sub-sessions" aria-label={tr('子会话', 'list')} data-testid="sub-session-cards">
    <h3 className="xn-sub-sessions__heading">{tr('子会话', 'list')}</h3>
    {items.map(card => {
      const phase = phaseOf(card), error = phase === 'pending' ? local[card.id]?.error : undefined;
      return <article key={card.id} className="xn-sub-session-card" data-phase={phase} data-testid={`sub-session-card-${card.id}`}>
        <span className="xn-zc-subagent__symbol" data-task-status={subSessionSymbolState(phase)} aria-hidden="true">{subagentSymbol(card.id)}</span>
        <div className="xn-sub-session-card__text">
          <span className="xn-sub-session-card__title">{card.title || card.brief || tr('未命名任务')}</span>
          <span className="xn-sub-session-card__meta">
            <span>{tr('子会话')}</span>
            <span className="xn-sub-session-card__status">{tr(SUB_SESSION_PHASE_LABELS[phase])}</span>
            {card.origin === 'model' && <span>{tr('由模型提议')}</span>}
          </span>
          {card.report?.text && <p className="xn-sub-session-card__report">{card.report.text}</p>}
          {error && <p className="xn-sub-session-dialog__error" role="alert">{error}</p>}
        </div>
        <div className="xn-sub-session-card__actions">
          {phase === 'pending' && <button type="button" className="xn-btn xn-btn--sm xn-btn--primary" data-testid={`sub-session-start-${card.id}`}
            disabled={disabled} onClick={() => startSubSession(card.id, sessionId)}>{tr('开始')}</button>}
          {card.available && <button type="button" className="xn-btn xn-btn--sm xn-btn--secondary" data-testid={`sub-session-open-${card.id}`}
            onClick={() => onOpen(card.id)}>{tr('打开')}</button>}
        </div>
      </article>;
    })}
  </section>;
}
