/**
 * The brief dialog behind the conversation header's 「新建子会话…」
 * (`sessions.sub_sessions`). It loads when the user opens it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../i18n';
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';
import { useModalFocusScope } from '../shared';
import { createSubSession } from './subSessionsApi';

const BRIEF_MAX = 5000;

export function SubSessionDialog({ parentId, returnFocusTo = null, onClose, onCreated }: { parentId: string; returnFocusTo?: HTMLElement | null; onClose: () => void; onCreated?: () => void }): React.JSX.Element {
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
