/** The transcript of a split pane or of the phone page: the live window, what has left it, and the way further back. */
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { t as tr } from '../../i18n';
import { TranscriptHistory, type LoadPage, type Project } from './transcriptHistory';
import type { ConversationSnapshot, TimelineRow } from './workbenchTypes';

export function useTranscriptHistory({ snapshot, project, load, running }: {
  snapshot: ConversationSnapshot | null; project: Project;
  /** Absent where the host offers no pages further back. */ load?: LoadPage; running: boolean;
}): { rows: TimelineRow[]; hasOlder: boolean; loading: boolean; error: string; loadOlder(): void } {
  const [history] = useState(() => new TranscriptHistory()), [version, redraw] = useReducer((value: number) => value + 1, 0);
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), alive = useRef(true);
  const sessionId = snapshot?.session.id ?? null, shown = useRef(sessionId);
  shown.current = sessionId;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setLoading(false); setError(''); }, [sessionId]);
  // Taking in the same snapshot twice changes nothing.
  const rows = useMemo(() => snapshot ? history.accept(snapshot, project(snapshot)) : [], [history, snapshot, project, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const revision = snapshot?.window?.messageRevision;
  useEffect(() => {
    if (load && !running && revision) void history.reread(load, project).then(changed => { if (changed && alive.current) redraw(); }, () => undefined);
  }, [history, load, project, running, revision]);
  const loadOlder = useCallback(() => {
    if (!load || loading) return;
    const id = shown.current, current = (): boolean => alive.current && shown.current === id;
    setLoading(true); setError('');
    void history.loadOlder(load, project, current).catch((cause: unknown) => cause instanceof Error ? cause.message : String(cause)).then(problem => {
      if (!current()) return;
      setLoading(false); setError(problem ?? ''); redraw();
    });
  }, [history, load, project, loading]);
  return { rows, hasOlder: history.hasOlder && snapshot !== null, loading, error, loadOlder };
}

/** The button above the first message on the page. */
export function OlderMessages({ hasOlder, loading, error, onLoad }: { hasOlder: boolean; loading: boolean; error: string; /** Absent: they can only be read elsewhere. */ onLoad?(): void }): React.JSX.Element | null {
  if (!hasOlder && !loading && !error) return null;
  return <div className="xn-session-history-older" data-testid="conversation-load-older">
    {hasOlder && (onLoad ? <button type="button" className="xn-zc-retry-btn" disabled={loading} aria-busy={loading} onClick={onLoad}>{tr(loading ? '正在加载更早的消息…' : '加载更早的消息')}</button>
      : <p>{tr('更早的消息没有载入，请在那台电脑的 Xueness 里查看。')}</p>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}
