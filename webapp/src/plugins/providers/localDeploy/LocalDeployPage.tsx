import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { dateText, registerLocaleLoader, t, tf, useLocale } from '../../../i18n';
import { hardwareChoice, HardwareSelect, LOCAL_HARDWARE, ManualHardware, type HardwareForm } from '../modelFit/HardwareFields';
import { loadModelFitContext, type FitContext, type FitHardware, type FitHardwareChoice } from '../modelFit/modelFitApi';
import { ModelFitCheck } from '../modelFit/ModelFitCheck';
import { fitBytes, fitErrorText, fitMessage, fitTokens } from '../modelFit/modelFitText';
import { DeployDetailView } from './DeployDetailView';
import { memoryOf } from './deployGeometry';
import { clauses, hardwareLine, listText, pickSummary, placementSentence, ROLE, speedText, writeLastScan } from './deployText';
import { detectEngines, loadStarters, refreshCatalog, type DeployPick, type DeployResult, type DetectedEngine } from './localDeployApi';
import { StarChart } from './StarChart';
import '../../../styles/provider-settings.css';
import './local-deploy.css';

registerLocaleLoader('providers.model_fit', () => import('../modelFit/modelFitEnglish'));
registerLocaleLoader('providers.local_deploy', () => import('./localDeployEnglish'));

function Gauge({ label, value, total, used }: { label: string; value: string; total?: number | null; used?: number | null }) {
  const share = total && used !== null && used !== undefined ? Math.min(100, Math.max(0, (used / total) * 100)) : null;
  return <div className="xn-deploy-gauge"><span>{label}</span><strong>{value}</strong>
    {share !== null && <i role="img" aria-label={tf('已用 {0}%', [Math.round(share)])}><b style={{ width: `${share}%` }} /></i>}</div>;
}

/** What the scan found: the card, memory, disk and the engines already here. */
function HardwareStrip({ hw, engines }: { hw: FitHardware; engines: readonly DetectedEngine[] }) {
  const cards = hw.gpus.filter((g) => !g.integrated), vram = cards.reduce((a, g) => a + (g.vramBytes ?? 0), 0);
  const free = cards.length > 0 && cards.every((g) => g.freeVramBytes !== null) ? cards.reduce((a, g) => a + (g.freeVramBytes ?? 0), 0) : null;
  const here = engines.filter((e) => e.running || e.installed);
  return <div className="xn-deploy-strip">
    <Gauge label={t('显卡')} value={cards.length ? cards.map((g) => g.name.replace(/^NVIDIA (GeForce )?/, '')).join(' + ') : hw.gpus[0]?.name ?? t('没有独立显卡')} />
    {vram > 0 && <Gauge label={free !== null ? t('显存（已用）') : t('显存')} value={free !== null ? `${fitBytes(vram - free)} / ${fitBytes(vram)}` : fitBytes(vram)} total={vram} used={free !== null ? vram - free : null} />}
    <Gauge label={hw.unifiedMemory ? t('统一内存') : hw.freeRamBytes !== null ? t('内存（已用）') : t('内存')} value={hw.ramBytes && hw.freeRamBytes !== null ? `${fitBytes(hw.ramBytes - hw.freeRamBytes)} / ${fitBytes(hw.ramBytes)}` : fitBytes(hw.ramBytes)} total={hw.ramBytes} used={hw.ramBytes && hw.freeRamBytes !== null ? hw.ramBytes - hw.freeRamBytes : null} />
    {hw.disk.freeBytes !== null && <Gauge label={t('磁盘剩余')} value={fitBytes(hw.disk.freeBytes)} />}
    {hw.kind === 'local' && <Gauge label={t('已有引擎')} value={here.length ? listText(here.map((e) => `${e.name}${e.running ? t('（运行中）') : ''}`)) : t('还没有')} />}
  </div>;
}

function PickCard({ pick, unified, active, onSelect }: { pick: DeployPick; unified: boolean; active: boolean; onSelect: () => void }) {
  const role = ROLE[pick.role];
  return <button type="button" className="xn-deploy-pick" aria-pressed={active} onClick={onSelect}>
    <span className="xn-deploy-mark" aria-hidden="true">{role.mark}</span>
    <span className="xn-deploy-pick__body">
      <small>{t(role.label)} · {t(role.hint)}</small>
      <strong>{pick.title}</strong>
      <span>{pickSummary(pick)}</span>
      <span>{placementSentence(pick, unified)}</span>
    </span>
    <b title={t('质量')}>{pick.quality.score.toFixed(1)}</b>
  </button>;
}

function CatalogLine({ result, onRefreshed }: { result: DeployResult; onRefreshed: () => void }) {
  const [busy, setBusy] = useState(false), [note, setNote] = useState(''), [failed, setFailed] = useState(false);
  const run = async (mirror: boolean) => {
    setBusy(true); setNote(''); setFailed(false);
    try {
      const r = await refreshCatalog(mirror);
      setNote(clauses([tf('核对了 {0} 个仓库，{1} 个有变化', [r.checked, r.changed]), r.removed.length ? tf('{0} 个已下架', [r.removed.length]) : null, r.failed.length ? tf('{0} 个没有回应', [r.failed.length]) : null])); onRefreshed();
    } catch (reason) { setFailed(true); setNote(fitErrorText(reason instanceof Error ? reason.message : String(reason))); } finally { setBusy(false); }
  };
  const { catalog } = result;
  return <p className="xn-deploy-catalog">
    {tf('模型目录：{0} 个模型、{1} 个文件，{2} 读取；架构按 llama.cpp {3} 核对。都是估算，不是实测。', [catalog.models, catalog.files, catalog.refreshedAt ? dateText(catalog.refreshedAt) : catalog.generatedAt, catalog.llamaCpp])}{' '}
    <button type="button" className="xn-deploy-link" disabled={busy} onClick={() => void run(false)}>{t(busy ? '正在核对…' : '核对最新文件')}</button>
    {failed && <> <button type="button" className="xn-deploy-link" disabled={busy} onClick={() => void run(true)}>{t('改用 hf-mirror.com 再试')}</button></>}
    {note && <span role={failed ? 'alert' : 'status'} data-tone={failed ? 'error' : undefined}> {note}</span>}
  </p>;
}

/** providers.local_deploy: scan this computer, see what it can run, trade files and context, start and connect one. */
export function LocalDeployPage({ onUse, onModelsChanged }: { onUse: (providerId: string) => void; onModelsChanged: () => void }) {
  useLocale();
  const [tab, setTab] = useState<'plan' | 'check'>('plan');
  const [form, setForm] = useState<HardwareForm>(LOCAL_HARDWARE);
  const [choice, setChoice] = useState<FitHardwareChoice>({ kind: 'local' });
  const [context, setContext] = useState<FitContext | null>(null);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [mine, setMine] = useState<DeployResult | null>(null);
  const [selected, setSelected] = useState<{ id: string; model: string; own: boolean } | null>(null);
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState('');
  const [engines, setEngines] = useState<DetectedEngine[]>([]);
  const [check, setCheck] = useState<{ repo: string; at: number } | null>(null);
  const request = useRef<AbortController | null>(null);

  const scan = useCallback(async (target: FitHardwareChoice, rescan = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setScanning(true); setError('');
    try {
      const [next] = await Promise.all([loadStarters(target, rescan, controller.signal), target.kind === 'local' ? detectEngines(controller.signal).then(setEngines).catch(() => undefined) : undefined]);
      if (controller.signal.aborted) return;
      setResult(next); setChoice(target);
      // A model the reader chose stays selected on another computer when it still runs there; else the recommended one is.
      setSelected((old) => { const same = old?.own ? [...next.picks, ...next.more].find((p) => p.model === old.model) : undefined, p = same ?? next.picks[0]; return p ? { id: p.id, model: p.model, own: !!same } : null; });
      if (target.kind === 'local') {
        setMine(next);
        const best = next.picks[0];
        writeLastScan({ at: new Date().toISOString(), hardware: hardwareLine(next.hardware), title: best?.title ?? null, detail: best ? pickSummary(best) : null });
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(fitErrorText(reason instanceof Error ? reason.message : String(reason)));
    } finally { if (!controller.signal.aborted) setScanning(false); }
  }, []);

  useEffect(() => { void scan({ kind: 'local' }).then(() => loadModelFitContext().then(setContext).catch(() => undefined)); return () => request.current?.abort(); }, [scan]);

  const pickHardware = (hardware: string) => {
    const next = { ...form, hardware };
    setForm(next);
    if (hardware === 'manual') return; // typed figures are sent with their own button
    const target = hardwareChoice(next);
    if (typeof target !== 'string') void scan(target);
  };
  const applyManual = () => { const target = hardwareChoice(form); if (typeof target === 'string') setError(target); else void scan(target); };

  const all = useMemo(() => (result ? [...result.picks, ...result.more] : []), [result]);
  const pick = all.find((p) => p.id === selected?.id) ?? null;
  const select = (p: DeployPick) => setSelected({ id: p.id, model: p.model, own: true });
  const hw = result?.hardware ?? null, other = choice.kind !== 'local';
  const beyond = (why: 'memory' | 'slow') => (result?.outOfReach ?? []).filter((m) => m.why === why);
  const before = other ? mine?.picks[0] : undefined, after = result?.picks[0];

  return <div className="xn-deploy" data-testid="local-deploy">
    <header className="xn-deploy__head">
      <div><h2>{t(other ? '换成这台电脑能跑什么' : '这台电脑能跑什么')}</h2><p>{hw ? hardwareLine(hw) : t('先看清这台电脑，再决定跑哪个模型。')}</p></div>
      <div className="xn-deploy-tabs" role="tablist" aria-label={t('本机部署')}>
        {([['plan', '推荐方案'], ['check', '查某个模型']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{t(label)}</button>)}
      </div>
    </header>

    <div role="tabpanel" hidden={tab !== 'check'} className="xn-deploy-check">
      <p className="xn-deploy-hint">{t('目录里没有的模型在这里查：只读取文件头和配置，不下载模型。')}</p>
      <ModelFitCheck context={context} start={check} hardware={form} />
    </div>

    <div role="tabpanel" hidden={tab !== 'plan'} className="xn-deploy-plan">
      <div className="xn-deploy-target">
        <label><span>{t('为哪台电脑')}</span><HardwareSelect value={form.hardware} localLabel={t('这台电脑')} context={context} disabled={scanning && !result} onChange={pickHardware} /></label>
        {!other && <button type="button" className="xn-deploy-button" disabled={scanning} onClick={() => void scan({ kind: 'local' }, true)}><RefreshCw size={13} className={scanning ? 'xn-provider-spin' : undefined} aria-hidden="true" />{t(scanning ? '正在扫描…' : '重新扫描')}</button>}
        {other && <button type="button" className="xn-deploy-button" onClick={() => pickHardware('local')}>{t('回到这台电脑')}</button>}
      </div>
      {form.hardware === 'manual' && <form className="xn-deploy-manual" onSubmit={(e) => { e.preventDefault(); applyManual(); }}><ManualHardware form={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} /><button type="submit" className="xn-deploy-button xn-deploy-button--primary" disabled={scanning}>{t('按这个算')}</button></form>}
      {error && <p className="xn-deploy-hint" data-tone="error" role="alert">{error} <button type="button" className="xn-deploy-link" onClick={() => void scan(choice)}>{t('重试')}</button></p>}

      {!result && scanning && <div className="xn-deploy-scan" role="status"><svg viewBox="0 0 320 120" aria-hidden="true"><path d="M10 18H62V52H112V104H208V52H258V18H310" /><path className="xn-deploy-scan__wave" d="M112 82Q124 68 136 82T160 82T184 82T208 82" /></svg><p>{t('正在扫描显卡、内存和磁盘…')}</p><small>{t('只读取硬件信息，不下载、不安装任何东西。')}</small></div>}

      {result && hw && <div className="xn-deploy-result" data-stale={scanning}>
        <HardwareStrip hw={hw} engines={engines} />
        {hw.notes.concat(result.notes).map((n, i) => <p key={`${n.code}-${i}`} className="xn-deploy-hint" data-tone={n.code === 'starters_none' ? 'warn' : undefined}>{fitMessage(n)}</p>)}
        {before && after && <p className="xn-deploy-compare" role="status">{before.model === after.model && before.variant === after.variant ? t('和这台电脑比：推荐不变。') : tf('和这台电脑比：推荐从 {0}（质量 {1}）变成 {2}（质量 {3}）。', [before.title, before.quality.score.toFixed(1), after.title, after.quality.score.toFixed(1)])}</p>}
        {all.length > 0 && <div className="xn-deploy-field">
          <StarChart picks={all} selected={pick?.id ?? null} onSelect={select} />
          <div className="xn-deploy-picks" role="group" aria-label={t('推荐方案')}>{result.picks.map((p) => <PickCard key={p.id} pick={p} unified={hw.unifiedMemory} active={p.id === pick?.id} onSelect={() => select(p)} />)}</div>
        </div>}
        {pick && <DeployDetailView key={`${pick.id}-${result.catalog.refreshedAt ?? ''}-${hw.id}`} pick={pick} choice={choice} hardware={hw} found={engines} onFound={setEngines} onUse={onUse} onSaved={onModelsChanged} onCheck={(repo) => { setCheck({ repo, at: Date.now() }); setTab('check'); }} />}
        {result.more.length > 0 && <section className="xn-deploy-more"><h3>{t('也能跑')}</h3><div className="xn-deploy-more__head" aria-hidden="true"><span>{t('模型')}</span><span>{t('量化')}</span><span>{t('速度')}</span><span>{t('上下文')}</span><span>{t('占用')}</span><span>{t('质量')}</span></div><ul>{result.more.map((p) => <li key={p.id}><button type="button" aria-pressed={p.id === pick?.id} onClick={() => select(p)}><b>{p.title}</b><span>{p.quant}</span><span>{speedText(p)}</span><span>{fitTokens(p.plan.ctx)}</span><span>{fitBytes(memoryOf(p))}</span><em>{p.quality.score.toFixed(1)}</em></button></li>)}</ul></section>}
        {(result.outOfReach.length > 0 || result.waiting.length > 0) && <section className="xn-deploy-beyond"><h3>{t('视界之外')}</h3>
          {beyond('memory').length > 0 && <p>{tf('放不下 16K 上下文（后面是最小文件的大小）：{0}', [listText(beyond('memory').map((m) => `${m.title} ${fitBytes(m.needBytes)}`))])}</p>}
          {beyond('slow').length > 0 && <p>{tf('放得下，但会慢到没法用：{0}', [listText(beyond('slow').map((m) => m.title))])}</p>}
          {result.waiting.length > 0 && <p>{tf('等引擎支持：{0}。llama.cpp {1} 还读不了它们的结构。', [listText(result.waiting.map((m) => m.title)), result.catalog.llamaCpp])}</p>}
        </section>}
        <CatalogLine result={result} onRefreshed={() => void scan(choice)} />
      </div>}
    </div>
  </div>;
}

export default LocalDeployPage;
