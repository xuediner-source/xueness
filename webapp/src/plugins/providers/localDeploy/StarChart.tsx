import { useId, useMemo } from 'react';
import { t, tf } from '../../../i18n';
import { fitBytes, fitTokens } from '../modelFit/modelFitText';
import { CHART, memoryOf, sector, starChart } from './deployGeometry';
import { ROLE, speedText } from './deployText';
import type { DeployPick } from './localDeployApi';

/** The models this computer can run, as stars: quality up, speed to the right, memory as size (see deployGeometry). */
export function StarChart({ picks, selected, onSelect }: { picks: readonly DeployPick[]; selected: string | null; onSelect: (pick: DeployPick) => void }) {
  const clip = useId().replace(/:/gu, '');
  const chart = useMemo(() => starChart(picks), [picks]);
  const bottom = CHART.height - CHART.bottom;
  return <figure className="xn-deploy-chart">
    <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} role="group" aria-label={t('能跑的模型：越高回答越好，越右越快，圆越大越占内存')}>
      <defs><clipPath id={clip}><rect x={CHART.left} y={CHART.top - 12} width={CHART.width - CHART.left - CHART.right + 14} height={bottom - CHART.top + 18} /></clipPath></defs>
      <g className="xn-deploy-chart__axes" aria-hidden="true">
        {chart.yTicks.map((tick) => <g key={tick.value}><path d={`M${CHART.left} ${tick.y}H${CHART.width - CHART.right}`} /><text x={CHART.left - 9} y={tick.y + 4} textAnchor="end">{tick.value}</text></g>)}
        <path className="xn-deploy-chart__frame" d={`M${CHART.left} ${CHART.top - 10}V${bottom}H${CHART.width - CHART.right}`} />
        <text className="xn-deploy-chart__name" x={CHART.left} y={12}>{t('质量')}</text>
        <text className="xn-deploy-chart__name" x={CHART.width - CHART.right} y={CHART.height - 14} textAnchor="end">{t('更快')} →</text>
        <text className="xn-deploy-chart__name" x={CHART.left} y={CHART.height - 14}>← {t('更慢')}</text>
      </g>
      {chart.sequence && <path className="xn-deploy-chart__sequence" d={chart.sequence} clipPath={`url(#${clip})`} aria-hidden="true" />}
      {chart.stars.map((star, index) => {
        const pick = picks[index]!, role = ROLE[pick.role], active = pick.id === selected;
        const about = tf('{0}，{1}：质量 {2}，速度{3}，占用 {4}，上下文 {5}', [t(role.label), pick.title, pick.quality.score.toFixed(1), speedText(pick), fitBytes(memoryOf(pick)), fitTokens(pick.plan.ctx)]);
        return <g key={star.id} className="xn-deploy-star" data-role={pick.role} data-active={active} data-tight={star.tight} data-crowded={star.crowded} style={{ '--i': index } as React.CSSProperties}
          role="button" tabIndex={0} aria-pressed={active} aria-label={about} onClick={() => onSelect(pick)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(pick); } }}>
          <title>{about}</title>
          <circle className="xn-deploy-star__hit" cx={star.x} cy={star.y} r={Math.max(15, star.r + 4)} />
          {active && <circle className="xn-deploy-star__orbit" cx={star.x} cy={star.y} r={star.r + 5} />}
          <circle className="xn-deploy-star__body" cx={star.x} cy={star.y} r={star.r} />
          <path className="xn-deploy-star__share" d={sector(star.x, star.y, star.r, star.share)} />
          {pick.role !== 'more' && <><circle className="xn-deploy-star__badge" cx={star.x} cy={star.y} r={8.5} /><text className="xn-deploy-star__mark" x={star.x} y={star.y + 4.5} textAnchor="middle">{role.mark}</text></>}
          <text className="xn-deploy-star__label" x={star.label.x} y={star.label.y} textAnchor={star.label.anchor}>{pick.title}</text>
        </g>;
      })}
    </svg>
    <figcaption>
      <span><i className="xn-deploy-key xn-deploy-key--card" />{t('显存')}</span><span><i className="xn-deploy-key xn-deploy-key--ram" />{t('内存')}</span>
      {chart.stars.some((s) => s.tight) && <span><i className="xn-deploy-key xn-deploy-key--tight" />{t('内存很紧，不推荐')}</span>}
      <span><i className="xn-deploy-key xn-deploy-key--line" />{t('主序带：再快就要牺牲质量')}</span>
    </figcaption>
  </figure>;
}
