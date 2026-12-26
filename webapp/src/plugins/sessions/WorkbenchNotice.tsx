/**
 * What went wrong, at the top of the workbench. The service not answering is told apart from an action that failed: the page
 * keeps asking and the notice leaves by itself, so it is drawn as a line that waits for its signal and not as an alarm.
 */
import { CircleAlert } from 'lucide-react';
import { t as tr } from '../../i18n';
import { readTimedOut, serviceAway } from './sessionHttp';
import '../../ui/notice.css';
import './workbench-notice.css';

function FlatLine() {
  return <svg className="xn-flatline" width="34" height="16" viewBox="0 0 34 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M1 8H33" className="xn-flatline__rest" /><path d="M1 8H12L14.5 3L18 13L20.5 8H33" className="xn-flatline__beat" pathLength={1} />
  </svg>;
}

export function WorkbenchNotice({ error, dataError, busy, onRetry, onClose }: { error: string; dataError: string; busy: boolean; onRetry(): void; onClose(): void }) {
  const message = error || dataError;
  if (!message) return null;
  const away = serviceAway(message);
  if (away || readTimedOut(message)) return <div role="status" className="xn-notice-row xn-workbench-notice" data-tone="waiting" data-testid="service-silent">
    <FlatLine />
    <p><strong>{tr(away ? '连不上后台服务' : '后台这会儿没有回应')}</strong><span>{tr(away ? '正在自动重试，连上后这条会自己消失。' : '可能正忙，或某个硬盘反应慢。正在自动重试，恢复后这条会自己消失。')}</span></p>
    <div><button type="button" disabled={busy} onClick={onRetry}>{tr(busy ? '正在重试…' : '现在重试')}</button></div>
  </div>;
  return <div role="alert" className="xn-notice-row xn-workbench-notice" data-tone="error">
    <CircleAlert size={15} aria-hidden="true" />
    <p>{message}</p>
    <div><button type="button" disabled={busy} onClick={onRetry}>{tr('重新加载')}</button>{error && <button type="button" onClick={onClose}>{tr('关闭')}</button>}</div>
  </div>;
}
