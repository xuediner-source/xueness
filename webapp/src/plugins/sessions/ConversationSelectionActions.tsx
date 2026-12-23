import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t as tr } from '../../i18n';
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';
import './prompt-refine.css';

export type ConversationTextSelection = {
  text: string;
  turnId: string;
  rowKey: string;
  rowKind: string;
  rowSeq: number;
  overLimit?: boolean;
  /** What the reader wrote about the selected text. */
  note?: string;
};

const MAX_SELECTION_LENGTH = 8_000;
const MAX_NOTE_LENGTH = 2_000;

function measureSelection(text: string, overLimit: boolean): DOMRect | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const selectedText = selection.toString().trim();
  if (overLimit ? !selectedText.startsWith(text.trim()) : selectedText !== text.trim()) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return rect.width > 0 || rect.height > 0 ? rect : null;
}

export function ConversationSelectionActions({
  selection,
  sideActionDisabled = false,
  onAdd,
  onAsk,
}: {
  selection: ConversationTextSelection;
  sideActionDisabled?: boolean;
  onAdd: (selection: ConversationTextSelection) => void;
  onAsk: (selection: ConversationTextSelection) => void;
}): React.JSX.Element | null {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState('');
  const [closed, setClosed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Typing the note takes the selection away from the page; the box stays where it was opened.
    if (writing) return;
    const refresh = () => setRect(measureSelection(selection.text, selection.overLimit === true));
    refresh();
    window.addEventListener('resize', refresh);
    window.addEventListener('scroll', refresh, true);
    document.addEventListener('selectionchange', refresh);
    return () => {
      window.removeEventListener('resize', refresh);
      window.removeEventListener('scroll', refresh, true);
      document.removeEventListener('selectionchange', refresh);
    };
  }, [selection, writing]);
  useLayoutEffect(() => {
    if (!writing) return;
    // An empty box closes with a click elsewhere; one with words in it waits for the person to decide.
    const outside = (event: PointerEvent) => { if (!note.trim() && !box.current?.contains(event.target as Node)) setClosed(true); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [writing, note]);

  if (!rect || closed || typeof document === 'undefined') return null;
  const tooLong = selection.overLimit === true || selection.text.length > MAX_SELECTION_LENGTH;
  const width = Math.min(writing ? 310 : 372, window.innerWidth - 24), height = writing ? 176 : 46;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2));
  const preferredTop = rect.top - height;
  const top = preferredTop >= 12 ? preferredTop : Math.min(window.innerHeight - height - 6, rect.bottom + 8);
  const add = () => { const text = note.trim(); if (!text) return; setClosed(true); onAdd({ ...selection, note: text }); };

  return createPortal(
    <div
      ref={box}
      className="xn-selection-actions"
      data-testid="conversation-selection-actions"
      data-conversation-selection-tooltip="true"
      data-writing={writing || undefined}
      role={writing ? 'dialog' : 'toolbar'}
      aria-label={writing ? tr('写批注') : tr('选中文本操作')}
      style={writing ? { left, top, width } : { left, top }}
      onPointerDown={event => { if (!writing) event.preventDefault(); }}
      onMouseDown={event => { if (!writing) event.preventDefault(); }}
    >
      {writing ? (
        <div className="xn-selection-note">
          <blockquote>{selection.text}</blockquote>
          <textarea autoFocus aria-label={tr('批注')} placeholder={tr('想说什么？例如：这里换个做法')} value={note} maxLength={MAX_NOTE_LENGTH} rows={2}
            onChange={event => setNote(event.target.value)}
            onKeyDown={event => {
              if (isImeComposingEvent(event)) return;
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setClosed(true); }
              else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); add(); }
            }} />
          <div>
            <button type="button" className="xn-btn xn-btn--ghost xn-btn--sm" onClick={() => setClosed(true)}>{tr('取消')}</button>
            <button type="button" className="xn-btn xn-btn--primary xn-btn--sm" disabled={!note.trim()} onClick={add}>{tr('加入输入框')}</button>
          </div>
        </div>
      ) : tooLong ? (
        <span className="xn-selection-actions__limit" role="status">{tr('选中的文本过长')}</span>
      ) : (
        <>
          <button type="button" data-conversation-selection-action="note" onClick={() => setWriting(true)}>{tr('写批注')}</button>
          <span aria-hidden="true" className="xn-selection-actions__divider" />
          <button type="button" data-conversation-selection-action="add-to-task"
            onClick={() => onAdd(selection)}>{tr('添加到当前任务')}</button>
          <span aria-hidden="true" className="xn-selection-actions__divider" />
          <button type="button" data-conversation-selection-action="ask-in-side-chat"
            disabled={sideActionDisabled}
            title={sideActionDisabled ? tr('当前运行结束后才能打开辅助对话。') : undefined}
            onClick={() => { if (!sideActionDisabled) onAsk(selection); }}>{tr('在辅助对话中提问')}</button>
        </>
      )}
    </div>,
    document.body,
  );
}
