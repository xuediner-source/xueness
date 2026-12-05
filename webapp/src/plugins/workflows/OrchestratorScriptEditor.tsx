/** Collapsible authoring & amendment studio with starter templates, live diagnostics, and cache-reusing amend. */
import React, { useEffect, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import { IconNewTask } from '../../ui/icons';
import {
  amendDynamicScript, compileDynamicScript, DYNAMIC_ACTIVE_STATES, ORCHESTRATOR_TEMPLATES,
  runDynamicScript, type DynamicCompileResult, type DynamicScriptRun,
} from './orchestratorApi';

export type EditorPrefill = {
  nonce: number;
  name: string;
  description: string;
  argsText: string;
  concurrency: number;
  writable: boolean;
  source: string;
};

type Props = {
  sessionId: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  activeRun: DynamicScriptRun | null;
  prefill?: EditorPrefill | null;
  onRunCreated: (run: DynamicScriptRun) => void;
};

function summarizeSites(sites: DynamicCompileResult['sites']): [string, number][] {
  const counts = new Map<string, number>();
  for (const site of sites) counts.set(site.kind, (counts.get(site.kind) ?? 0) + 1);
  return [...counts.entries()];
}

export function OrchestratorScriptEditor({
  sessionId, open, onToggle, activeRun, prefill, onRunCreated,
}: Props): React.JSX.Element {
  const initial = ORCHESTRATOR_TEMPLATES[0]!;
  const [templateId, setTemplateId] = useState(initial.id);
  const [name, setName] = useState(initial.title);
  const [description, setDescription] = useState(initial.summary);
  const [argsText, setArgsText] = useState(initial.args);
  const [concurrency, setConcurrency] = useState(initial.concurrency);
  const [writable, setWritable] = useState(initial.writable);
  const [source, setSource] = useState(initial.source);
  const [compileResult, setCompileResult] = useState<DynamicCompileResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!prefill) return;
    setTemplateId('');
    setName(prefill.name);
    setDescription(prefill.description);
    setArgsText(prefill.argsText);
    setConcurrency(prefill.concurrency);
    setWritable(prefill.writable);
    setSource(prefill.source);
    setCompileResult(null);
    setError('');
    setNotice('');
  }, [prefill?.nonce]);

  const applyTemplate = (id: string) => {
    const tpl = ORCHESTRATOR_TEMPLATES.find((item) => item.id === id);
    if (!tpl) return;
    setTemplateId(tpl.id);
    setName(tpl.title);
    setDescription(tpl.summary);
    setArgsText(tpl.args);
    setConcurrency(tpl.concurrency);
    setWritable(tpl.writable);
    setSource(tpl.source);
    setCompileResult(null);
    setError('');
    setNotice('');
  };

  const parseArgs = (): unknown => {
    const trimmed = argsText.trim();
    if (!trimmed) return undefined;
    try { return JSON.parse(trimmed); } catch {
      throw new Error(tr('脚本参数 args 必须是合法 JSON。'));
    }
  };

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const canAmend = Boolean(activeRun && !DYNAMIC_ACTIVE_STATES.has(activeRun.status));
  const lineCount = source ? source.split('\n').length : 0;

  return (
    <section className="xn-orch-studio" aria-label={tr('编排脚本工作室')}>
      <div className="xn-orch-studio__head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconNewTask size={15} />
          <strong>{tr('脚本编写与修订工作室')}</strong>
          <span className="xn-orch-chip">{tf('{0} 行', [lineCount])}</span>
        </div>
        <button type="button" aria-expanded={open} onClick={() => onToggle(!open)}>
          {open ? tr('收起编辑器') : tr('新建 / 修订脚本')}
        </button>
      </div>

      {open && (
        <>
          <div className="xn-orch-studio__templates" role="group" aria-label={tr('编排预设模板')}>
            {ORCHESTRATOR_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="xn-orch-template-pill"
                data-selected={templateId === tpl.id}
                onClick={() => applyTemplate(tpl.id)}
              >
                {tr(tpl.title)}
              </button>
            ))}
          </div>

          <div className="xn-orch-studio__grid">
            <label className="xn-orch-studio__field">
              <span>{tr('名称')}</span>
              <input aria-label={tr('编排脚本名称')} value={name} maxLength={120} onChange={(e) => setName(e.currentTarget.value)} />
            </label>
            <label className="xn-orch-studio__field">
              <span>{tr('目标简述')}</span>
              <input aria-label={tr('编排目标简述')} value={description} maxLength={500} placeholder={tr('可选：说明本次编排目标')} onChange={(e) => setDescription(e.currentTarget.value)} />
            </label>
          </div>

          <label className="xn-orch-studio__field">
            <span>{tr('编排脚本 (TypeScript 子集)')}</span>
            <textarea
              aria-label={tr('动态编排脚本源码')}
              rows={11}
              value={source}
              onChange={(e) => { setSource(e.currentTarget.value); setCompileResult(null); }}
            />
          </label>

          <div className="xn-orch-studio__grid">
            <label className="xn-orch-studio__field">
              <span>{tr('输入参数 args (JSON)')}</span>
              <textarea aria-label={tr('编排脚本 args')} rows={3} value={argsText} onChange={(e) => setArgsText(e.currentTarget.value)} />
            </label>
            <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
              <label className="xn-orch-studio__field">
                <span>{tr('并发上限 (1-8)')}</span>
                <input
                  aria-label={tr('新建脚本并发上限')}
                  type="number"
                  min={1}
                  max={8}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Math.max(1, Math.min(8, Number(e.currentTarget.value) || 1)))}
                />
              </label>
              <label className="xn-plan-approval">
                <input type="checkbox" checked={writable} onChange={(e) => setWritable(e.currentTarget.checked)} />
                {tr('允许 Actor 修改工作区文件')}
              </label>
            </div>
          </div>

          {error && <p role="alert">{error}</p>}
          {notice && <p className="xn-operation-notice" role="status">{notice}</p>}

          {compileResult && (
            <div className="xn-orch-studio__diag" data-ok={String(compileResult.ok)} data-testid="orchestrator-compile-diagnostics">
              {compileResult.ok ? (
                <>
                  <strong>{tf('编译通过：识别到 {0} 个编排位点', [compileResult.sites.length])}</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {summarizeSites(compileResult.sites).map(([kind, count]) => (
                      <span key={kind} className="xn-orch-chip">{kind} ×{count}</span>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <strong>{tf('发现 {0} 处编译诊断', [compileResult.diagnostics.length])}</strong>
                  <ul>
                    {compileResult.diagnostics.map((d, idx) => (
                      <li key={idx}>{`${d.line}:${d.column} [${d.code}] ${d.message}`}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          <div className="xn-operations-actions">
            <button
              type="button"
              disabled={busy || !source.trim()}
              onClick={() => void runAction(async () => {
                const res = await compileDynamicScript(sessionId, source);
                setCompileResult(res);
              })}
            >
              {tr('编译检查')}
            </button>
            <button
              type="button"
              className="xn-operation-primary"
              disabled={busy || !source.trim()}
              onClick={() => void runAction(async () => {
                const parsedArgs = parseArgs();
                const started = await runDynamicScript(sessionId, {
                  name: name.trim() || 'Dynamic workflow',
                  ...(description.trim() ? { description: description.trim() } : {}),
                  source,
                  ...(parsedArgs === undefined ? {} : { args: parsedArgs }),
                  maxConcurrency: concurrency,
                  writable,
                  confirmed: true,
                  allowReal: true,
                  waitMsBeforeAsync: 1500,
                });
                setCompileResult(null);
                onRunCreated(started);
                onToggle(false);
              })}
            >
              {tr('批准并运行')}
            </button>
            {activeRun && (
              <button
                type="button"
                disabled={busy || !canAmend || !source.trim()}
                onClick={() => void runAction(async () => {
                  const amended = await amendDynamicScript(sessionId, activeRun.id, source);
                  setCompileResult(null);
                  setNotice(tr('已创建修订草稿并继承可复用只读缓存。'));
                  onRunCreated(amended);
                })}
              >
                {tr('基于当前运行修订并复用缓存')}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
