/**
 * Conversation-header controls for sub-sessions (`sessions.sub_sessions`):
 * the ⋯ menu's 「新建子会话…」 with its brief dialog, and the
 * 「来自「父会话」」 link a sub-session shows back to its parent. Creating a
 * child starts its first run (the user asked for it) and stays on the parent,
 * whose card for the child follows the run.
 */
import React, { lazy, Suspense, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitFork } from 'lucide-react';
import { t as tr, tf, useLocale } from '../../i18n';
import type { SessionSummary, WorkbenchSession } from '../../xuenessWorkbench';
import { isSessionId } from './subSessionIds';
import './sub-sessions.css';

// The brief dialog and the create call load when the user opens it.
const SubSessionDialog = lazy(() => import('./SubSessionDialog').then(module => ({ default: module.SubSessionDialog })));

/** Whether `session` may take a new sub-session from the header: local, and not itself a sub-session. */
export function canStartSubSession(session: WorkbenchSession): boolean {
  return !session.sub_session_of && !session.remote_connection;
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
    {open && createPortal(<Suspense fallback={null}><SubSessionDialog parentId={session.id} returnFocusTo={opener.current} onClose={close} onCreated={onCreated} /></Suspense>, document.body)}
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
