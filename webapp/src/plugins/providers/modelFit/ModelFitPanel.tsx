import { useEffect, useMemo, useState } from 'react';
import { NumberInput } from '../../../ui/NumberInput';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { t, tf, useLocale } from '../../../i18n';
import { evaluateModelFit, loadModelFitContext, type FitContext, type FitEvaluation, type FitGoal, type FitHardwareChoice, type FitRequest } from './modelFitApi';
import { fitBytes, fitErrorText, fitTokens, GOAL_LABEL, PRESET_GROUP_LABEL } from './modelFitText';
import { ModelFitResults } from './ModelFitResults';
import '../../../styles/model-fit.css';

const CONTEXTS = [0, 4096, 8192, 16384, 32768, 65536, 131072, 262144];
const VENDORS = ['nvidia', 'amd', 'intel', 'apple', 'qualcomm', 'none'];

type Form = {
  sourceKind: 'hf' | 'local'; repo: string; file: string; path: string;
  hardware: string; vendor: string; vram: string; ram: string; cc: string;
  goal: FitGoal; ctx: number; parallel: number; mirror: boolean; token: string;
};

const INITIAL: Form = { sourceKind: 'hf', repo: '', file: '', path: '', hardware: 'local', vendor: 'nvidia', vram: '16', ram: '32', cc: '', goal: 'quality', ctx: 0, parallel: 1, mirror: false, token: '' };

/** Accepts `owner/name` or a huggingface.co URL (optionally pointing at one file). */
export function parseRepoInput(text: string): { repo: string; file: string | null } | null {
  const raw = text.trim();
  const url = /^https?:\/\/(?:www\.)?(?:huggingface\.co|hf\.co|hf-mirror\.com)\/([^/\s]+\/[^/\s?#]+)(?:\/(?:blob|resolve)\/[^/]+\/([^?#\s]+))?/i.exec(raw);
  if (url) return { repo: url[1]!, file: url[2] ? decodeURIComponent(url[2]) : null };
  return /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(raw) ? { repo: raw, file: null } : null;
}

function hardwareChoice(f: Form): FitHardwareChoice | string {
  if (f.hardware === 'local') return { kind: 'local' };
  if (f.hardware !== 'manual') return { kind: 'preset', id: f.hardware };
  const vram = f.vram.split(/[,，\s]+/).filter(Boolean).map(Number);
  const ram = Number(f.ram);
  if (vram.some((v) => !Number.isFinite(v) || v < 0) || !Number.isFinite(ram) || ram <= 0) return t('显存和内存要填数字（GiB），多张卡用逗号分开。');
  const unified = f.vendor === 'apple';
  return { kind: 'manual', vendor: f.vendor, vramGiB: unified ? [] : vram, ramGiB: ram, unified, ...(f.cc.trim() ? { computeCap: f.cc.trim() } : {}) };
}

export function ModelFitPanel({ context: initial, onClose }: { context: FitContext | null; onClose: () => void }) {
  const locale = useLocale();
  const [context, setContext] = useState<FitContext | null>(initial);
  const [form, setForm] = useState<Form>(INITIAL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FitEvaluation | null>(null);
  const [askedFile, setAskedFile] = useState(false);
  const set =<K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => { if (!context) loadModelFitContext().then(setContext).catch(() => undefined); }, [context]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const presetGroups = useMemo(() => {
    const groups = new Map<string, FitContext['presets']>();
    for (const p of context?.presets ?? []) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
    return [...groups.entries()];
  }, [context]);

  const run = async () => {
    setError(null);
    const hardware = hardwareChoice(form);
    if (typeof hardware === 'string') { setError(hardware); return; }
    let source: FitRequest['source'];
    if (form.sourceKind === 'hf') {
      const parsed = parseRepoInput(form.repo);
      if (!parsed) { setError(t('请填写 Hugging Face 仓库，例如 unsloth/Qwen3-8B-GGUF，或粘贴模型页链接。')); return; }
      const file = form.file.trim() || parsed.file;
      source = { kind: 'hf', repo: parsed.repo, ...(file ? { file } : {}) };
    } else {
      if (!/\.gguf$/i.test(form.path.trim())) { setError(t('本地文件需要是 .gguf。')); return; }
      source = { kind: 'local', path: form.path.trim() };
    }
    setBusy(true);
    try {
      setAskedFile(source.kind === 'local' || !!source.file);
      setResult(await evaluateModelFit({ source, hardware, goal: form.goal, parallel: form.parallel, useMirror: form.mirror, ...(form.ctx ? { ctx: form.ctx } : {}), ...(form.token.trim() ? { token: form.token.trim() } : {}) }));
    } catch (e) {
      setError(fitErrorText(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(false); }
  };

  const local = context?.hardware;
  return createPortal(<div className="xn-fit-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="xn-fit-panel" role="dialog" aria-modal="true" aria-label={t('模型适配评估')}>
      <header className="xn-fit-panel__head">
        <span className="xn-fit-glyph" aria-hidden="true">ψ</span>
        <div><h2>{t('模型适配评估')}</h2><small>{t('只读取文件头和配置，不下载模型；结合显存和内存判断各推理引擎能不能跑、该选哪个量化。')}</small></div>
        <button type="button" className="xn-fit-icon" onClick={onClose} aria-label={t('关闭')} title={t('关闭')}><X size={15} /></button>
      </header>
      <form className="xn-fit-form" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <fieldset>
          <legend>{t('模型')}</legend>
          <div className="xn-fit-seg" role="radiogroup" aria-label={t('模型来源')}>
            {(['hf', 'local'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={form.sourceKind === k} onClick={() => set('sourceKind', k)}>{k === 'hf' ? 'Hugging Face' : t('本地 GGUF')}</button>)}
          </div>
          {form.sourceKind === 'hf'
            ? <><input value={form.repo} onChange={(e) => set('repo', e.target.value)} placeholder={t('仓库或链接，例如 unsloth/Qwen3-8B-GGUF')} aria-label={t('Hugging Face 仓库')} spellCheck={false} />
              <input value={form.file} onChange={(e) => set('file', e.target.value)} placeholder={t('指定文件（可选），例如 Qwen3-8B-Q4_K_M.gguf')} aria-label={t('指定文件')} spellCheck={false} /></>
            : <input value={form.path} onChange={(e) => set('path', e.target.value)} placeholder={t('本机 .gguf 文件的完整路径')} aria-label={t('本地文件路径')} spellCheck={false} />}
        </fieldset>
        <fieldset>
          <legend>{t('硬件')}</legend>
          <select value={form.hardware} onChange={(e) => set('hardware', e.target.value)} aria-label={t('硬件')}>
            <option value="local">{local ? tf('本机：{0}', [local.gpus.map((g) => g.name).join(' + ') || (local.unifiedMemory ? t('统一内存') : t('无独立显卡'))]) : t('本机')}</option>
            {presetGroups.map(([group, rows]) => <optgroup key={group} label={t(PRESET_GROUP_LABEL[group] ?? group)}>{rows.map((p) => <option key={p.id} value={p.id}>{locale === 'en' ? p.labelEn : p.label}</option>)}</optgroup>)}
            <option value="manual">{t('手动填写')}</option>
          </select>
          {form.hardware === 'local' && local && <small className="xn-fit-muted">{tf('内存 {0} · 显存 {1}', [fitBytes(local.ramBytes), local.gpus.map((g) => fitBytes(g.vramBytes)).join(' + ') || '—'])}</small>}
          {form.hardware === 'manual' && <div className="xn-fit-grid">
            <label>{t('厂商')}<select value={form.vendor} onChange={(e) => set('vendor', e.target.value)}>{VENDORS.map((v) => <option key={v} value={v}>{v === 'none' ? t('无显卡') : v === 'apple' ? 'Apple（统一内存）' : v.toUpperCase()}</option>)}</select></label>
            {form.vendor !== 'apple' && form.vendor !== 'none' && <label>{t('显存 GiB（多卡用逗号）')}<input value={form.vram} onChange={(e) => set('vram', e.target.value)} inputMode="decimal" /></label>}
            <label>{t('内存 GiB')}<input value={form.ram} onChange={(e) => set('ram', e.target.value)} inputMode="decimal" /></label>
            {form.vendor === 'nvidia' && <label>{t('算力（可选）')}<input value={form.cc} onChange={(e) => set('cc', e.target.value)} placeholder="8.9" /></label>}
          </div>}
        </fieldset>
        <fieldset>
          <legend>{t('目标')}</legend>
          <div className="xn-fit-grid">
            <label>{t('优先')}<select value={form.goal} onChange={(e) => set('goal', e.target.value as FitGoal)}>{Object.entries(GOAL_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}</select></label>
            <label>{t('上下文')}<select value={form.ctx} onChange={(e) => set('ctx', Number(e.target.value))}>{CONTEXTS.map((c) => <option key={c} value={c}>{c ? fitTokens(c) : t('自动（尽量长）')}</option>)}</select></label>
            <label>{t('同时请求数')}<NumberInput min={1} max={256} value={form.parallel} onChange={(value) => set('parallel', value)} /></label>
          </div>
          {form.sourceKind === 'hf' && <details className="xn-fit-advanced">
            <summary>{t('访问设置')}</summary>
            <label className="xn-fit-check"><input type="checkbox" checked={form.mirror} onChange={(e) => set('mirror', e.target.checked)} />{t('huggingface.co 连不上时改用 hf-mirror.com')}</label>
            <label>{t('访问令牌（受限模型才需要；只用于这次请求，只发给 huggingface.co，不保存）')}<input type="password" value={form.token} onChange={(e) => set('token', e.target.value)} autoComplete="off" placeholder="hf_…" /></label>
          </details>}
        </fieldset>
        <div className="xn-fit-actions">
          <button type="submit" className="xn-fit-primary" disabled={busy}>{busy ? t('正在读取文件头…') : t('开始评估')}</button>
          {error && <span role="alert" className="xn-fit-error">{error}</span>}
        </div>
      </form>
      {result && <ModelFitResults result={result} engines={context?.engines ?? []} askedFile={askedFile} />}
    </section>
  </div>, document.body);
}

export default ModelFitPanel;
