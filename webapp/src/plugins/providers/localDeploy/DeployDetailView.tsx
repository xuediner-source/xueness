import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { t, tf } from '../../../i18n';
import type { FitHardware, FitHardwareChoice } from '../modelFit/modelFitApi';
import { fitErrorText, fitMessage, fitTokens, retentionText } from '../modelFit/modelFitText';
import { ContextSteps, QuantSpectrum } from './DeployDials';
import { DeploySteps } from './DeploySteps';
import { CAPABILITY_BASIS, capacityOf, paramsText, placementSentence, ROLE, speedText } from './deployText';
import { loadDetail, type DeployDetail, type DeployPick, type DetectedEngine } from './localDeployApi';
import { WellFigure } from './WellFigure';

/** One chosen model: its place in memory, its files and context steps to trade, and the way to a running model. */
export function DeployDetailView({ pick: initial, choice, hardware, found, onFound, onUse, onSaved, onCheck }: {
  pick: DeployPick; choice: FitHardwareChoice; hardware: FitHardware; found: readonly DetectedEngine[]; onFound: (engines: DetectedEngine[]) => void;
  onUse: (id: string) => void; onSaved: () => void; onCheck: (repo: string) => void;
}) {
  const [ask, setAsk] = useState<{ variant: string; ctx?: number }>({ variant: initial.variant, ctx: initial.plan.ctx });
  const [detail, setDetail] = useState<DeployDetail | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const choiceRef = useRef(choice); choiceRef.current = choice;
  useEffect(() => { setAsk({ variant: initial.variant, ctx: initial.plan.ctx }); setDetail(null); }, [initial]);
  useEffect(() => {
    const controller = new AbortController();
    // A drag passes many files: only the one it stops on is computed.
    const timer = window.setTimeout(() => {
      setLoading(true);
      loadDetail({ hardware: choiceRef.current, repo: initial.repo, ...ask }, controller.signal)
        .then((next) => { setDetail(next); setError(''); }).catch((reason) => { if (!controller.signal.aborted) setError(fitErrorText(reason instanceof Error ? reason.message : String(reason))); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 90);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [initial, ask]);

  const pick = detail ? detail.pick : initial;
  const shown = pick ?? initial;
  // A file that does not fit is drawn too: the reader sees by how much.
  const plan = pick ? pick.plan : detail?.plan ?? initial.plan;
  const changed = ask.variant !== initial.variant || ask.ctx !== initial.plan.ctx;
  const unified = hardware.unifiedMemory && plan.placement.mode !== 'cpu_only';
  const q = shown.quality;
  return <section className="xn-deploy-detail" aria-label={tf('{0} 的部署方案', [initial.title])} aria-busy={loading}>
    <header>
      <span className="xn-deploy-mark" aria-hidden="true">{changed ? ROLE.custom.mark : ROLE[initial.role].mark === '·' ? 'ψ' : ROLE[initial.role].mark}</span>
      <div><h3>{initial.title}</h3>
        <p>{[tf('参数 {0}', [paramsText(initial.params.total)]), initial.moe && initial.params.active ? tf('每次用到 {0}', [paramsText(initial.params.active)]) : null, initial.vision ? t('能看图') : null, initial.license ? tf('许可 {0}', [initial.license]) : null].filter(Boolean).join(' · ')}</p></div>
      <a href={`https://huggingface.co/${initial.repo}`} target="_blank" rel="noreferrer">{initial.repo}<ExternalLink size={11} aria-hidden="true" /></a>
    </header>
    <div className="xn-deploy-detail__plan">
      <WellFigure plan={plan} capacity={capacityOf({ plan }, hardware)} unified={unified} />
      <div className="xn-deploy-detail__trade">
        <p className="xn-deploy-verdict" data-fits={!!pick} role="status">{pick ? <><b>{placementSentence(shown, hardware.unifiedMemory)}</b>{tf('，速度{0}，上下文 {1}。', [speedText(shown), fitTokens(shown.plan.ctx)])}</> : <><b>{t('这台电脑放不下')}</b>{detail?.causes.map((c, i) => <span key={i}> {fitMessage(c)}</span>)}</>}</p>
        {error && <p className="xn-deploy-hint" data-tone="error" role="alert">{error}</p>}
        <QuantSpectrum rows={detail?.variants ?? []} value={ask.variant} onChange={(variant) => setAsk({ variant })} />
        {!!detail?.contexts.length && <ContextSteps rows={detail.contexts} value={plan.ctx} onChange={(ctx) => setAsk((a) => ({ ...a, ctx }))} />}
        {pick && <p className="xn-deploy-quality">{tf('质量 {0} = 能力 {1} × 保留 {2}', [q.score.toFixed(1), Number(q.capability.toFixed(1)), retentionText(q.retention, q.retentionBasis)])}<small>{t(CAPABILITY_BASIS[q.capabilityBasis])}</small></p>}
        {pick && q.codingDrop !== null && <p className="xn-deploy-hint" data-tone="warn">{tf('编程代理任务损失 {0}%，高于平均', [Math.round(q.codingDrop * 100)])}</p>}
        {pick?.notes.map((n, i) => <p key={`${n.code}-${i}`} className="xn-deploy-hint" data-tone={/_short$|_busy$|_tight$/.test(n.code) ? 'warn' : undefined}>{fitMessage(n)}</p>)}
        <div className="xn-deploy-actions">
          {changed && <button type="button" className="xn-deploy-link" onClick={() => setAsk({ variant: initial.variant, ctx: initial.plan.ctx })}>{t('回到推荐的设置')}</button>}
          <button type="button" className="xn-deploy-link" onClick={() => onCheck(initial.repo)}>{t('对比全部引擎')}</button>
        </div>
      </div>
    </div>
    {pick && <DeploySteps pick={pick} os={hardware.os} isLocal={hardware.kind === 'local'} found={found} onFound={onFound} onUse={onUse} onSaved={onSaved} />}
  </section>;
}
