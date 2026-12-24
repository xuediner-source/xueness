import { useId } from 'react';
import { t, tf } from '../../../i18n';
import { fitBytes, fitTokens, retentionText, SPEED_LABEL } from '../modelFit/modelFitText';
import { clauses } from './deployText';
import type { ContextRow, VariantRow } from './localDeployApi';

/**
 * The files of one model as absorption lines: position is the file size, height the quality it keeps; faint
 * lines do not fit this computer. The range input under it is what the keyboard and a drag move.
 */
export function QuantSpectrum({ rows, value, disabled, onChange }: { rows: readonly VariantRow[]; value: string; disabled?: boolean; onChange: (variant: string) => void }) {
  const id = useId(), index = Math.max(0, rows.findIndex((r) => r.variant === value)), row = rows[index];
  if (!row) return null;
  const sizes = rows.map((r) => r.bytes), lo = Math.min(...sizes), hi = Math.max(...sizes), keep = rows.map((r) => r.retention), kLo = Math.min(...keep, 0.85);
  const x = (bytes: number) => hi > lo ? 3 + (94 * (bytes - lo)) / (hi - lo) : 50;
  const about = clauses([tf('{0}，{1}，保留 {2}', [row.quant, fitBytes(row.bytes), retentionText(row.retention, row.retentionBasis)]), row.fits ? null : t('这台电脑放不下')]);
  return <div className="xn-deploy-dial">
    <div className="xn-deploy-dial__head"><label htmlFor={id}>{t('量化')}</label><strong>{row.quant}</strong>{row.best && <em>{t('最合适')}</em>}
      <span>{fitBytes(row.bytes)} · {tf('保留 {0}', [retentionText(row.retention, row.retentionBasis)])}</span></div>
    <div className="xn-deploy-spectrum">
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
        {rows.map((r) => { const h = 9 + 22 * Math.max(0, Math.min(1, (r.retention - kLo) / Math.max(0.001, 1 - kLo))); return <path key={r.variant} data-fits={r.fits} data-best={r.best} data-active={r.variant === row.variant} d={`M${x(r.bytes).toFixed(2)} 33V${(33 - h).toFixed(2)}`} />; })}
      </svg>
      <span className="xn-deploy-spectrum__needle" style={{ left: `${x(row.bytes)}%` }} aria-hidden="true" />
      <input id={id} type="range" min={0} max={rows.length - 1} step={1} value={index} disabled={disabled || rows.length < 2} aria-valuetext={about} onChange={(e) => onChange(rows[Number(e.target.value)]!.variant)} />
      {rows.map((r) => <button key={r.variant} type="button" tabIndex={-1} aria-hidden="true" title={`${r.quant} · ${fitBytes(r.bytes)}${r.fits ? '' : ` · ${t('这台电脑放不下')}`}`} style={{ left: `${x(r.bytes)}%` }} disabled={disabled} onClick={() => onChange(r.variant)} />)}
    </div>
    <div className="xn-deploy-dial__ends"><span>{t('更小')} {fitBytes(lo)}</span><span>{t('更精确')} {fitBytes(hi)}</span></div>
  </div>;
}

/** Context steps; one that does not fit stays visible, with what it would need. */
export function ContextSteps({ rows, value, disabled, onChange }: { rows: readonly ContextRow[]; value: number; disabled?: boolean; onChange: (ctx: number) => void }) {
  return <div className="xn-deploy-dial">
    <div className="xn-deploy-dial__head"><span className="xn-deploy-dial__label">{t('上下文')}</span><strong>{fitTokens(value)}</strong><span>{t('一次能记住多少内容；越长越占内存')}</span></div>
    <div className="xn-deploy-steps" role="radiogroup" aria-label={t('上下文')}>
      {rows.map((r) => <button key={r.ctx} type="button" role="radio" aria-checked={r.ctx === value} data-speed={r.speed ?? 'none'} disabled={disabled || !r.fits}
        title={r.fits ? tf('显存 {0} · 内存 {1}', [fitBytes(r.vramBytes), fitBytes(r.ramBytes)]) : tf('放不下：要 {0}', [fitBytes(r.vramBytes + r.ramBytes)])} onClick={() => onChange(r.ctx)}>
        <b>{fitTokens(r.ctx)}</b><small>{r.fits ? r.tight ? t('内存很紧') : t(SPEED_LABEL[r.speed ?? 'fast']) : t('放不下')}</small></button>)}
    </div>
  </div>;
}
