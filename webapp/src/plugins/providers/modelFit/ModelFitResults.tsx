import { useEffect, useMemo, useState } from 'react';
import { t, tf } from '../../../i18n';
import type { FitEngineInfo, FitEngineResult, FitEvaluation, FitPickQuality } from './modelFitApi';
import { fitBytes, fitMessage, fitTokens, GROUP_LABEL, listText, PLACEMENT_LABEL, retentionText, SPEED_LABEL, STATUS_LABEL } from './modelFitText';
import { ModelFitPlan } from './ModelFitPlan';

const GROUP_ORDER = ['gguf', 'moe-hybrid', 'gpu-serving', 'unified', 'npu', 'cpu'];

function compactParams(n: number | null): string {
  if (!n) return '—';
  return n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${(n / 1e6).toFixed(0)}M`;
}

function placementText(r: FitEngineResult): string {
  const p = r.plan?.placement;
  if (!p) return '—';
  const base = t(PLACEMENT_LABEL[p.mode] ?? p.mode);
  if (p.mode === 'layer_offload' && p.totalLayers && p.gpuLayers !== undefined) return tf('{0}（{1}/{2} 层在显卡）', [base, p.gpuLayers, p.totalLayers]);
  if (p.mode === 'expert_offload' && p.cpuMoeLayers !== undefined) return tf('{0}（前 {1} 层的专家）', [base, p.cpuMoeLayers]);
  if ((p.mode === 'expert_cache' || p.mode === 'peer_expert') && p.totalExperts) return tf('{0}（显卡放 {1}/{2} 个专家）', [base, (p.cachedExperts ?? 0) + (p.peerExperts ?? 0), p.totalExperts]);
  if (p.mode === 'prealloc' && p.concurrency !== undefined) return tf('{0}（可同时 {1} 个请求）', [base, p.concurrency]);
  return base;
}

/** "质量 17.9 = 能力 20 × 保留 89%（实测）", plus a warning when agentic coding kept clearly less. */
function QualityLine({ q }: { q: FitPickQuality | undefined }) {
  if (!q || q.score === null || q.capability === null) return null;
  const capValue = Number(q.capability.toFixed(1));
  const cap = q.capabilityBasis === 'derived' ? tf('{0}（按共有跑分换算）', [capValue]) : q.capabilityBasis === 'interpolated' ? tf('{0}（按 AA Progress Index 换算）', [capValue]) : String(capValue);
  return <small className="xn-fit-pick__quality">
    {tf('质量 {0} = 能力 {1} × 保留 {2}', [q.score.toFixed(1), cap, retentionText(q.retention, q.retentionBasis)])}
    {q.codingDrop !== null && <span className="xn-fit-note">{tf('编程代理任务损失 {0}%，高于平均', [Math.round(q.codingDrop * 100)])}</span>}
  </small>;
}

/** The variant shown first: the file the user named, else the suggested one. */
function firstVariant(result: FitEvaluation, askedFile: boolean): string | null {
  const { inspection, recommendation } = result;
  const asked = askedFile ? inspection.profiles.find((p) => p.label === inspection.referenceKey)?.label ?? null : null;
  return asked ?? recommendation.suggestedVariant ?? inspection.referenceKey ?? result.results[0]?.variant ?? null;
}

/** The engine shown first: the best pick for that variant, else the first one that can run it. */
function firstEngine(result: FitEvaluation, variant: string | null): string | null {
  const pick = result.recommendation.top.find((p) => p.variant === variant);
  if (pick) return pick.engine;
  const rows = result.results.find((r) => r.variant === variant)?.results ?? [];
  return rows.find((r) => r.status !== 'unsupported' && r.status !== 'not_estimated')?.engine ?? result.recommendation.top[0]?.engine ?? null;
}

export function ModelFitResults({ result, engines, askedFile = false }: { result: FitEvaluation; engines: FitEngineInfo[]; askedFile?: boolean }) {
  const { inspection, recommendation } = result;
  const names = useMemo(() => new Map(engines.map((e) => [e.id, e])), [engines]);
  const name = (id: string) => names.get(id)?.name ?? id;
  const [variant, setVariant] = useState<string | null>(() => firstVariant(result, askedFile));
  const [engine, setEngine] = useState<string | null>(() => firstEngine(result, firstVariant(result, askedFile)));
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { const v = firstVariant(result, askedFile); setVariant(v); setEngine(firstEngine(result, v)); }, [result, askedFile]);

  const profile = inspection.profiles.find((p) => p.label === variant) ?? inspection.profiles[0];
  const rows = result.results.find((r) => r.variant === variant)?.results ?? [];
  const selected = rows.find((r) => r.engine === engine) ?? null;
  const grouped = GROUP_ORDER.map((g) => [g, rows.filter((r) => (names.get(r.engine)?.group ?? 'gguf') === g && (showAll || r.status !== 'unsupported' || r.causes.every((c) => c.cause === 'hardware')))] as const).filter(([, list]) => list.length);
  const hidden = rows.filter((r) => r.status === 'unsupported' && r.causes.some((c) => c.cause !== 'hardware')).length;

  return <div className="xn-fit-results">
    {profile && <section className="xn-fit-model">
      <h3>{inspection.source.kind === 'hf' ? inspection.source.repo : inspection.source.path}</h3>
      <p>{[profile.arch ?? profile.hfModelType, tf('参数 {0}', [compactParams(profile.params.total)]), profile.experts ? tf('MoE {0} 选 {1}，激活 {2}', [profile.experts.count, profile.experts.used, compactParams(profile.params.active)]) : null, tf('{0} 层', [profile.nLayer || '—']), tf('训练上下文 {0}', [fitTokens(profile.ctxTrain)]), profile.multimodal ? t('多模态') : null].filter(Boolean).join(' · ')}</p>
      <small className="xn-fit-muted">{inspection.source.kind !== 'hf' ? t('只读取了本地文件头') : !inspection.cached ? tf('读取了 {0}，{1} 次请求，未下载模型', [fitBytes(inspection.bytesRead), inspection.requests]) : t('这个版本的文件头已缓存，只查了一次仓库信息')}{inspection.gated ? ` · ${t('受限仓库')}` : ''}</small>
      {[...inspection.notes, ...profile.notes].map((n, i) => <small key={i} className="xn-fit-note">{fitMessage(n)}</small>)}
      {!!inspection.derivatives.length && <small className="xn-fit-muted">{tf('这个仓库没有 GGUF；可以看这些量化版本：{0}', [listText(inspection.derivatives.slice(0, 5))])}</small>}
    </section>}

    <section className="xn-fit-picks" aria-label={t('推荐')}>
      <h3>{tf('推荐（{0}）', [t(recommendation.goal === 'quality' ? '质量优先' : recommendation.goal === 'speed' ? '速度优先' : recommendation.goal === 'long_context' ? '长上下文' : '多人服务')])}</h3>
      {!recommendation.top.length && <p className="xn-fit-muted">{t('没有能在这台机器上运行的组合。可以看下面每个量化和引擎的原因。')}</p>}
      <ol>{recommendation.top.map((p, i) => {
        const r = result.results.find((v) => v.variant === p.variant)?.results.find((x) => x.engine === p.engine);
        return <li key={`${p.variant}-${p.engine}`}>
          <button type="button" className="xn-fit-pick" data-active={variant === p.variant && engine === p.engine} onClick={() => { setVariant(p.variant); setEngine(p.engine); }}>
            <span className="xn-fit-pick__rank">{['α', 'β', 'γ'][i]}</span>
            <span className="xn-fit-pick__main"><strong>{name(p.engine)}</strong><span>{p.variant}</span></span>
            {r?.plan && <span className="xn-fit-pick__meta">{t(STATUS_LABEL[r.status])} · {t(SPEED_LABEL[r.plan.speed])} · {fitTokens(r.maxCtx ?? r.plan.ctx)} · {fitBytes(r.plan.vramTotal)}</span>}
            <QualityLine q={p.quality} />
            {!!p.alsoWith.length && <small>{tf('同样适用：{0}', [listText(p.alsoWith.map(name))])}</small>}
          </button>
        </li>;
      })}</ol>
    </section>

    {result.results.length > 1 && <section className="xn-fit-variants" aria-label={t('选哪个量化')}>
      <h3>{t('选哪个量化')}</h3>
      <table><thead><tr><th>{t('量化')}</th><th>{t('每参数位数')}</th><th>{t('文件大小')}</th><th>{t('保留质量')}</th><th>{t('最好的结果')}</th></tr></thead>
        <tbody>{recommendation.variants.map((v) => <tr key={v.variant} data-active={v.variant === variant} onClick={() => { setVariant(v.variant); setEngine(firstEngine(result, v.variant)); }} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') { setVariant(v.variant); setEngine(firstEngine(result, v.variant)); } }}>
          <td>{v.variant}{v.variant === recommendation.suggestedVariant ? <span className="xn-fit-tag">{t('推荐')}</span> : null}</td>
          <td>{v.bpw ? v.bpw.toFixed(2) : '—'}</td><td>{fitBytes(v.bytes)}</td><td>{retentionText(v.retention, v.retentionBasis)}</td>
          <td>{v.best ? <span className={`xn-fit-status xn-fit-status--${v.best.status}`}>{name(v.best.engine)} · {t(STATUS_LABEL[v.best.status])}{v.best.speed ? ` · ${t(SPEED_LABEL[v.best.speed])}` : ''}</span> : <span className="xn-fit-status xn-fit-status--unsupported">{t('都跑不了')}</span>}</td>
        </tr>)}</tbody></table>
    </section>}

    <section className="xn-fit-matrix" aria-label={t('各推理引擎')}>
      <div className="xn-fit-matrix__head"><h3>{tf('各推理引擎 · {0}', [variant ?? ''])}</h3>
        {hidden > 0 && <button type="button" className="xn-fit-link" onClick={() => setShowAll((v) => !v)}>{showAll ? t('隐藏不适用的引擎') : tf('显示不适用的 {0} 个引擎', [hidden])}</button>}</div>
      {grouped.map(([group, list]) => <div key={group} className="xn-fit-group">
        <h4>{t(GROUP_LABEL[group] ?? group)}</h4>
        {list.map((r) => <button type="button" key={r.engine} className="xn-fit-row" data-active={r.engine === engine} onClick={() => setEngine(r.engine)}>
          <span className="xn-fit-row__name">{name(r.engine)}{r.verified && <span className="xn-fit-tag">{t('实测过')}</span>}</span>
          <span className={`xn-fit-status xn-fit-status--${r.status}`}>{t(STATUS_LABEL[r.status])}</span>
          <span className="xn-fit-row__detail">{r.plan && r.status !== 'unsupported' ? `${placementText(r)} · ${fitTokens(r.maxCtx ?? r.plan.ctx)} · ${t(SPEED_LABEL[r.plan.speed])}` : r.causes[0] ? fitMessage(r.causes[0]) : '—'}</span>
        </button>)}
      </div>)}
    </section>

    {selected && profile && <ModelFitPlan result={selected} engine={names.get(selected.engine) ?? null} hardware={result.hardware} placement={placementText(selected)} />}
  </div>;
}
