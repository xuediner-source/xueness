/** The run spectrum of one turn (see spectrumLines.ts): a dark band with one line per step. */
import React from 'react';
import { t as tr, tf } from '../../i18n';
import { spectrumSummary, type SpectrumKind, type SpectrumLine } from './spectrumLines';

const KIND_LABELS: Record<SpectrumKind, string> = { think: '思考', look: '查看', edit: '修改', run: '执行', agent: '子代理' };

function lineTitle(line: SpectrumLine): string {
  const state = line.state === 'fail' ? tr('运行失败') : line.state === 'wait' ? tr('等待批准') : line.state === 'running' ? tr('运行中') : '';
  return [tr(KIND_LABELS[line.kind]) + (line.count > 1 ? ` ×${line.count}` : ''), line.target, state].filter(Boolean).join(' · ');
}

/** The band read aloud: "6 steps, 4 looked at, 1 edited, 1 run". */
export function spectrumLabel(lines: readonly SpectrumLine[]): string {
  const total = spectrumSummary(lines);
  const kinds = (['look', 'edit', 'run', 'agent'] as const).filter(kind => total[kind] > 0).map(kind => `${tr(KIND_LABELS[kind])} ${total[kind]}`);
  return [tf('{0} 步', [total.steps]), ...kinds, ...(total.fail ? [`${tr('失败')} ${total.fail}`] : []), ...(total.wait ? [`${tr('等待批准')} ${total.wait}`] : [])].join(', ');
}

/**
 * Opens the turn's work (and the folded group a step sits in), then brings the
 * step into view. Rows mount when their <details> opens, so each opening gets
 * a frame before the next lookup.
 */
export function revealWorkStep(band: HTMLElement, key: string): void {
  const turn = band.closest<HTMLElement>('.xn-zc-turn');
  if (!turn) return;
  const work = turn.querySelector<HTMLDetailsElement>('details.xn-zc-work');
  if (work && !work.open) work.open = true;
  let tries = 0;
  const look = () => {
    const row = Array.from(turn.querySelectorAll<HTMLElement>('.xn-zc-work-content [data-zcode-row-key]')).find(node => node.dataset.zcodeRowKey === key);
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: document.documentElement.dataset.xnMotion === 'reduced' ? 'auto' : 'smooth' });
      row.dataset.spectrumHit = 'true';
      window.setTimeout(() => { delete row.dataset.spectrumHit; }, 1600);
      return;
    }
    const group = Array.from(turn.querySelectorAll<HTMLDetailsElement>('details[data-row-keys]')).find(node => (node.dataset.rowKeys ?? '').split(' ').includes(key));
    if (group && !group.open) group.open = true;
    if (++tries < 12) window.requestAnimationFrame(look);
  };
  window.requestAnimationFrame(look);
}

export const WorkSpectrum = React.memo(function WorkSpectrum({ lines, running = false }: { lines: readonly SpectrumLine[]; running?: boolean }): React.JSX.Element | null {
  if (lines.length === 0) return null;
  return <>
    <span className="xn-spectrum" aria-hidden="true" data-running={running || undefined} data-testid="work-spectrum"
      onClick={event => {
        const key = (event.target as HTMLElement).closest<HTMLElement>('[data-line-key]')?.dataset.lineKey;
        if (!key) return;
        // Inside the summary a click would also fold the work it is about to show.
        event.preventDefault();
        event.stopPropagation();
        revealWorkStep(event.currentTarget, key);
      }}>
      {lines.map(line => <span key={line.key} className="xn-spectrum__line" data-line-key={line.key} data-kind={line.kind} data-state={line.state}
        data-wide={line.count > 1 || undefined} title={lineTitle(line)} />)}
    </span>
    <span className="xn-spectrum__label">{spectrumLabel(lines)}</span>
  </>;
}, (a, b) => a.running === b.running && a.lines.length === b.lines.length
  && a.lines.every((line, index) => { const other = b.lines[index]!; return line.key === other.key && line.state === other.state && line.count === other.count && line.target === other.target; }));
