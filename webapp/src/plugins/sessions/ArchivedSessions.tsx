import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ListChecks, LoaderCircle, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { restoreSession, type ArchivedSummary } from '../../xuenessWorkbench';
import { t as tr, tf } from '../../i18n';
import { shouldDismissModalOnEscape, useModalFocusScope } from '../shared';
import { deleteArchived, deleteArchivedSession, listArchivedPage } from './archiveApi';
import './ArchivedSessions.css';

const nameOf = (entry: ArchivedSummary): string => entry.title || entry.task || tr('未命名任务');

function DeleteDialog({ title, note, busy, busyLabel, stoppable = false, error, returnFocusTo, onCancel, onConfirm, children }: {
  title: string; note: string; busy: boolean; busyLabel: string; /** Can be stopped while it runs. */ stoppable?: boolean; error: string; returnFocusTo?: HTMLElement | null;
  onCancel(): void; onConfirm(): void; children: React.ReactNode;
}): React.JSX.Element {
  const titleId = useId(), descriptionId = useId();
  const dialogRef = useRef<HTMLElement | null>(null), cancelRef = useRef<HTMLButtonElement | null>(null);
  useModalFocusScope({ open: true, dialogRef, initialFocusRef: cancelRef, returnFocusTo });
  return <div className="xn-dialog-overlay" role="presentation" data-testid="xn-archived-delete-backdrop"
    onClick={event => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <section ref={dialogRef} className="xn-dialog xn-archive-delete-dialog" role="alertdialog" aria-modal="true"
      aria-labelledby={titleId} aria-describedby={descriptionId} aria-busy={busy} tabIndex={-1}
      onKeyDown={event => { if (shouldDismissModalOnEscape(event, busy)) { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
      <h2 id={titleId} className="xn-dialog__title">{title}</h2>
      {children}
      <p id={descriptionId}>{note}</p>
      {error && <p className="xn-sidebar-archived__error" role="alert">{error}</p>}
      <div className="xn-dialog__actions">
        <button ref={cancelRef} type="button" className="xn-btn xn-btn--md xn-btn--secondary" data-testid="xn-archived-delete-cancel"
          disabled={busy && !stoppable} onClick={onCancel}>{tr(busy && stoppable ? '停下' : '取消')}</button>
        <button type="button" className="xn-btn xn-btn--md xn-archive-delete-dialog__confirm" data-testid="xn-archived-delete-confirm"
          disabled={busy} onClick={onConfirm}>{busy ? <LoaderCircle size={15} className="xn-archived-spinner" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
          <span role={busy ? 'status' : undefined}>{busy ? busyLabel : tr('永久删除')}</span></button>
      </div>
    </section>
  </div>;
}

export function ArchivedSessionDeleteDialog({ entry, busy = false, error = '', returnFocusTo, onCancel, onConfirm }: {
  entry: ArchivedSummary; busy?: boolean; error?: string; returnFocusTo?: HTMLElement | null;
  onCancel(): void; onConfirm(): void;
}): React.JSX.Element {
  return <DeleteDialog title={tr('永久删除归档会话？')} note={tr('会话记录及其恢复副本将永久删除，无法恢复。工作区文件不会删除。')}
    busy={busy} busyLabel={tr('正在删除…')} error={error} returnFocusTo={returnFocusTo} onCancel={onCancel} onConfirm={onConfirm}>
    <p className="xn-archive-delete-dialog__name">{nameOf(entry)}</p>
  </DeleteDialog>;
}

const NAMED = 5;
/** Several at once: the first names, and how many more. */
function ArchivedBulkDialog({ entries, count, done, error, returnFocusTo, onCancel, onConfirm }: {
  entries: readonly ArchivedSummary[]; count: number; /** Null until it runs. */ done: number | null; error: string; returnFocusTo?: HTMLElement | null; onCancel(): void; onConfirm(): void;
}): React.JSX.Element {
  const more = count - Math.min(NAMED, entries.length);
  return <DeleteDialog title={tf('永久删除 {0} 个归档会话？', [count])} note={tr('会话记录及其恢复副本将永久删除，无法恢复。工作区文件不会删除。')}
    busy={done !== null} busyLabel={tf('正在删除 {0} / {1}', [done ?? 0, count])} stoppable error={error} returnFocusTo={returnFocusTo} onCancel={onCancel} onConfirm={onConfirm}>
    <ul className="xn-archive-delete-dialog__names">{entries.slice(0, NAMED).map(entry => <li key={entry.id}>{nameOf(entry)}</li>)}
      {more > 0 && <li data-more="">{tf('还有 {0} 个', [more])}</li>}</ul>
  </DeleteDialog>;
}

/** Mounted only while sessions is effective; owns all archived-list IO. */
export function ArchivedSessions({ open, disabled = false, reloadKey = 0, onClose, onRestored }: {
  open: boolean; disabled?: boolean; reloadKey?: number; onClose(): void; onRestored(): void | Promise<void>;
}): React.JSX.Element | null {
  const [entries, setEntries] = useState<ArchivedSummary[]>([]), [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [pending, setPending] = useState<{ id: string; action: 'restore' | 'delete' } | null>(null);
  const [target, setTarget] = useState<ArchivedSummary | null>(null), [deleteError, setDeleteError] = useState('');
  const [selecting, setSelecting] = useState(false), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<{ entries: ArchivedSummary[]; count: number; all: boolean } | null>(null), [done, setDone] = useState<number | null>(null);
  const openerRef = useRef<HTMLElement | null>(null), toggleRef = useRef<HTMLButtonElement | null>(null), lastRef = useRef<string | null>(null);
  const actionRef = useRef<AbortController | null>(null), aliveRef = useRef(false);
  const bodyId = useId();

  useEffect(() => {
    aliveRef.current = open;
    return () => { aliveRef.current = false; actionRef.current?.abort(); actionRef.current = null; };
  }, [open]);
  useEffect(() => {
    if (!open) { setTarget(null); setPending(null); setBulk(null); setSelecting(false); return; }
    const controller = new AbortController();
    setLoading(true);
    listArchivedPage(controller.signal).then(page => {
      if (controller.signal.aborted) return;
      setEntries(page.entries); setTotal(page.total); setError(''); setLoading(false);
      setChosen(previous => new Set(page.entries.filter(entry => previous.has(entry.id)).map(entry => entry.id)));
    }, (failure: unknown) => {
      if (controller.signal.aborted) return;
      setError(failure instanceof Error ? failure.message : String(failure)); setLoading(false);
    });
    return () => controller.abort();
  }, [open, reloadKey, refreshKey]);

  const restore = async (entry: ArchivedSummary) => {
    if (disabled || loading || actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    setPending({ id: entry.id, action: 'restore' }); setError(''); setNotice('');
    try {
      const result = await restoreSession(entry.id, controller.signal);
      if (!aliveRef.current || controller.signal.aborted) return;
      if (!result.ok) { setError(result.error); return; }
      setEntries(previous => previous.filter(item => item.id !== entry.id));
      setNotice(tf('已恢复会话「{0}」', [entry.title || entry.task]));
      await onRestored();
      if (aliveRef.current) setRefreshKey(previous => previous + 1);
    } catch (failure) {
      if (aliveRef.current && !controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
      if (aliveRef.current && !controller.signal.aborted) setPending(null);
    }
  };
  const confirmDelete = async () => {
    if (!target?.revision || disabled || loading || actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    setPending({ id: target.id, action: 'delete' }); setDeleteError(''); setNotice('');
    try {
      await deleteArchivedSession(target.id, target.revision, controller.signal);
      if (!aliveRef.current || controller.signal.aborted) return;
      setEntries(previous => previous.filter(item => item.id !== target.id));
      setNotice(tf('已永久删除会话「{0}」', [target.title || target.task]));
      setTarget(null); setRefreshKey(previous => previous + 1);
      window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
    } catch (failure) {
      if (aliveRef.current && !controller.signal.aborted) setDeleteError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
      if (aliveRef.current && !controller.signal.aborted) setPending(null);
    }
  };
  const confirmBulk = async () => {
    if (!bulk || disabled || actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    setDone(0); setDeleteError(''); setNotice(''); setError('');
    try {
      const result = await deleteArchived({ entries: bulk.entries, all: bulk.all, signal: controller.signal, onProgress: count => { if (aliveRef.current) setDone(count); } });
      if (!aliveRef.current) return;
      if (result.deleted) setNotice(tf(result.stopped ? '已停下，永久删除了 {0} 个会话。' : '已永久删除 {0} 个会话。', [result.deleted]));
      if (result.failed.length) setError(tf('有 {0} 个没删掉：{1}', [result.failed.length, result.failed[0]!.error]));
      setChosen(new Set(result.failed.map(row => row.id)));
      if (!result.failed.length && !result.stopped) setSelecting(false);
      setBulk(null); setRefreshKey(previous => previous + 1);
      window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
    } catch (failure) {
      // What was deleted before the connection broke is gone; the list says what is left.
      if (aliveRef.current) { setDeleteError(failure instanceof Error ? failure.message : String(failure)); setRefreshKey(previous => previous + 1); }
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
      if (aliveRef.current) setDone(null);
    }
  };
  const toggle = (id: string, range: boolean) => {
    const from = range && lastRef.current ? entries.findIndex(entry => entry.id === lastRef.current) : -1, to = entries.findIndex(entry => entry.id === id);
    const on = !chosen.has(id), ids = from < 0 ? [id] : entries.slice(Math.min(from, to), Math.max(from, to) + 1).map(entry => entry.id);
    lastRef.current = id;
    setChosen(previous => { const next = new Set(previous); for (const row of ids) if (on) next.add(row); else next.delete(row); return next; });
  };
  const ask = (event: React.MouseEvent<HTMLButtonElement>, all: boolean) => {
    openerRef.current = event.currentTarget; setDeleteError('');
    const picked = all ? entries : entries.filter(entry => chosen.has(entry.id));
    setBulk({ entries: [...picked], count: all ? Math.max(total, entries.length) : picked.length, all });
  };

  if (!open) return null;
  const blocked = disabled || loading || pending !== null || done !== null, count = Math.max(total, entries.length), every = entries.length > 0 && chosen.size === entries.length;
  return <section className="xn-sidebar-archived" data-testid="xn-sidebar-archived"
    onKeyDown={event => { if (selecting && event.key === 'Escape' && !bulk && !event.defaultPrevented) { event.preventDefault(); setSelecting(false); } }}>
    <div className="xn-sidebar-archived__header">
      <button ref={toggleRef} type="button" className="xn-sidebar-archived__toggle" aria-expanded="true" aria-controls={bodyId}
        disabled={pending !== null} onClick={onClose}><ChevronDown size={14} aria-hidden="true" />{tr('已归档')}{count > 0 && <span>({count})</span>}</button>
      {entries.length > 0 && <button type="button" className="xn-sidebar-archived__action" data-testid="xn-archived-select" aria-pressed={selecting} title={tr('选择多个，一起删除')} aria-label={tr('选择多个，一起删除')}
        disabled={blocked} onClick={() => { setSelecting(value => !value); setChosen(new Set()); lastRef.current = null; setNotice(''); }}><ListChecks size={14} aria-hidden="true" /></button>}
      <button type="button" className="xn-sidebar-archived__action" title={tr('刷新归档列表')} aria-label={tr('刷新归档列表')}
        disabled={blocked} onClick={() => { setNotice(''); setRefreshKey(previous => previous + 1); }}>
        {loading ? <LoaderCircle size={14} className="xn-archived-spinner" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}</button>
    </div>
    {selecting && entries.length > 0 && <div className="xn-sidebar-archived__bar" role="toolbar" aria-label={tr('选择多个，一起删除')}>
      <label><input type="checkbox" checked={every} disabled={blocked} ref={box => { if (box) box.indeterminate = chosen.size > 0 && !every; }}
        onChange={() => setChosen(every ? new Set() : new Set(entries.map(entry => entry.id)))} />{tr('全选')}</label>
      <button type="button" data-testid="xn-archived-delete-chosen" disabled={blocked || !chosen.size} onClick={event => ask(event, false)}>{chosen.size ? tf('删除所选 {0}', [chosen.size]) : tr('删除所选')}</button>
      <button type="button" data-testid="xn-archived-delete-all" disabled={blocked} onClick={event => ask(event, true)}>{tr('全部删除')}</button>
    </div>}
    {error && <p role="alert" className="xn-sidebar-archived__error">{error}</p>}
    {notice && <p role="status" className="xn-sidebar-archived__notice">{notice}</p>}
    <div id={bodyId} className="xn-sidebar-archived__body" aria-busy={loading || pending !== null || done !== null}>
      {loading && entries.length === 0 && <p className="xn-sidebar-archived__empty" role="status">{tr('正在加载归档会话…')}</p>}
      {!loading && !error && entries.length === 0 && <p className="xn-sidebar-archived__empty">{tr('没有归档任务')}</p>}
      {entries.map(entry => {
        const name = nameOf(entry);
        if (selecting) return <label key={entry.id} className="xn-sidebar-archived__item" data-testid={`xn-archived-row-${entry.id}`} data-chosen={chosen.has(entry.id) || undefined}>
          <input type="checkbox" checked={chosen.has(entry.id)} disabled={blocked} aria-label={name}
            onChange={event => toggle(entry.id, (event.nativeEvent as MouseEvent).shiftKey === true)} />
          <span className="xn-sidebar-archived__title" title={name}>{name}</span>
        </label>;
        return <div key={entry.id} className="xn-sidebar-archived__item" data-testid={`xn-archived-row-${entry.id}`}>
          <span className="xn-sidebar-archived__title" title={name}>{name}</span>
          <div className="xn-sidebar-archived__actions">
            <button type="button" className="xn-sidebar-archived__restore" aria-label={tf('恢复任务 {0}', [name])}
              title={tr('恢复')} data-testid={`xn-archived-restore-${entry.id}`} disabled={blocked} onClick={() => void restore(entry)}>
              {pending?.id === entry.id && pending.action === 'restore' ? <LoaderCircle size={14} className="xn-archived-spinner" aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
              <span>{tr('恢复')}</span></button>
            <button type="button" className="xn-sidebar-archived__action xn-sidebar-archived__delete" aria-label={tf('永久删除会话 {0}', [name])}
              title={tr(entry.revision ? '永久删除' : '归档记录缺少有效版本，请刷新列表后重试。')} data-testid={`xn-archived-delete-${entry.id}`}
              disabled={blocked || !entry.revision} onClick={event => { openerRef.current = event.currentTarget; setDeleteError(''); setTarget(entry); }}><Trash2 size={14} aria-hidden="true" /></button>
          </div>
        </div>;
      })}
      {count > entries.length && <p className="xn-sidebar-archived__empty">{tf('这里列出最近的 {0} 个，共 {1} 个。', [entries.length, count])}</p>}
    </div>
    {target && createPortal(<ArchivedSessionDeleteDialog entry={target} busy={disabled || pending !== null} error={deleteError}
      returnFocusTo={openerRef.current} onCancel={() => setTarget(null)} onConfirm={() => void confirmDelete()} />, document.body)}
    {bulk && createPortal(<ArchivedBulkDialog entries={bulk.entries} count={bulk.count} done={done} error={deleteError} returnFocusTo={openerRef.current}
      onCancel={() => { if (done !== null) actionRef.current?.abort(); else setBulk(null); }} onConfirm={() => void confirmBulk()} />, document.body)}
  </section>;
}
