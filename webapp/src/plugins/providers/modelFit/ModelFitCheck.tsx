import { useEffect, useState } from 'react';
import { NumberInput } from '../../../ui/NumberInput';
import { Select } from '../../../ui/Select';
import { t, tf, useLocale } from '../../../i18n';
import { hardwareChoice, HardwareSelect, LOCAL_HARDWARE, ManualHardware, type HardwareForm } from './HardwareFields';
import { evaluateModelFit, loadModelFitContext, type FitContext, type FitEvaluation, type FitGoal, type FitRequest } from './modelFitApi';
import { fitBytes, fitErrorText, fitTokens, GOAL_LABEL } from './modelFitText';
import { ModelFitResults } from './ModelFitResults';
import '../../../styles/model-fit.css';

const CONTEXTS = [0, 4096, 8192, 16384, 32768, 65536, 131072, 262144];

type Form = HardwareForm & {
  sourceKind: 'hf' | 'local'; repo: string; file: string; path: string;
  goal: FitGoal; ctx: number; parallel: number; mirror: boolean; token: string;
};

const INITIAL: Form = { ...LOCAL_HARDWARE, sourceKind: 'hf', repo: '', file: '', path: '', goal: 'quality', ctx: 0, parallel: 1, mirror: false, token: '' };

/** Accepts `owner/name` or a huggingface.co URL (optionally pointing at one file). */
export function parseRepoInput(text: string): { repo: string; file: string | null } | null {
  const raw = text.trim();
  const url = /^https?:\/\/(?:www\.)?(?:huggingface\.co|hf\.co|hf-mirror\.com)\/([^/\s]+\/[^/\s?#]+)(?:\/(?:blob|resolve)\/[^/]+\/([^?#\s]+))?/i.exec(raw);
  if (url) return { repo: url[1]!, file: url[2] ? decodeURIComponent(url[2]) : null };
  return /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(raw) ? { repo: raw, file: null } : null;
}

/** providers.model_fit: judge any one model, by its file headers, against every engine. `start` fills in a repository and runs. */
export function ModelFitCheck({ context: initial, start, hardware }: { context: FitContext | null; start?: { repo: string; at: number } | null; hardware?: HardwareForm }) {
  useLocale();
  const [context, setContext] = useState<FitContext | null>(initial);
  const [form, setForm] = useState<Form>(() => ({ ...INITIAL, ...hardware, repo: start?.repo ?? '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FitEvaluation | null>(null);
  const [askedFile, setAskedFile] = useState(false);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => { if (initial) setContext(initial); else loadModelFitContext().then(setContext).catch(() => undefined); }, [initial]);

  const run = async (ask: Form) => {
    setError(null);
    const target = hardwareChoice(ask);
    if (typeof target === 'string') { setError(target); return; }
    let source: FitRequest['source'];
    if (ask.sourceKind === 'hf') {
      const parsed = parseRepoInput(ask.repo);
      if (!parsed) { setError(t('请填写 Hugging Face 仓库，例如 unsloth/Qwen3-8B-GGUF，或粘贴模型页链接。')); return; }
      const file = ask.file.trim() || parsed.file;
      source = { kind: 'hf', repo: parsed.repo, ...(file ? { file } : {}) };
    } else {
      if (!/\.gguf$/i.test(ask.path.trim())) { setError(t('本地文件需要是 .gguf。')); return; }
      source = { kind: 'local', path: ask.path.trim() };
    }
    setBusy(true);
    try {
      setAskedFile(source.kind === 'local' || !!source.file);
      setResult(await evaluateModelFit({ source, hardware: target, goal: ask.goal, parallel: ask.parallel, useMirror: ask.mirror, ...(ask.ctx ? { ctx: ask.ctx } : {}), ...(ask.token.trim() ? { token: ask.token.trim() } : {}) }));
    } catch (e) {
      setResult(null); setError(fitErrorText(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!start) return;
    const next: Form = { ...INITIAL, ...hardware, repo: start.repo };
    setForm(next); setResult(null); void run(next);
  }, [start?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const local = context?.hardware;
  const localLabel = local ? tf('本机：{0}', [local.gpus.map((g) => g.name).join(' + ') || (local.unifiedMemory ? t('统一内存') : t('无独立显卡'))]) : t('本机');
  return <>
    <form className="xn-fit-form" onSubmit={(e) => { e.preventDefault(); void run(form); }}>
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
        <HardwareSelect value={form.hardware} localLabel={localLabel} context={context} onChange={(v) => set('hardware', v)} />
        {form.hardware === 'local' && local && <small className="xn-fit-muted">{tf('内存 {0} · 显存 {1}', [fitBytes(local.ramBytes), local.gpus.map((g) => fitBytes(g.vramBytes)).join(' + ') || '—'])}</small>}
        {form.hardware === 'manual' && <ManualHardware form={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />}
      </fieldset>
      <fieldset>
        <legend>{t('目标')}</legend>
        <div className="xn-fit-grid">
          <label>{t('优先')}<Select value={form.goal} aria-label={t('优先')} onChange={(e) => set('goal', e.currentTarget.value as FitGoal)}>{Object.entries(GOAL_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}</Select></label>
          <label>{t('上下文')}<Select value={String(form.ctx)} aria-label={t('上下文')} onChange={(e) => set('ctx', Number(e.currentTarget.value))}>{CONTEXTS.map((c) => <option key={c} value={c}>{c ? fitTokens(c) : t('自动（尽量长）')}</option>)}</Select></label>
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
  </>;
}
