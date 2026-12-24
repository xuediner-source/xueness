import { t, tf } from '../../../i18n';
import { fitBytes } from '../modelFit/modelFitText';
import { clauses } from './deployText';
import { surfaceWave, WELL, wellOf, type WellPart } from './deployGeometry';
import type { DeployPick } from './localDeployApi';

const PART: Record<WellPart, string> = { weights: '权重', kv: '上下文', compute: '计算', fixed: '引擎' };

/** One model in this computer's memory: the narrow part is the card, the wide part RAM (see deployGeometry). */
export function WellFigure({ plan, capacity, unified }: { plan: DeployPick['plan']; capacity: { vram: number; ram: number }; unified: boolean }) {
  const well = wellOf(plan, capacity);
  const name = (place: 'vram' | 'ram') => t(place === 'ram' ? '内存' : unified ? '统一内存' : '显存');
  const parts = (Object.keys(PART) as WellPart[]).map((part) => ({ part, bytes: plan.vram[part] + plan.ram[part] })).filter((p) => p.bytes > 0);
  return <figure className="xn-deploy-well">
    <svg viewBox={`0 0 ${WELL.width} ${WELL.height}`} role="img" aria-label={clauses(well.zones.map((z) => tf('{0} 用 {1}，可用 {2}', [name(z.place), fitBytes(z.used), fitBytes(z.capacity)])))}>
      {well.zones.map((zone) => <g key={zone.place} data-place={zone.place} data-over={zone.over}>
        {zone.bands.map((band) => <rect key={band.part} className={`xn-deploy-well__band xn-deploy-well__band--${band.part}`} x={zone.x} width={zone.width} y={band.y} height={band.height} />)}
        {zone.bands.length > 0 && <path className="xn-deploy-well__surface" d={surfaceWave(zone, plan.ctx)} />}
        <text className="xn-deploy-well__name" x={zone.x + 7} y={zone.text}>{name(zone.place)}</text>
        <text className="xn-deploy-well__amount" x={zone.x + zone.width - 7} y={zone.text} textAnchor="end">{fitBytes(zone.used)} / {fitBytes(zone.capacity)}</text>
      </g>)}
      <path className="xn-deploy-well__walls" d={well.walls} />
    </svg>
    <figcaption>{parts.map(({ part, bytes }) => <span key={part}><i className={`xn-deploy-key xn-deploy-well__band--${part}`} />{t(PART[part])} {fitBytes(bytes)}</span>)}</figcaption>
  </figure>;
}
