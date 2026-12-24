import { lazy, Suspense, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { registerLocaleLoader, t, tf, useLocale } from '../../../i18n';
import { loadModelFitContext, type FitContext } from './modelFitApi';
import { fitBytes, fitMessage } from './modelFitText';
import '../../../styles/model-fit.css';

const ModelFitPanel = lazy(() => import('./ModelFitPanel'));
registerLocaleLoader('providers.model_fit', () => import('./modelFitEnglish'));

/** providers.model_fit: the runtime monitor's GPU card (probed once, cached briefly by the server) and the entry to the check. */
export function ModelFitGpuCard({ onOpenLocalDeploy }: { onOpenLocalDeploy?: () => void } = {}) {
  useLocale();
  const [context, setContext] = useState<FitContext | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(false);
    loadModelFitContext(refresh > 0, controller.signal)
      .then((value) => setContext(value))
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);

  const hw = context?.hardware;
  const gpus = hw?.gpus ?? [];
  return <div className="xn-fit-gpu">
    <div className="xn-fit-gpu__head">
      <span className="xn-fit-glyph" aria-hidden="true">ψ</span>
      <strong>{t('显卡')}</strong>
      <button type="button" className="xn-fit-icon" onClick={() => setRefresh((n) => n + 1)} disabled={loading} aria-label={t('重新探测')} title={t('重新探测')}>
        <RefreshCw size={13} className={loading ? 'xn-runtime-monitor__spin' : ''} />
      </button>
    </div>
    {error && <small role="status">{t('硬件探测失败，可在评估里改用预设或手填。')}</small>}
    {!error && !hw && <small>{t('正在探测…')}</small>}
    {hw && !gpus.length && <small>{hw.unifiedMemory ? tf('统一内存 {0}，GPU 可用约 {1}', [fitBytes(hw.ramBytes), fitBytes(hw.gpuPoolBytes)]) : t('没有找到独立显卡')}</small>}
    {gpus.map((g, i) => <div key={`${g.name}-${i}`} className="xn-fit-gpu__row">
      <span>{g.name}</span>
      <small>{[g.vramBytes ? tf('显存 {0}', [fitBytes(g.vramBytes)]) : null, g.freeVramBytes !== null && g.vramBytes ? tf('空闲 {0}', [fitBytes(g.freeVramBytes)]) : null, g.computeCap ? tf('算力 {0}', [g.computeCap]) : null, g.driver ? tf('驱动 {0}', [g.driver]) : null, g.integrated ? t('核显') : null].filter(Boolean).join(' · ')}</small>
    </div>)}
    {hw?.notes.map((n, i) => <small key={i} className="xn-fit-muted">{fitMessage(n)}</small>)}
    {onOpenLocalDeploy && <button type="button" className="xn-fit-open" onClick={onOpenLocalDeploy}>{t('看这台电脑适合跑什么模型')}</button>}
    <button type="button" className="xn-fit-open" onClick={() => setOpen(true)}>{t('评估模型能否在这台机器上运行')}</button>
    {open && <Suspense fallback={null}><ModelFitPanel context={context} onClose={() => setOpen(false)} /></Suspense>}
  </div>;
}

export default ModelFitGpuCard;
