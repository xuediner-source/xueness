/**
 * Conversation-header controls for sub-sessions (`sessions.sub_sessions`):
 * the ⋯ menu's 「新建子会话…」 with its brief dialog, and the
 * 「来自「父会话」」 link a sub-session shows back to its parent. Creating a
 * child starts its first run (the user asked for it) and stays on the parent,
 * whose card for the child follows the run.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitFork } from 'lucide-react';
import { t as tr, tf, useLocale } from '../../i18n';
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';
import type { SessionSummary, WorkbenchSession } from '../../xuenessWorkbench';
import { createSubSession, isSessionId } from './subSessionsApi';
import { useModalFocusScope } from '../shared';
import './sub-sessions.css';

const BRIEF_MAX = 5000;

/** Whether `session` may take a new sub-session from the header: local, and not itself a sub-session. */
export function canStartSubSession(session: WorkbenchSession): boolean {
  return !session.sub_session_of && !session.remote_connection;
}

function SubSessionDialog({ parentId, returnFocusTo, onClose, onCreated }: { parentId: string; returnFocusTo: HTMLElement | null; onClose: () => void; onCreated?: () => void }): React.JSX.Element {
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useModalFocusScope({ open: true, dialogRef, initialFocusRef: inputRef, returnFocusTo });
  const value = brief.trim();
  const submit = async () => {
    if (!value || busy) return;
    setBusy(true); setError('');
    const result = await createSubSession(parentId, value);
    if (!mountedRef.current) return;
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    onClose(); onCreated?.();
  };
  return <div className="xn-dialog-overlay" role="presentation" onClick={event => { event.stopPropagation(); if (!busy) onClose(); }}>
    <div ref={dialogRef} tabIndex={-1} className="xn-dialog xn-sub-session-dialog" role="dialog" aria-modal="true" aria-label={tr('新建子会话')} data-testid="sub-session-dialog"
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' && !isImeComposingEvent(event) && !busy) { event.preventDefault(); onClose(); }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeComposingEvent(event)) { event.preventDefault(); void submit(); }
      }}>
      <h2 className="xn-dialog__title">{tr('新建子会话')}</h2>
      <p className="xn-sub-session-dialog__hint">{tr('子会话是同一工作区里的独立会话，显示在当前会话下方。创建后立即用当前会话的模型开始运行（完全访问权限不会继承），结束时把结果摘要报告回这里。')}</p>
      <textarea ref={inputRef} className="xn-dialog__input xn-sub-session-dialog__brief" aria-label={tr('子会话任务')} data-testid="sub-session-brief"
        placeholder={tr('写清楚子会话要完成的任务，它只能看到这里写的内容。')} maxLength={BRIEF_MAX} value={brief} disabled={busy}
        onChange={event => setBrief(event.target.value)} />
      {error && <p className="xn-sub-session-dialog__error" role="alert">{error}</p>}
      <div className="xn-dialog__actions">
        <button type="button" className="xn-btn xn-btn--md xn-btn--secondary" disabled={busy} onClick={onClose}>{tr('取消')}</button>
        <button type="button" className="xn-btn xn-btn--md xn-btn--primary" data-testid="sub-session-create" disabled={!value || busy}
          onClick={() => void submit()}>{tr(busy ? '正在创建…' : '创建并开始')}</button>
      </div>
    </div>
  </div>;
}

/** 「新建子会话…」 in the conversation header's ⋯ menu. The dialog renders outside the menu, which closes on click. */
export function NewSubSessionMenuItem({ session, disabled = false, onCreated }: { session: WorkbenchSession; disabled?: boolean; onCreated?: () => void }): React.JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const close = () => { setOpen(false); };
  return <>
    <button type="button" className="xn-conv-header__action" data-testid="sub-session-new" disabled={disabled}
      onClick={event => {
        opener.current = event.currentTarget.closest('.xn-conv-header__more')?.querySelector<HTMLElement>(':scope > summary')
          ?? event.currentTarget;
        setOpen(true);
      }}>
      <GitFork size={14} aria-hidden="true" /><span>{tr('新建子会话…')}</span></button>
    {open && createPortal(<SubSessionDialog parentId={session.id} returnFocusTo={opener.current} onClose={close} onCreated={onCreated} />, document.body)}
  </>;
}

/** A sub-session's way back: 「来自「父会话标题」」 in its header. */
export function SubSessionOrigin({ session, sessions, onOpen }: { session: WorkbenchSession; sessions: readonly SessionSummary[]; onOpen: (id: string) => void }): React.JSX.Element | null {
  useLocale();
  const parentId = session.sub_session_of?.parentId;
  if (!isSessionId(parentId)) return null;
  const parent = sessions.find(item => item.id === parentId);
  const title = parent?.title || parent?.task || tr('父会话');
  return <button type="button" className="xn-sub-session-origin" data-testid="sub-session-origin" title={title} onClick={() => onOpen(parentId)}>
    {tf('来自「{0}」', [title])}</button>;
}
