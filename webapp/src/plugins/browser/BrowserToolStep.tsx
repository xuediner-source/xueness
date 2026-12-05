import React from 'react';
import { t as tr, tf } from '../../i18n';
import type { BrowserStep } from './browserStepView';
import './browser-tool-step.css';

const PREVIEW_LINES = 40;

/** The open body of one browser step in the conversation: page, failure reason, then the page content. */
export function BrowserToolStep({ step }: { step: BrowserStep }): React.JSX.Element {
  const [all, setAll] = React.useState(false);
  const lines = step.body ? step.body.split('\n') : [];
  const shown = all ? lines : lines.slice(0, PREVIEW_LINES);
  return <section className="xn-browser-step" data-state={step.failure ? 'failed' : 'ok'} data-native-tool-card="browser">
    {step.failure && <div className="xn-browser-step__failure" role="alert">
      <strong>{step.failure.reason}</strong>
      {step.failure.hint && <span>{step.failure.hint}</span>}
      {step.failure.reason !== step.failure.raw && <code title={step.failure.raw}>{step.failure.raw}</code>}
    </div>}
    {step.page && <p className="xn-browser-step__page">
      {step.page.title && <span className="xn-browser-step__title">{step.page.title}</span>}
      {step.page.url && <a href={step.page.url} target="_blank" rel="noopener noreferrer" title={step.page.url}>{step.page.host}</a>}
    </p>}
    {step.screenshot && <p className="xn-browser-step__note">{tr('截图已作为图片附件交给模型。')}</p>}
    {lines.length > 0 && <>
      <p className="xn-browser-step__note">{step.bodyKind === 'matches' ? tr('查找结果') : step.bodyKind === 'text' ? tr('页面文字') : tr('页面结构')}
        <span aria-hidden="true"> · </span>{tr('来自网站，按不可信内容处理')}</p>
      <pre className="xn-browser-step__body" data-kind={step.bodyKind}>{shown.join('\n')}</pre>
      {lines.length > PREVIEW_LINES && <button type="button" className="xn-zc-text-button" onClick={() => setAll((value) => !value)}>
        {all ? tr('收起') : tf('展开全部 {0} 行', [lines.length])}</button>}
    </>}
    {step.links && step.links.length > 0 && <ul className="xn-browser-step__links">
      {step.links.map((link, index) => <li key={index}><span>{link.text || link.href}</span></li>)}
    </ul>}
    {!step.failure && !step.page && !lines.length && !step.screenshot && !step.links?.length && <p className="xn-browser-step__note">{tr('无可显示的结构化结果')}</p>}
  </section>;
}
