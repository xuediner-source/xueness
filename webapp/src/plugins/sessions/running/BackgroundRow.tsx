/** A command or a job that goes on behind a conversation: one line, and on request the end of what it prints and a way to stop it. */
import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { t as tr, tf } from '../../../i18n';
import { requestGet, requestPost } from '../sessionHttp';
import { startSessionPolling } from '../SessionPolling';
import { isRunning, type BackgroundRun } from './activityStore';
import { Elapsed, StringMark } from './RunningMarks';

type Tail = { text: string; cut: boolean };
type Command = { status: string; cwd: string; command: string; stdout: Tail; stderr: Tail };
const ENDED: Record<string, string> = { completed: '完成', failed: '没做成', cancelled: '已停止', timed_out: '超时停止', paused: '已暂停', interrupted: '已中断', awaiting_user: '等你回答' };

/** How it stands, beside the time it has taken. */
export function backgroundWords(item: BackgroundRun): string {
  if (isRunning(item)) return item.total > 1 ? tf('{0} / {1} 步', [item.done, item.total]) : '';
  return item.status === 'failed' && item.exitCode !== null ? tf('退出码 {0}', [item.exitCode]) : tr(ENDED[item.status] ?? '已停止');
}

function Output({ item }: { item: BackgroundRun }) {
  const [seen, setSeen] = useState<Command | null>(null), [error, setError] = useState(''), [stopping, setStopping] = useState(false), page = useRef<HTMLPreElement>(null), follow = useRef(true), running = isRunning(item);
  useEffect(() => {
    const request = new AbortController(), read = async () => {
      try { const { task } = await requestGet<{ task: Command }>(`/api/shell/tasks/${item.id}`, request.signal); if (!request.signal.aborted) { setSeen(task); setError(''); } }
      catch (reason) { if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    };
    if (!running) { void read(); return () => request.abort(); }
    const stop = startSessionPolling({ initialDelayMs: 0, visibleDelayMs: 1500, hiddenDelayMs: 30_000, refresh: read });
    return () => { request.abort(); stop(); };
  }, [item.id, running]);
  // The newest line stays in view until the person reads further up.
  useEffect(() => { const box = page.current; if (box && follow.current) box.scrollTop = box.scrollHeight; }, [seen]);
  const stop = async () => { setStopping(true); try { await requestPost(`/api/shell/tasks/${item.id}/stop`, {}); setError(''); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setStopping(false); } };
  // "." is the folder of the conversation, which stands at the top of the list.
  const where = [seen && seen.cwd !== '.' ? seen.cwd : '', item.by ? tf('由 @{0} 启动', [item.by]) : ''].filter(Boolean).join(' · ');
  const text = seen ? [seen.stdout, seen.stderr].map(part => part.text && `${part.cut ? '…\n' : ''}${part.text.replace(/\s+$/u, '')}`).filter(Boolean).join('\n') : '';
  return <div className="xn-run-output">
    {seen && <p><code title={seen.command}>{seen.command}</code>{where && <small title={where}>{where}</small>}</p>}
    {(seen || !error) && <pre ref={page} tabIndex={0} aria-label={tr('输出')} onScroll={event => { const box = event.currentTarget; follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24; }}>{!seen ? tr('正在读取…') : text || tr(running ? '还没有输出。' : '没有输出。')}</pre>}
    {error && <p role="alert">{error}</p>}
    {running && <button type="button" disabled={stopping} onClick={() => void stop()}>{tr(stopping ? '正在停止…' : '停止这个任务')}</button>}
  </div>;
}

/** `onJobs`: where durable jobs are at home; a command opens on the spot. */
export function BackgroundRow({ item, skew, onJobs }: { item: BackgroundRun; skew: number; onJobs(event: React.MouseEvent<HTMLElement>): void }) {
  const [open, setOpen] = useState(false), command = item.kind === 'command', words = backgroundWords(item);
  return <li>
    <button type="button" aria-expanded={command ? open : undefined} data-status={item.status} title={item.title} onClick={event => command ? setOpen(value => !value) : onJobs(event)}>
      <StringMark running={isRunning(item)} size={18} /><strong className={item.single ? 'xn-run-code' : undefined}>{item.title || tr('后台任务')}</strong>
      <span>{words}{words && item.startedAt !== null ? ' · ' : ''}<Elapsed from={item.startedAt} to={item.endedAt} skew={skew} /></span><ChevronRight size={14} aria-hidden="true" data-open={open || undefined} />
    </button>
    {open && <Output item={item} />}
  </li>;
}
