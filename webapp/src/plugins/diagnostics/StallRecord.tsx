/** When the service stood still or took very long, newest first. The names of the requests say what it was busy with. */
import { dateText, t as tr, tf } from '../../i18n';

export type Stall = { at: string; ms: number; kind: 'still' | 'slow'; during: string[] };
export const readStalls = (value: unknown): Stall[] => Array.isArray(value) ? value.filter((row): row is Stall => typeof row?.at === 'string' && typeof row.ms === 'number' && (row.kind === 'still' || row.kind === 'slow') && Array.isArray(row.during)) : [];

export function StallRecord({ stalls }: { stalls: unknown }) {
  const rows = readStalls(stalls).reverse(), longest = Math.max(1000, ...rows.map(row => row.ms));
  return <details data-testid="diagnostics-stalls">
    <summary>{tr('卡顿记录')} ({rows.length})</summary>
    {rows.length ? <><p>{tr('后台停住或回应很慢的时刻，重启后仍保留。遇到卡住时，把导出的 JSON 发给开发者就能看出是什么拖住了。')}</p>
      <ol className="xn-stalls">{rows.map((row, index) => <li key={row.at + index} data-kind={row.kind}>
        <time dateTime={row.at}>{dateText(row.at)}</time>
        <span className="xn-stalls__bar" style={{ inlineSize: `${Math.max(3, Math.round(row.ms / longest * 100))}%` }} aria-hidden="true" />
        <strong>{tf(row.kind === 'still' ? '整个后台停住 {0} 秒' : '一个请求用了 {0} 秒', [(row.ms / 1000).toFixed(1)])}</strong>
        {row.during.length > 0 && <code>{row.during.join(' · ')}</code>}
      </li>)}</ol></> : <p>{tr('没有记录到卡顿。')}</p>}
  </details>;
}
