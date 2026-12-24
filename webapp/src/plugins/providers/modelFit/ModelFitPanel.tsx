import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { t, useLocale } from '../../../i18n';
import type { FitContext } from './modelFitApi';
import { ModelFitCheck } from './ModelFitCheck';
import '../../../styles/model-fit.css';

/** The model fit check as a side sheet, opened from the runtime monitor's graphics card. */
export function ModelFitPanel({ context, onClose }: { context: FitContext | null; onClose: () => void }) {
  useLocale();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(<div className="xn-fit-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="xn-fit-panel" role="dialog" aria-modal="true" aria-label={t('模型适配评估')}>
      <header className="xn-fit-panel__head">
        <span className="xn-fit-glyph" aria-hidden="true">ψ</span>
        <div><h2>{t('模型适配评估')}</h2><small>{t('只读取文件头和配置，不下载模型；结合显存和内存判断各推理引擎能不能跑、该选哪个量化。')}</small></div>
        <button type="button" className="xn-fit-icon" onClick={onClose} aria-label={t('关闭')} title={t('关闭')}><X size={15} /></button>
      </header>
      <ModelFitCheck context={context} />
    </section>
  </div>, document.body);
}

export default ModelFitPanel;
