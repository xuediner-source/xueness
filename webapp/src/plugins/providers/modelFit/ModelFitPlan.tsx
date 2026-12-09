import { useState } from 'react';
import { Copy } from 'lucide-react';
import { getLocale, t, tf } from '../../../i18n';
import type { FitEngineInfo, FitEngineResult, FitHardware, FitParts } from './modelFitApi';
import { fitBytes, fitMessage, fitTokens, SPEED_LABEL, STATUS_LABEL } from './modelFitText';

const PARTS: [keyof FitParts, string][] = [['weights', '权重'], ['kv', 'KV 缓存'], ['compute', '计算缓冲'], ['fixed', '固定开销']];
const BASIS: Record<string, string> = { exact: '精确', estimate: '估算', vendor: '厂商数据', measured: '实测', unknown: '未知' };

function Bar({ label, parts, total, usable, unitNote }: { label: string; parts: FitParts; total: number; usable: number; unitNote?: string }) {
  const scale = Math.max(total, usable, 1);
  return <div className="xn-fit-bar">
    <div className="xn-fit-bar__label"><span>{label}</span><strong>{fitBytes(total)}{usable > 0 ? ` / ${fitBytes(usable)}` : ''}</strong>{unitNote && <small>{unitNote}</small>}</div>
    <div className="xn-fit-bar__track" data-over={usable > 0 && total > usable}>
      {PARTS.map(([key]) => parts[key] > 0 && <span key={key} className={`xn-fit-bar__part xn-fit-bar__part--${key}`} style={{ width: `${(parts[key] / scale) * 100}%` }} title={`${t(PARTS.find((p) => p[0] === key)![1])} ${fitBytes(parts[key])}`} />)}
      {usable > 0 && <i className="xn-fit-bar__limit" style={{ left: `${Math.min(100, (usable / scale) * 100)}%` }} aria-hidden="true" />}
    </div>
    <div className="xn-fit-bar__legend">{PARTS.filter(([key]) => parts[key] > 0).map(([key, name]) => <span key={key}><i className={`xn-fit-bar__part--${key}`} />{t(name)} {fitBytes(parts[key])}</span>)}</div>
  </div>;
}

export function ModelFitPlan({ result, engine, hardware, placement }: { result: FitEngineResult; engine: FitEngineInfo | null; hardware: FitHardware; placement: string }) {
  const [copied, setCopied] = useState(false);
  const plan = result.plan;
  const launch = result.launch;
  const copy = async () => {
    if (!launch?.lines.length) return;
    try { await navigator.clipboard.writeText(launch.lines.join('\n')); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
  };
  return <section className="xn-fit-plan" aria-label={t('方案详情')}>
    <header><h3>{engine?.name ?? result.engine}</h3><span className={`xn-fit-status xn-fit-status--${result.status}`}>{t(STATUS_LABEL[result.status])}</span>
      {engine && <small className="xn-fit-muted">{tf('资料可信度：{0}', [t(engine.confidence === 'high' ? '高' : engine.confidence === 'medium' ? '中' : '低')])}</small>}</header>
    {plan && <>
      <p className="xn-fit-plan__summary">{[placement, tf('上下文 {0}', [fitTokens(plan.ctx)]), result.maxCtx && result.maxCtx !== plan.ctx ? tf('最长 {0}', [fitTokens(result.maxCtx)]) : null, tf('KV {0}', [plan.kvType]), tf('速度 {0}', [t(SPEED_LABEL[plan.speed])])].filter(Boolean).join(' · ')}</p>
      {plan.vramTotal > 0 && <Bar label={hardware.unifiedMemory && plan.placement.mode === 'unified' ? t('统一内存（GPU 部分）') : t('显存')} parts={plan.vram} total={plan.vramTotal} usable={plan.usableVram} unitNote={plan.placement.mode === 'prealloc' ? t('预分配：KV 占满剩余部分') : undefined} />}
      {plan.ramTotal > 0 && <Bar label={t('内存')} parts={plan.ram} total={plan.ramTotal} usable={plan.usableRam} />}
      <small className="xn-fit-muted">{tf('依据：权重 {0} · KV {1} · 开销 {2}；可用量已扣除系统和驱动的余量。', [t(BASIS[plan.basis.weights] ?? plan.basis.weights), t(BASIS[plan.basis.kv] ?? plan.basis.kv), t(BASIS[plan.basis.overhead] ?? plan.basis.overhead)])}</small>
    </>}
    {!!result.causes.length && <ul className="xn-fit-list xn-fit-list--cause">{result.causes.map((c, i) => <li key={i}>{fitMessage(c)}</li>)}</ul>}
    {(!!result.warnings.length || !!plan?.notes.length) && <ul className="xn-fit-list">{[...result.warnings, ...(plan?.notes ?? [])].map((n, i) => <li key={i}>{fitMessage(n)}</li>)}</ul>}
    {launch && launch.kind !== 'doc' && !!launch.lines.length && <div className="xn-fit-launch">
      <div className="xn-fit-launch__head"><span>{t(launch.kind === 'config' ? '配置' : launch.kind === 'env' ? '环境变量和命令' : '启动命令')}</span>
        <button type="button" className="xn-fit-icon" onClick={() => void copy()} aria-label={t('复制')} title={t('复制')}><Copy size={13} /></button>{copied && <small>{t('已复制')}</small>}</div>
      <pre>{launch.lines.join('\n')}</pre>
      <small className="xn-fit-muted">{t('参数按上面的方案生成，运行前请对照引擎文档确认版本。')}</small>
    </div>}
    {launch?.kind === 'doc' && launch.doc && <p className="xn-fit-muted">{t('这个引擎的启动方式请看它的文档：')}<a href={launch.doc} target="_blank" rel="noreferrer">{launch.doc}</a></p>}
    {engine && <details className="xn-fit-sources"><summary>{t('资料来源')}</summary>
      {engine.notes.map((n, i) => <p key={i}>{getLocale() === 'en' ? n.en : n.zh}</p>)}
      <ul>{engine.sources.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.url}</a> <small>{s.checkedAt ? tf('{0} 核对', [s.checkedAt]) : t('未逐条核对')}</small></li>)}</ul>
      <small className="xn-fit-muted">{engine.measured ? t('开销系数为实测值。') : t('开销系数为默认值，未实测。')} {engine.overheadSource}</small>
    </details>}
  </section>;
}
