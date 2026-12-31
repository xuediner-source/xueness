/**
 * Going back to one message: the files that were changed since then, the conversation since then, or both. It says first
 * what would happen; a file that was changed again by somebody else is never overwritten.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { t as tr, tf, useLocale } from '../../i18n';
import { shouldDismissModalOnEscape, useModalFocusScope } from '../shared';
import { filesChangedSince, type FileRewindPreview } from '../files/fileRewindApi';
import { FileChip } from '../../ui/FileChip';
import { toolPathDisplay } from './toolPathDisplay';
import type { User } from './conversationTypes';
import './rewind.css';

export type RewindChoice = { files: boolean; conversation: boolean };
const SHOWN = 6;

export default function RewindDialog({ row, sessionId, workspaceRoot, filesAvailable, onReturn, onClose }: {
  row: User; sessionId: string; workspaceRoot?: string; filesAvailable: boolean; onReturn(row: User, choice: RewindChoice): Promise<boolean>; onClose(): void;
}) {
  useLocale();
  const [preview, setPreview] = React.useState<FileRewindPreview | null>(null), [unread, setUnread] = React.useState(''), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const box = React.useRef<HTMLElement>(null), cancel = React.useRef<HTMLButtonElement>(null), title = React.useId();
  useModalFocusScope({ open: true, dialogRef: box, initialFocusRef: cancel });
  React.useEffect(() => {
    if (!filesAvailable) return;
    const request = new AbortController();
    void filesChangedSince(sessionId, row.messageId!, request.signal).then(value => { if (!request.signal.aborted) setPreview(value); }, reason => { if (!request.signal.aborted) setUnread(reason instanceof Error ? reason.message : String(reason)); });
    return () => request.abort();
  }, [filesAvailable, sessionId, row.messageId]);
  const ready = !filesAvailable || preview !== null || unread !== '', files = preview?.files ?? [], changed = files.filter(file => file.conflict), restorable = files.length > 0 && !changed.length;
  const go = async (choice: RewindChoice) => {
    setBusy(true); setError('');
    try { if (await onReturn(row, choice)) onClose(); else setError(tr('操作没有完成，请刷新后重试。')); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const named = (path: string): string => toolPathDisplay(path, workspaceRoot).name;
  return createPortal(<div className="xn-confirm-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={box} className="xn-confirm-dialog xn-rewind" role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} data-testid="rewind-dialog"
      onKeyDown={event => { if (event.key !== 'Escape' || !shouldDismissModalOnEscape(event, busy)) return; event.preventDefault(); event.stopPropagation(); onClose(); }}>
      <h3 id={title} className="xn-confirm-dialog__title">{tr('回到这条消息')}</h3>
      <blockquote className="xn-rewind__message">{(row.displayText ?? row.text).trim()}</blockquote>
      <div className="xn-rewind__files" data-ready={ready || undefined} aria-busy={!ready}>
        {!ready ? <p>{tr('正在查看之后改过的文件…')}</p>
          : unread ? <p role="alert">{tf('读不到文件的修改记录，只能回退对话：{0}', [unread])}</p>
          : !filesAvailable ? null
          : !files.length ? <p>{tr('这条消息之后没有改过文件。')}</p>
          : <><p>{changed.length ? tf('{0} 之后又被改过，为了不盖掉那些改动，文件不能一起还原。', [changed.slice(0, 3).map(file => named(file.path)).join('、')]) : tf('会还原 {0} 个文件：', [files.length])}</p>
            <ul>{files.slice(0, SHOWN).map(file => { const at = toolPathDisplay(file.path, workspaceRoot); return <li key={file.path} data-conflict={file.conflict || undefined}><FileChip name={at.name} dir={at.dir} title={at.full} />{restorable && file.action === 'delete' && <small>{tr('（删除新建的文件）')}</small>}</li>; })}
              {files.length > SHOWN && <li><small>{tf('还有 {0} 个', [files.length - SHOWN])}</small></li>}</ul>
            {restorable && <small>{tr('只包括它用文件工具改的；用命令改的文件不在记录里。')}</small>}</>}
      </div>
      <p className="xn-rewind__what">{tr('回退对话会去掉这条消息和之后的全部内容，原话放回输入框。')}</p>
      {error && <p className="xn-rewind__error" role="alert">{error}</p>}
      <div className="xn-confirm-dialog__actions">
        <button ref={cancel} type="button" className="xn-confirm-dialog__btn" disabled={busy} onClick={onClose}>{tr('取消')}</button>
        {restorable && <button type="button" className="xn-confirm-dialog__btn" disabled={busy} data-testid="rewind-files" onClick={() => void go({ files: true, conversation: false })}>{tr('只还原文件')}</button>}
        <button type="button" className={`xn-confirm-dialog__btn${restorable ? '' : ' xn-confirm-dialog__btn--primary'}`} disabled={busy || !ready} data-testid="rewind-conversation" onClick={() => void go({ files: false, conversation: true })}>{tr('只回退对话')}</button>
        {restorable && <button type="button" className="xn-confirm-dialog__btn xn-confirm-dialog__btn--primary" disabled={busy} data-testid="rewind-both" onClick={() => void go({ files: true, conversation: true })}>{tr('都回退')}</button>}
      </div>
    </section>
  </div>, document.body);
}
