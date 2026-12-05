import React from 'react';
import { t as tr, tf } from '../../i18n';
import type { OsCuaStep } from './osCuaStepView';
import './os-cua-tool-step.css';

const PREVIEW_LINES = 36;

export function OsCuaToolStep({ step }: { step: OsCuaStep }): React.JSX.Element {
  const [all, setAll] = React.useState(false);
  const lines = step.body ? step.body.split('\n') : [];
  const shown = all ? lines : lines.slice(0, PREVIEW_LINES);
  const receiptLabel = step.receipt === 'accepted' ? tr('回执：已接受')
    : step.receipt === 'possibly_sent' ? tr('回执：可能已发出')
    : step.receipt === 'not_sent' ? tr('回执：未发出') : '';

  return <section className="xn-cua-step" data-state={step.failure ? 'failed' : 'ok'} data-native-tool-card="os_cua">
    {(receiptLabel || step.unchanged || step.windowTitle) && <div className="xn-cua-step__meta">
      {receiptLabel && <span className="xn-cua-step__badge" data-kind={step.receipt}>{receiptLabel}</span>}
      {step.unchanged && <span className="xn-cua-step__badge" data-kind="unchanged">{tr('界面未变化')}</span>}
      {step.windowTitle && <span className="xn-cua-step__window">{step.windowTitle}</span>}
    </div>}
    {step.failure && <div className="xn-cua-step__failure" role="alert">
      <strong>{step.failure.reason}</strong>
      {step.failure.reason !== step.failure.raw && <code title={step.failure.raw}>{step.failure.raw}</code>}
    </div>}
    {step.screenshot && <p className="xn-cua-step__note">{tr('桌面截图已作为图片附件交给模型。')}</p>}
    {lines.length > 0 && <>
      <pre className="xn-cua-step__body">{shown.join('\n')}</pre>
      {lines.length > PREVIEW_LINES && <button type="button" className="xn-zc-text-button" onClick={() => setAll((v) => !v)}>
        {all ? tr('收起') : tf('展开全部 {0} 行', [lines.length])}</button>}
    </>}
  </section>;
}
