import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, LoaderCircle } from 'lucide-react';
import { t, tf } from '../../../i18n';
import { Select } from '../../../ui/Select';
import { fitBytes, fitMessage } from '../modelFit/modelFitText';
import { LocalRuntimeProbe, type RuntimeSuggestion } from '../LocalRuntimeProbe';
import { listProviders, saveDefaultModelSelection, saveProvider, testProviderConnection, type ProviderSummary } from '../providerApi';
import { createProviderDraft, errorText, MAX_CONTEXT_WINDOW } from '../providerDraft';
import { installHint, matchServed, outputTokens } from './deployText';
import { detectEngines, type DeployEngine, type DeployPick, type DetectedEngine } from './localDeployApi';

const POLL_MS = 2500, POLL_FOR_MS = 10 * 60_000;

function CopyLine({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1600); } catch { /* clipboard unavailable */ } };
  return <div className="xn-deploy-command"><pre>{text}</pre>
    <button type="button" onClick={() => void copy()} aria-label={label} title={label}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}<span>{t(copied ? '已复制' : '复制')}</span></button></div>;
}

/** The engine to start with: one that already answers, one that is installed, else the plan's own. */
function firstEngine(engines: readonly DeployEngine[], found: readonly DetectedEngine[]): string {
  const state = new Map(found.map((f) => [f.engine, f]));
  return engines.find((e) => state.get(e.engine)?.running)?.engine ?? engines.find((e) => state.get(e.engine)?.installed)?.engine ?? engines[0]?.engine ?? '';
}

/**
 * Engine, command, wait for it to answer, save and test. Nothing is downloaded or started from here: the reader
 * runs the command, and the profile that is saved may only talk to 127.0.0.1.
 */
export function DeploySteps({ pick, os, isLocal, found: here, onFound, onUse, onSaved }: {
  pick: DeployPick; os: string; isLocal: boolean; found: readonly DetectedEngine[]; onFound: (engines: DetectedEngine[]) => void;
  onUse: (id: string) => void; onSaved: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [served, setServed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ provider: ProviderSummary; key: string; tested: { ms: number } | null; isDefault: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // What runs on this computer says nothing about another one.
  const found = isLocal ? here : [];
  const id = chosen && pick.engines.some((e) => e.engine === chosen) ? chosen : firstEngine(pick.engines, found);
  const engine = pick.engines.find((e) => e.engine === id) ?? null;
  const state = found.find((f) => f.engine === id) ?? null;
  const key = `${pick.repo}|${pick.variant}|${pick.plan.ctx}|${id}`;
  const models = state?.running ? state.models : [];
  const model = served && models.includes(served) ? served : engine ? matchServed(models, pick, engine.modelName) : null;
  const done = saved?.key === key ? saved : null;
  useEffect(() => { setServed(null); setError(''); setWaiting(false); }, [key]);

  // While the reader starts the engine, ask its port now and then; it stops by itself.
  useEffect(() => {
    if (!waiting) return undefined;
    const controller = new AbortController(), until = Date.now() + POLL_FOR_MS;
    let timer = 0;
    const ask = async () => {
      try {
        const next = await detectEngines(controller.signal);
        if (controller.signal.aborted) return;
        onFound(next);
        if (next.find((f) => f.engine === id)?.models.length) { setWaiting(false); return; }
      } catch { if (controller.signal.aborted) return; }
      if (Date.now() > until) { setWaiting(false); return; }
      timer = window.setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [waiting, id, onFound]);

  if (!engine) return null;
  const install = installHint(engine.engine, os, engine.launch?.doc ?? null);
  const command = engine.launch && engine.launch.kind !== 'doc' ? engine.launch.lines.join('\n') : '';

  const store = async (withTest: boolean) => {
    if (!engine.endpoint || busy) return;
    setBusy(true); setError('');
    const contextWindow = Math.min(pick.plan.ctx, MAX_CONTEXT_WINDOW);
    try {
      const existing = done?.provider.id ?? createProviderDraft((await listProviders()).providers.map((p) => p.id)).id;
      const { provider } = await saveProvider({
        id: existing, name: pick.title, baseUrl: engine.endpoint, model: model ?? engine.modelName, protocol: 'openai', capabilities: pick.vision ? ['image'] : [], reasoningLevels: [],
        allowLoopbackHttp: true, runtimeProfile: 'lightweight', contextWindow, maxOutputTokens: outputTokens(contextWindow), toolCalling: 'native', lightweightOptions: {},
      });
      if (!alive.current) return;
      setSaved({ provider, key, tested: null, isDefault: false }); onSaved();
      if (withTest) { const test = await testProviderConnection(provider.id); if (alive.current) setSaved({ provider, key, tested: { ms: test.latencyMs }, isDefault: false }); }
    } catch (reason) {
      const message = errorText(reason);
      if (alive.current) setError(message.includes('real model requests are disabled') ? t('服务端已关闭模型请求。') : message.includes('details suppressed') ? t('引擎没有正常回答。确认模型已加载完，再试一次。') : message);
    } finally { if (alive.current) setBusy(false); }
  };

  const applySuggestion = async (s: RuntimeSuggestion) => {
    if (!done) return;
    const p = done.provider, contextWindow = s.contextWindow ?? p.contextWindow;
    try {
      const { provider } = await saveProvider({
        id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, protocol: 'openai', capabilities: p.capabilities ?? [], reasoningLevels: p.reasoningLevels ?? [], allowLoopbackHttp: true, runtimeProfile: 'lightweight',
        contextWindow, maxOutputTokens: outputTokens(contextWindow ?? 16384), toolCalling: s.toolCalling ?? p.toolCalling ?? 'native', lightweightOptions: p.lightweightOptions ?? {},
      });
      // A new test object makes the probe look again, so the reader sees that the two agree now.
      if (alive.current) { setSaved({ ...done, provider, tested: done.tested && { ...done.tested } }); onSaved(); }
    } catch (reason) { if (alive.current) setError(errorText(reason)); }
  };

  return <ol className="xn-deploy-path">
    <li data-done={!!state?.running || !!state?.installed}>
      <h4>{t('选一个引擎')}</h4>
      <div className="xn-deploy-engines" role="radiogroup" aria-label={t('推理引擎')}>
        {pick.engines.map((e) => { const s = found.find((f) => f.engine === e.engine);
          return <button key={e.engine} type="button" role="radio" aria-checked={e.engine === id} onClick={() => setChosen(e.engine)}>
            <b>{e.name}</b>{s?.running ? <small data-state="running">{t('正在运行')}</small> : s?.installed ? <small data-state="installed">{t('已安装')}</small> : null}</button>; })}
      </div>
      {!state?.running && !state?.installed && install && <p className="xn-deploy-hint">{isLocal ? t('没有找到它。安装：') : t('安装：')}{install.command && <code>{install.command}</code>} <a href={install.url} target="_blank" rel="noreferrer">{t('下载页')}<ExternalLink size={11} aria-hidden="true" /></a></p>}
      {engine.warnings.map((w, i) => <p key={i} className="xn-deploy-hint" data-tone="warn">{fitMessage(w)}</p>)}
    </li>
    <li data-done={models.length > 0}>
      <h4>{t('启动模型')}</h4>
      {command ? <><CopyLine text={command} label={t('复制启动命令')} />
        <p className="xn-deploy-hint">{tf('在终端里运行。第一次会先下载约 {0}，之后直接启动。', [fitBytes(pick.downloadBytes)])}{engine.engine === 'llama_cpp' ? ` ${t('如果你装的是新的 llama 命令，把 llama-server 换成 llama serve。')}` : ''}</p></>
        : engine.launch?.doc ? <p className="xn-deploy-hint">{t('这个引擎的启动方式请看它的文档：')}<a href={engine.launch.doc} target="_blank" rel="noreferrer">{engine.launch.doc}</a></p> : null}
      {!isLocal ? <p className="xn-deploy-hint">{t('上面选的是另一台电脑。要在这台电脑上接入，先切回「这台电脑」。')}</p> : engine.endpoint && <div className="xn-deploy-wait" role="status" data-state={models.length ? 'ready' : waiting ? 'waiting' : 'idle'}>
        {models.length ? <><Check size={15} aria-hidden="true" /><span>{tf('{0} 已经在 {1} 应答', [engine.name, engine.endpoint])}</span></>
          : waiting ? <><LoaderCircle size={15} className="xn-provider-spin" aria-hidden="true" /><span>{state?.running ? t('引擎已经启动，正在等模型加载…') : tf('正在等 {0} 应答…', [engine.endpoint])}</span><button type="button" onClick={() => setWaiting(false)}>{t('停止')}</button></>
          : <><button type="button" className="xn-deploy-button" onClick={() => setWaiting(true)}>{t('我已运行，等它就绪')}</button></>}
      </div>}
      {models.length > 1 && <label className="xn-deploy-served">{t('用哪个模型')}<Select value={model ?? ''} aria-label={t('用哪个模型')} onChange={(e) => setServed(e.currentTarget.value)}>
        {!model && <option value="">{t('请选择')}</option>}{models.map((m) => <option key={m} value={m}>{m}</option>)}</Select></label>}
    </li>
    <li data-done={!!done?.tested}>
      <h4>{t('接入 Xueness')}</h4>
      {!isLocal || !engine.endpoint ? <p className="xn-deploy-hint">{engine.endpoint ? t('切回「这台电脑」后可以一键接入。') : t('这个引擎没有固定地址，启动后到「模型设置」里手动添加。')}</p> : <>
        <p className="xn-deploy-hint">{t('保存一份只允许连接本机 127.0.0.1 的配置，再发一条很短的消息确认模型会回答。')}</p>
        <div className="xn-deploy-actions">
          <button type="button" className="xn-deploy-button xn-deploy-button--primary" disabled={busy || !models.length || !model} onClick={() => void store(true)}>{busy && <LoaderCircle size={14} className="xn-provider-spin" aria-hidden="true" />}{t(busy ? '正在接入…' : done ? '重新保存并测试' : '保存并测试')}</button>
          {!models.length && <button type="button" className="xn-deploy-link" disabled={busy} onClick={() => void store(false)}>{t('还没启动，先保存配置')}</button>}
        </div>
        {error && <p className="xn-deploy-hint" data-tone="error" role="alert">{error}</p>}
        {done && <div className="xn-deploy-ready" data-testid="deploy-ready">
          <p role="status"><Check size={15} aria-hidden="true" />{done.tested ? tf('模型回答了，用时 {0} ms。配置已保存。', [done.tested.ms]) : t('配置已保存，启动模型后就能用。')}</p>
          {done.tested && <LocalRuntimeProbe savesNow providerId={done.provider.id} runKey={done.tested} disabled={busy} onApply={(s) => void applySuggestion(s)} />}
          <div className="xn-deploy-actions">
            <button type="button" className="xn-deploy-button xn-deploy-button--primary" onClick={() => onUse(done.provider.id)}>{t('用它开始对话')}</button>
            <button type="button" className="xn-deploy-button" disabled={done.isDefault} onClick={() => void saveDefaultModelSelection({ providerId: done.provider.id, model: done.provider.model, reasoningEffort: null }).then(() => { if (alive.current) setSaved({ ...done, isDefault: true }); }).catch((r) => { if (alive.current) setError(errorText(r)); })}>{t(done.isDefault ? '已设为默认' : '设为默认')}</button>
          </div>
        </div>}
      </>}
    </li>
  </ol>;
}
