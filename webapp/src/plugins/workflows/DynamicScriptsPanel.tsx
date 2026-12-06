/** Antigravity-grade Dynamic Orchestrator Workbench shell with progress strip, HITL resolve card, and 4 views. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { startSessionPolling } from '../sessions/SessionPolling';
import { t as tr, tf } from '../../i18n';
import { IconWorkflow } from '../../ui/icons';
import { OperationStatus } from '../shared';
import {
  actorAccent, cancelDynamicScript, DYNAMIC_ACTIVE_STATES, DYNAMIC_STATUS_LABELS,
  filterRunEvents, formatDuration, formatEventLine, formatJson, formatRunElapsed,
  getDynamicRun, groupNodesByPhase, listDynamicRuns, NODE_KIND_LABELS,
  nodeDisplayLabel, nodeGlyph, recoverDynamicScript, resolveDynamicNode,
  resumeDynamicScript, selectDynamicRun, startDynamicScript, statusTone,
  updateDynamicConcurrency,
  type DynamicActorView, type DynamicEventView, type DynamicNodeView, type DynamicScriptRun,
} from './orchestratorApi';
import { OrchestratorActorsView } from './OrchestratorActorsView';
import { OrchestratorFlowGraph } from './OrchestratorFlowGraph';
import { OrchestratorScriptEditor, type EditorPrefill } from './OrchestratorScriptEditor';

export { selectDynamicRun };
export type { DynamicActorView, DynamicEventView, DynamicNodeView, DynamicScriptRun };

type SubTab = 'overview' | 'graph' | 'actors' | 'script';
const RING_R = 24;
const RING_C = 2 * Math.PI * RING_R;

function ProgressRing({ completed, total, status }: { completed: number; total: number; status: string }) {
  const ratio = total > 0 ? Math.min(1, completed / total) : status === 'completed' ? 1 : 0;
  return (
    <div className="xn-orch-ring" aria-label={tf('节点完成进度 {0}/{1}', [completed, total])}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle className="xn-orch-ring__orbit" cx="32" cy="32" r="29" />
        <circle className="xn-orch-ring__track" cx="32" cy="32" r={RING_R} />
        <circle className="xn-orch-ring__arc" data-status={status} cx="32" cy="32" r={RING_R}
          strokeDasharray={RING_C} strokeDashoffset={RING_C * (1 - ratio)} transform="rotate(-90 32 32)" />
      </svg>
      <div className="xn-orch-ring__label"><strong>{completed}/{total}</strong><span>{tr('节点')}</span></div>
    </div>
  );
}

function NodeResultPreview({ node }: { node: DynamicNodeView }) {
  const [open, setOpen] = useState(false);
  const summary = useMemo(() => {
    if (node.error) return node.error;
    if (node.question) return node.question;
    return formatJson(node.result).replace(/\s+/g, ' ').slice(0, 120);
  }, [node.error, node.question, node.result]);
  const body = useMemo(() => {
    if (!open) return '';
    return node.error || node.question || formatJson(node.result);
  }, [open, node.error, node.question, node.result]);
  return (
    <details className="xn-orch-node-row__preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{summary}</summary>
      {open && <pre>{body}</pre>}
    </details>
  );
}

export function DynamicScriptsPanel({ sessionId }: { sessionId: string | null }) {
  const [runs, setRuns] = useState<DynamicScriptRun[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<DynamicScriptRun | null>(null);
  const [subTab, setSubTab] = useState<SubTab>('overview');
  const [studioOpen, setStudioOpen] = useState(false);
  const [prefill, setPrefill] = useState<EditorPrefill | null>(null);
  const [liveLimit, setLiveLimit] = useState(4);
  const [answerText, setAnswerText] = useState('');
  const [eventFilter, setEventFilter] = useState<'all' | 'log' | 'node' | 'phase'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const chosen = selectDynamicRun(runs, selectedId);

  useEffect(() => { if (detail) setLiveLimit(detail.maxConcurrency); }, [detail?.id, detail?.maxConcurrency]);

  useEffect(() => {
    setRuns([]); setDetail(null); setSelectedId(''); setError(''); setLoaded(false);
  }, [sessionId]);

  const hasActiveRun = runs.some((item) => DYNAMIC_ACTIVE_STATES.has(item.status))
    || Boolean(detail && DYNAMIC_ACTIVE_STATES.has(detail.status));
  const shouldPoll = !loaded || hasActiveRun;

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const controller = new AbortController();
    const refresh = async () => {
      if (!live || controller.signal.aborted) return;
      try {
        const nextRuns = await listDynamicRuns(sessionId, controller.signal);
        if (!live || controller.signal.aborted) return;
        setRuns(nextRuns);
        const target = selectDynamicRun(nextRuns, selectedId);
        if (target) {
          const full = await getDynamicRun(sessionId, target.id, controller.signal);
          if (live && !controller.signal.aborted) setDetail(full);
        } else {
          setDetail(null);
        }
        if (live && !controller.signal.aborted) setLoaded(true);
      } catch (e) {
        if (live && !controller.signal.aborted && !(e instanceof DOMException && e.name === 'AbortError')) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    };
    if (!shouldPoll) {
      void refresh();
      return () => { live = false; controller.abort(); };
    }
    const stop = startSessionPolling({ refresh, initialDelayMs: 0, visibleDelayMs: 1200 });
    return () => { live = false; stop(); controller.abort(); };
  }, [sessionId, selectedId, shouldPoll]);

  const perform = async (fn: () => Promise<void>) => {
    if (!sessionId) return;
    setBusy(true); setError('');
    try { await fn(); } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally { if (mounted.current) setBusy(false); }
  };

  const run = detail && (!selectedId || detail.id === selectedId) ? detail : chosen;
  const nodes = Object.values(run?.nodes ?? {});
  const actors = Object.values(run?.actors ?? {});
  const completedNodes = nodes.filter((n) => n.status === 'completed').length;
  const awaitingNode = nodes.find((n) => n.status === 'awaiting_user');
  const isRunning = Boolean(run && DYNAMIC_ACTIVE_STATES.has(run.status));
  const phaseGroups = useMemo(() => (run ? groupNodesByPhase(run) : []), [run]);
  const filteredEvents = useMemo(() => filterRunEvents(run?.events, eventFilter), [run?.events, eventFilter]);

  const openAmendStudio = (target: DynamicScriptRun) => {
    setPrefill({
      nonce: Date.now(), name: target.name, description: target.description ?? '',
      argsText: target.args !== undefined ? JSON.stringify(target.args, null, 2) : '{}',
      concurrency: target.maxConcurrency, writable: target.writable, source: target.source,
    });
    setStudioOpen(true);
  };

  if (!sessionId) {
    return (
      <div className="xn-orch-shell" aria-label={tr('动态脚本编排器')}>
        <p>{tr('选择会话后即可查看或启动动态脚本编排。')}</p>
      </div>
    );
  }

  return (
    <div className="xn-orch-shell" aria-label={tr('动态脚本编排器')} data-testid="dynamic-scripts-panel">
      <OrchestratorScriptEditor sessionId={sessionId} open={studioOpen} onToggle={setStudioOpen}
        activeRun={run} prefill={prefill} onRunCreated={(nextRun) => { setSelectedId(nextRun.id); setDetail(nextRun); }} />
      {error && <p role="alert">{error}</p>}

      {run ? (
        <>
          <header className="xn-orch-header">
            <div className="xn-orch-header__title">
              <div className="xn-orch-header__name">
                <IconWorkflow size={16} />
                <h3>{run.name}</h3>
                <code>{run.id.slice(0, 8)}</code>
                <OperationStatus status={run.status} />
                {run.writable && <span className="xn-orch-chip" data-tone="warn">{tr('可写')}</span>}
                {run.importedFrom && <span className="xn-orch-chip" data-tone="info">{tf('修订自 {0}', [run.importedFrom.slice(0, 8)])}</span>}
              </div>
              {run.description && <p className="xn-orch-header__sub">{run.description}</p>}
            </div>

            <div className="xn-orch-header__controls">
              {runs.length > 0 && (
                <select className="xn-orch-select" aria-label={tr('选择动态脚本运行')} value={run.id} onChange={(e) => setSelectedId(e.currentTarget.value)}>
                  {runs.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {tr(DYNAMIC_STATUS_LABELS[item.status] || item.status)}{item.phase ? ` (${item.phase})` : ''} · {item.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              )}
              <div className="xn-orch-concurrency">
                <span>{tr('并发')}</span>
                <input aria-label={tr('脚本实时并发')} type="number" min={1} max={8} value={liveLimit} onChange={(e) => setLiveLimit(Number(e.currentTarget.value))} />
                <button type="button" disabled={busy || liveLimit < 1 || liveLimit > 8} onClick={() => void perform(async () => {
                  setDetail(await updateDynamicConcurrency(sessionId, run.id, liveLimit));
                })}>{tr('更新')}</button>
              </div>
              {['draft', 'paused', 'interrupted'].includes(run.status) && (
                <button type="button" className="xn-operation-primary" disabled={busy || !detail?.digest} onClick={() => void perform(async () => {
                  if (detail?.digest) setDetail(await startDynamicScript(sessionId, run.id, { digest: detail.digest, confirmed: true, allowReal: true }));
                })}>{tr('启动 / 恢复')}</button>
              )}
              <button type="button" className="xn-operation-danger" disabled={busy || !isRunning} onClick={() => void perform(async () => {
                setDetail(await cancelDynamicScript(sessionId, run.id));
              })}>{tr('取消')}</button>
              <button type="button" disabled={busy || isRunning} onClick={() => void perform(async () => {
                setDetail(await recoverDynamicScript(sessionId, run.id));
              })}>{tr('恢复失联锁')}</button>
              <button type="button" onClick={() => openAmendStudio(run)}>{tr('修订脚本')}</button>
            </div>
          </header>

          {run.error && <p role="alert">{run.error}</p>}

          <div className="xn-orch-hero">
            <ProgressRing completed={completedNodes} total={nodes.length} status={run.status} />
            <div className="xn-orch-stepper" aria-label={tr('阶段进度')}>
              {phaseGroups.length > 0 ? phaseGroups.map((group, idx) => (
                <div className="xn-orch-stepper__item" key={group.phase}>
                  {idx > 0 && <span className="xn-orch-stepper__connector" aria-hidden="true" />}
                  <span className="xn-orch-stepper__pill" data-active={run.phase === group.phase && isRunning}
                    data-done={group.nodes.every((n) => n.status === 'completed')}>
                    {group.phase} ({group.nodes.filter((n) => n.status === 'completed').length}/{group.nodes.length})
                  </span>
                </div>
              )) : <span className="xn-orch-stepper__pill">{run.phase || tr('等待阶段信号')}</span>}
            </div>
            <div className="xn-orch-metrics">
              <div className="xn-orch-metric"><strong>{actors.length}</strong><span>{tr('执行体')}</span></div>
              <div className="xn-orch-metric"><strong>{completedNodes}/{nodes.length}</strong><span>{tr('节点')}</span></div>
              <div className="xn-orch-metric"><strong>{run.reports.length}</strong><span>{tr('报告')}</span></div>
              <div className="xn-orch-metric"><strong>{formatRunElapsed(run)}</strong><span>{tr('耗时')}</span></div>
            </div>
          </div>

          {awaitingNode && (
            <div className="xn-orch-attention" data-testid="orchestrator-awaiting-user">
              <div className="xn-orch-attention__head">
                <span className="xn-orch-chip" data-tone="warn">{awaitingNode.kind === 'hole' ? 'JSON Hole' : 'Actor Question'}</span>
                <span>{tr('等待人工响应')} · <code>{awaitingNode.id}</code></span>
              </div>
              <p className="xn-orch-attention__prompt">{awaitingNode.question || tr('请提供继续运行所需的输入：')}</p>
              <div className="xn-orch-attention__form">
                <input aria-label={tr('动态脚本问题回答')} value={answerText} onChange={(e) => setAnswerText(e.currentTarget.value)}
                  placeholder={awaitingNode.kind === 'hole' ? tr('输入 JSON 值，例如 {"approved":true} 或 "yes"') : tr('输入回复给 Actor 的文本')} />
                <button type="button" className="xn-operation-primary" disabled={busy || !answerText.trim()} onClick={() => void perform(async () => {
                  const answer = awaitingNode.kind === 'hole' ? (() => { try { return JSON.parse(answerText); } catch { return answerText; } })() : answerText;
                  await resolveDynamicNode(sessionId, run.id, awaitingNode.id, answer);
                  const refreshed = await getDynamicRun(sessionId, run.id);
                  setDetail(refreshed.digest ? await resumeDynamicScript(sessionId, run.id, { digest: refreshed.digest, confirmed: true, allowReal: refreshed.allowReal }) : refreshed);
                  setAnswerText('');
                })}>{tr('提交并恢复')}</button>
              </div>
            </div>
          )}

          <div className="xn-orch-subtabs" role="tablist" aria-label={tr('编排器子视图')}>
            <button type="button" className="xn-orch-subtab" role="tab" aria-selected={subTab === 'overview'} onClick={() => setSubTab('overview')}>{tr('概览')}</button>
            <button type="button" className="xn-orch-subtab" role="tab" aria-selected={subTab === 'graph'} onClick={() => setSubTab('graph')}>{tr('执行图谱')} <span className="xn-orch-chip">{nodes.length}</span></button>
            <button type="button" className="xn-orch-subtab" role="tab" aria-selected={subTab === 'actors'} onClick={() => setSubTab('actors')}>{tf('执行体 {0}', [actors.length])}</button>
            <button type="button" className="xn-orch-subtab" role="tab" aria-selected={subTab === 'script'} onClick={() => setSubTab('script')}>{tr('脚本与日志')} <span className="xn-orch-chip">{run.events.length}</span></button>
          </div>

          {subTab === 'overview' && (
            <div className="xn-orch-overview">
              <div className="xn-orch-lanes">
                {phaseGroups.map((group) => (
                  <details className="xn-orch-lane" key={group.phase} open>
                    <summary>
                      <span>{group.phase}</span>
                      <span className="xn-orch-lane__meta">{group.nodes.filter((n) => n.status === 'completed').length} / {group.nodes.length} {tr('已完成')}</span>
                    </summary>
                    <div className="xn-orch-node-list">
                      {group.nodes.map((node) => (
                        <div className="xn-orch-node-row" key={node.id}>
                          <span className="xn-orch-glyph" style={{ borderColor: node.actorId ? actorAccent(node.actorId) : undefined }} aria-hidden="true">{nodeGlyph(node)}</span>
                          <div className="xn-orch-node-row__main">
                            <div className="xn-orch-node-row__title">
                              <strong>{nodeDisplayLabel(node)}</strong>
                              <span className="xn-orch-chip">{tr(NODE_KIND_LABELS[node.kind] || node.kind)}</span>
                              <span className="xn-orch-chip" data-tone={statusTone(node.status)}>{tr(DYNAMIC_STATUS_LABELS[node.status] || node.status)}</span>
                              {node.importedCache && <span className="xn-orch-chip" data-tone="info">{tr('缓存复用')}</span>}
                              {node.model && <code>{node.model}</code>}
                            </div>
                            {(node.error || node.question || node.result !== undefined) && <NodeResultPreview node={node} />}
                          </div>
                          <div className="xn-orch-node-row__right"><span>{formatDuration(node.startedAt, node.endedAt)}</span></div>
                        </div>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
              {(run.reports.length > 0 || run.result !== undefined) && (
                <div className="xn-orch-outputs">
                  {run.reports.map((item, idx) => (
                    <div className="xn-orch-output-card" key={idx}>
                      <h4><span>{tf('结构化报告 #{0}', [idx + 1])}</span><span className="xn-orch-chip">report</span></h4>
                      <pre>{formatJson(item)}</pre>
                    </div>
                  ))}
                  {run.result !== undefined && (
                    <div className="xn-orch-output-card">
                      <h4><span>{tr('最终返回值 (result)')}</span><span className="xn-orch-chip" data-tone="ok">JSON</span></h4>
                      <pre>{formatJson(run.result)}</pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {subTab === 'graph' && <OrchestratorFlowGraph run={run} />}
          {subTab === 'actors' && <OrchestratorActorsView sessionId={sessionId} run={run} />}
          {subTab === 'script' && (
            <div className="xn-orch-overview">
              <div className="xn-orch-logs-bar">
                <strong>{tr('脚本源码')}</strong>
                <button type="button" onClick={() => openAmendStudio(run)}>{tr('修订此脚本并复用缓存')}</button>
              </div>
              <pre>{run.source}</pre>
              <div className="xn-orch-logs-bar">
                <strong>{tr('事件与日志流')}</strong>
                {(['all', 'log', 'phase', 'node'] as const).map((kind) => (
                  <button key={kind} type="button" aria-pressed={eventFilter === kind} onClick={() => setEventFilter(kind)}>
                    {kind === 'all' ? tr('全部') : kind === 'log' ? tr('日志') : kind === 'phase' ? tr('阶段') : tr('节点')}
                  </button>
                ))}
              </div>
              <pre>{filteredEvents.map(formatEventLine).join('\n') || tr('暂无匹配事件。')}</pre>
            </div>
          )}
        </>
      ) : (
        <div className="xn-operation-empty xn-operation-empty--small">
          <p>{tr('当前会话暂无动态编排运行；可在对话中调用 run_workflow 或展开上方工作室启动。')}</p>
          <button type="button" onClick={() => setStudioOpen(true)}>{tr('打开脚本工作室')}</button>
        </div>
      )}
    </div>
  );
}
