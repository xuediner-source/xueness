/**
 * A parent's sub-sessions at the end of its conversation (`sessions.sub_sessions`):
 * one compact card each — the child's symbol mark, title, status and the
 * excerpt it reported back — with 开始 for a child nobody has started yet
 * (one the model proposed) and 打开 to go to it. The list is re-read when the
 * parent changes, when a child is created or started here, and every few
 * seconds while a child is running.
 */
import React, { useEffect, useRef, useState } from 'react';
import { t as tr, useLocale } from '../../i18n';
import { subagentSymbol } from './subagentRows';
import { canAdmitSessionFollowup, sessionFollowupProof } from './CommandReceiptRecovery';
import type { SessionCommandClient } from './commandClient';
import { loadSession } from './sessionReadApi';
import { queueTurn } from './sessionWriteApi';
import { listSubSessions, startSubSession, subSessionPhase, subSessionSymbolState, SUB_SESSION_PHASE_LABELS, SUB_SESSIONS_CHANGED_EVENT,
  type SubSessionCard, type SubSessionsChange } from './subSessionsApi';
import './sub-sessions.css';

const POLL_MS = 4000;
type LocalRun = { running: boolean; error?: string };

function ChildQueueMessage({ id, running, commands }: { id: string; running: boolean; commands: SessionCommandClient }) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!running && !draft && !feedback) return null;
  const current = () => mounted.current && commands.isEffective();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!running || sending || !draft.trim() || !current()) return;
    setSending(true);
    setFeedback('');
    try {
      const snapshot = await loadSession(id);
      if (!snapshot.ok) throw new Error(snapshot.error);
      const turn = snapshot.value.active_turn_id;
      if (snapshot.value.status !== 'running' || !turn) throw new Error(tr('子会话当前轮次已结束'));
      const proof = sessionFollowupProof(snapshot.value);
      if (!canAdmitSessionFollowup(commands, id, proof, current)) throw new Error(tr('命令结果仍未确认，请勿重复提交。'));
      const result = await queueTurn(id, draft.trim(), undefined, commands, proof ? { proof, current } : undefined, turn);
      if (!result.ok) throw new Error(result.error);
      setDraft('');
      setFeedback(tr('已加入子会话队列'));
    } catch (error) { setFeedback(error instanceof Error ? error.message : String(error)); }
    finally { setSending(false); }
  };
  return <form className="xn-sub-session-card__message" onSubmit={submit}>
    {(running || draft) && <><input className="xn-input" aria-label={tr('给子会话发消息')} placeholder={tr('给子会话发消息')}
      maxLength={5000} value={draft} disabled={sending} onChange={e => { setDraft(e.target.value); setFeedback(''); }} />
      <button type="submit" className="xn-btn xn-btn--sm xn-btn--secondary" disabled={!running || sending || !draft.trim()}>{tr('排入队列')}</button></>}
    {feedback && <span role="status">{feedback}</span>}
  </form>;
}

export function SubSessionCards({ sessionId, revision, commands, disabled = false, onOpen }: {
  sessionId: string;
  commands: SessionCommandClient;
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
          {card.available && <ChildQueueMessage id={card.id} running={phase === 'running'} commands={commands} />}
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
