/** Interactive SVG/DOM orbital topology graph with event-sequence scrubber and inline node inspector. */
import React, { useEffect, useMemo, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import {
  actorAccent, DYNAMIC_STATUS_LABELS, formatDuration, formatJson, groupNodesByPhase,
  NODE_KIND_LABELS, nodeDisplayLabel, nodeGlyph, replayNodeStatuses, statusTone,
  type DynamicScriptRun,
} from './orchestratorApi';

type Props = { run: DynamicScriptRun };

type SelectedTarget =
  | { kind: 'args' }
  | { kind: 'output' }
  | { kind: 'node'; id: string };

const COL_W = 204;
const COL_GAP = 46;
const NODE_H = 66;
const NODE_GAP = 14;
const PAD_X = 22;
const HEAD_H = 52;

function statusStroke(status: string): string {
  if (status === 'completed') return 'var(--ok)';
  if (status === 'failed') return 'var(--error)';
  if (status === 'awaiting_user' || status === 'paused' || status === 'interrupted') return 'var(--warn)';
  if (status === 'running' || status === 'queued') return 'var(--info)';
  return 'var(--border-strong)';
}

function clipLabel(text: string, max = 18): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

export function OrchestratorFlowGraph({ run }: Props): React.JSX.Element {
  const events = run.events ?? [];
  const [scrubSeq, setScrubSeq] = useState<number | null>(null);
  const [selected, setSelected] = useState<SelectedTarget | null>(null);

  useEffect(() => {
    setScrubSeq(null);
    setSelected(null);
  }, [run.id]);

  const effectiveStep = scrubSeq === null ? events.length : Math.min(scrubSeq, events.length);
  const liveStatuses = useMemo(() => replayNodeStatuses(run, effectiveStep), [run, effectiveStep]);
  const phaseGroups = useMemo(() => groupNodesByPhase(run), [run]);
  const currentEvent = effectiveStep > 0 ? events[effectiveStep - 1] : undefined;

  const totalCols = phaseGroups.length + 2;
  const maxRows = Math.max(1, ...phaseGroups.map((g) => g.nodes.length));
  const svgW = Math.max(700, PAD_X * 2 + totalCols * COL_W + (totalCols - 1) * COL_GAP);
  const svgH = Math.max(220, HEAD_H + maxRows * (NODE_H + NODE_GAP) + 24);
  const midY = HEAD_H + (maxRows * (NODE_H + NODE_GAP) - NODE_GAP) / 2;
  const colX = (colIdx: number) => PAD_X + colIdx * (COL_W + COL_GAP);

  const columnAnchors = useMemo(() => {
    const anchors: { x: number; y: number; status: string }[][] = [];
    anchors.push([{ x: colX(0), y: midY - NODE_H / 2, status: 'completed' }]);
    phaseGroups.forEach((group, idx) => {
      const cIdx = idx + 1;
      const startY = midY - (group.nodes.length * (NODE_H + NODE_GAP) - NODE_GAP) / 2;
      anchors.push(group.nodes.map((node, rIdx) => ({
        x: colX(cIdx),
        y: startY + rIdx * (NODE_H + NODE_GAP),
        status: liveStatuses.get(node.id) ?? node.status,
      })));
    });
    anchors.push([{ x: colX(totalCols - 1), y: midY - NODE_H / 2, status: effectiveStep >= events.length ? run.status : 'pending' }]);
    return anchors;
  }, [phaseGroups, liveStatuses, effectiveStep, events.length, run.status, totalCols, midY]);

  const selectedNode = selected?.kind === 'node' ? run.nodes[selected.id] : undefined;
  const selectedStatus = selectedNode ? (liveStatuses.get(selectedNode.id) ?? selectedNode.status) : '';

  return (
    <div className="xn-orch-graph" data-testid="orchestrator-flow-graph">
      <div className="xn-orch-graph__bar">
        <button type="button" disabled={!events.length || effectiveStep <= 0} aria-label={tr('上一步事件')} onClick={() => setScrubSeq(Math.max(0, effectiveStep - 1))}>←</button>
        <button type="button" disabled={!events.length || effectiveStep >= events.length} aria-label={tr('下一步事件')} onClick={() => setScrubSeq(effectiveStep + 1 >= events.length ? null : effectiveStep + 1)}>→</button>
        <input
          type="range"
          min={0}
          max={events.length}
          value={effectiveStep}
          disabled={!events.length}
          aria-label={tr('事件序列回放')}
          onChange={(e) => {
            const v = Number(e.currentTarget.value);
            setScrubSeq(v >= events.length ? null : v);
          }}
        />
        <span className="xn-orch-graph__seq">
          {scrubSeq === null ? tr('实时') : `#${effectiveStep} / ${events.length}`}
        </span>
        <button type="button" disabled={scrubSeq === null} onClick={() => setScrubSeq(null)}>
          {tr('回到实时')}
        </button>
      </div>

      {currentEvent && (
        <div className="xn-orch-graph__caption">
          #{currentEvent.seq} · {currentEvent.type}
          {currentEvent.phase ? ` · ${currentEvent.phase}` : ''}
          {currentEvent.nodeId ? ` · ${currentEvent.nodeId}` : ''}
          {currentEvent.message ? ` · ${currentEvent.message}` : ''}
        </div>
      )}

      <div className="xn-orch-graph__canvas">
        <svg className="xn-orch-graph__svg" viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label={tr('编排执行图谱')}>
          <circle cx={svgW / 2} cy={midY} r={Math.min(svgW, svgH) * 0.42} fill="none" stroke="var(--border)" strokeDasharray="2 7" />

          {Array.from({ length: totalCols }, (_, cIdx) => {
            const x = colX(cIdx);
            const title = cIdx === 0
              ? tr('输入 args')
              : cIdx === totalCols - 1
                ? tr('报告与返回值')
                : phaseGroups[cIdx - 1]!.phase;
            const sub = cIdx === 0
              ? (run.writable ? tr('可写模式') : tr('只读模式'))
              : cIdx === totalCols - 1
                ? tf('{0} 份报告', [run.reports.length])
                : `${phaseGroups[cIdx - 1]!.nodes.filter((n) => (liveStatuses.get(n.id) ?? n.status) === 'completed').length}/${phaseGroups[cIdx - 1]!.nodes.length}`;
            return (
              <g key={`col-${cIdx}`}>
                {cIdx > 0 && <line x1={x - COL_GAP / 2} y1={14} x2={x - COL_GAP / 2} y2={svgH - 14} stroke="var(--border)" strokeDasharray="3 5" />}
                <text x={x + COL_W / 2} y={24} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--fg)">{clipLabel(title, 18)}</text>
                <text x={x + COL_W / 2} y={40} textAnchor="middle" fontSize="10.5" fill="var(--fg-muted)">{sub}</text>
              </g>
            );
          })}

          {columnAnchors.slice(0, -1).map((fromList, cIdx) => {
            const toList = columnAnchors[cIdx + 1]!;
            const jx = colX(cIdx) + COL_W + COL_GAP / 2;
            const jy = midY;
            return (
              <g key={`links-${cIdx}`}>
                {fromList.map((src, sIdx) => {
                  const x1 = src.x + COL_W;
                  const y1 = src.y + NODE_H / 2;
                  const settled = src.status === 'completed';
                  return (
                    <path
                      key={`in-${cIdx}-${sIdx}`}
                      d={`M ${x1} ${y1} C ${x1 + 16} ${y1}, ${jx - 14} ${jy}, ${jx} ${jy}`}
                      fill="none"
                      stroke={settled ? 'var(--ok-border)' : 'var(--border-strong)'}
                      strokeWidth={settled ? 1.5 : 1}
                      strokeDasharray={settled ? undefined : '4 4'}
                    />
                  );
                })}
                <circle cx={jx} cy={jy} r={3} fill="var(--bg-card)" stroke="var(--border-strong)" strokeWidth={1.2} />
                {toList.map((dst, dIdx) => {
                  const x2 = dst.x;
                  const y2 = dst.y + NODE_H / 2;
                  const active = dst.status === 'running' || dst.status === 'completed';
                  return (
                    <path
                      key={`out-${cIdx}-${dIdx}`}
                      d={`M ${jx} ${jy} C ${jx + 14} ${jy}, ${x2 - 16} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke={dst.status === 'running' ? 'var(--info)' : dst.status === 'completed' ? 'var(--ok-border)' : 'var(--border-strong)'}
                      strokeWidth={active ? 1.5 : 1}
                      strokeDasharray={active ? undefined : '4 4'}
                    />
                  );
                })}
              </g>
            );
          })}

          <g
            className="xn-orch-graph__node"
            role="button"
            tabIndex={0}
            aria-label={tr('查看输入参数')}
            onClick={() => setSelected({ kind: 'args' })}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected({ kind: 'args' }); } }}
          >
            <rect className="xn-orch-graph__card" x={colX(0)} y={midY - NODE_H / 2} width={COL_W} height={NODE_H} rx={10}
              fill="var(--bg-card)" stroke={selected?.kind === 'args' ? 'var(--fg)' : 'var(--border-strong)'} strokeWidth={selected?.kind === 'args' ? 2 : 1} />
            <circle cx={colX(0) + 24} cy={midY} r={13} fill="var(--bg-subtle)" stroke="var(--ok)" strokeWidth={1.5} />
            <text x={colX(0) + 24} y={midY + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--fg)">⊢</text>
            <text x={colX(0) + 46} y={midY - 5} fontSize="12" fontWeight="600" fill="var(--fg)">{tr('脚本输入参数')}</text>
            <text x={colX(0) + 46} y={midY + 13} fontSize="10.5" fill="var(--fg-muted)">{tf('并发上限 {0}', [run.maxConcurrency])}</text>
          </g>

          {phaseGroups.map((group, pIdx) => {
            const list = columnAnchors[pIdx + 1]!;
            return group.nodes.map((node, rIdx) => {
              const pos = list[rIdx]!;
              const st = pos.status;
              const isSelected = selected?.kind === 'node' && selected.id === node.id;
              const ringColor = statusStroke(st);
              const accent = node.actorId ? actorAccent(node.actorId) : ringColor;
              const duration = formatDuration(node.startedAt, node.endedAt);
              return (
                <g
                  key={node.id}
                  className="xn-orch-graph__node"
                  role="button"
                  tabIndex={0}
                  aria-label={`${nodeDisplayLabel(node)} (${tr(DYNAMIC_STATUS_LABELS[st] || st)})`}
                  onClick={() => setSelected({ kind: 'node', id: node.id })}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected({ kind: 'node', id: node.id }); } }}
                >
                  <title>{`${node.id} · ${nodeDisplayLabel(node)}`}</title>
                  <rect
                    className="xn-orch-graph__card"
                    x={pos.x}
                    y={pos.y}
                    width={COL_W}
                    height={NODE_H}
                    rx={10}
                    fill="var(--bg-card)"
                    stroke={isSelected ? 'var(--fg)' : ringColor}
                    strokeWidth={isSelected ? 2 : 1.2}
                  />
                  {st === 'running' && (
                    <circle cx={pos.x + 24} cy={pos.y + NODE_H / 2} r={17} fill="none" stroke="var(--info)" strokeWidth={1} strokeDasharray="2 3" />
                  )}
                  <circle cx={pos.x + 24} cy={pos.y + NODE_H / 2} r={13} fill="var(--bg-subtle)" stroke={accent} strokeWidth={1.6} />
                  <text x={pos.x + 24} y={pos.y + NODE_H / 2 + 4} textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--fg)">
                    {nodeGlyph(node)}
                  </text>
                  <text x={pos.x + 45} y={pos.y + 27} fontSize="12" fontWeight="600" fill="var(--fg)">
                    {clipLabel(nodeDisplayLabel(node), 17)}
                  </text>
                  <text x={pos.x + 45} y={pos.y + 46} fontSize="10.5" fill="var(--fg-muted)">
                    {`${tr(NODE_KIND_LABELS[node.kind] || node.kind)} · ${duration}${node.importedCache ? ` · ↺${tr('缓存')}` : ''}`}
                  </text>
                </g>
              );
            });
          })}

          <g
            className="xn-orch-graph__node"
            role="button"
            tabIndex={0}
            aria-label={tr('查看报告与返回值')}
            onClick={() => setSelected({ kind: 'output' })}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected({ kind: 'output' }); } }}
          >
            <rect className="xn-orch-graph__card" x={colX(totalCols - 1)} y={midY - NODE_H / 2} width={COL_W} height={NODE_H} rx={10}
              fill="var(--bg-card)" stroke={selected?.kind === 'output' ? 'var(--fg)' : statusStroke(run.status)} strokeWidth={selected?.kind === 'output' ? 2 : 1.2} />
            <circle cx={colX(totalCols - 1) + 24} cy={midY} r={13} fill="var(--bg-subtle)" stroke={statusStroke(run.status)} strokeWidth={1.5} />
            <text x={colX(totalCols - 1) + 24} y={midY + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--fg)">⊣</text>
            <text x={colX(totalCols - 1) + 46} y={midY - 5} fontSize="12" fontWeight="600" fill="var(--fg)">{tr('最终输出')}</text>
            <text x={colX(totalCols - 1) + 46} y={midY + 13} fontSize="10.5" fill="var(--fg-muted)">
              {tf('{0} 报告 · {1}', [run.reports.length, tr(DYNAMIC_STATUS_LABELS[run.status] || run.status)])}
            </text>
          </g>
        </svg>
      </div>

      {selected?.kind === 'args' && (
        <div className="xn-orch-graph__inspector" data-testid="orchestrator-node-inspector">
          <div className="xn-orch-graph__inspector-head">
            <strong>{tr('输入参数 (args)')}</strong>
            <button type="button" onClick={() => setSelected(null)}>{tr('关闭')}</button>
          </div>
          <pre>{formatJson(run.args)}</pre>
        </div>
      )}

      {selected?.kind === 'output' && (
        <div className="xn-orch-graph__inspector" data-testid="orchestrator-node-inspector">
          <div className="xn-orch-graph__inspector-head">
            <strong>{tr('报告与最终返回值')}</strong>
            <button type="button" onClick={() => setSelected(null)}>{tr('关闭')}</button>
          </div>
          <pre>{formatJson({ reports: run.reports, result: run.result, ...(run.error ? { error: run.error } : {}) })}</pre>
        </div>
      )}

      {selectedNode && (
        <div className="xn-orch-graph__inspector" data-testid="orchestrator-node-inspector">
          <div className="xn-orch-graph__inspector-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="xn-orch-glyph">{nodeGlyph(selectedNode)}</span>
              <strong>{nodeDisplayLabel(selectedNode)}</strong>
              <code>{selectedNode.id}</code>
              <span className="xn-orch-chip" data-tone={statusTone(selectedStatus)}>
                {tr(DYNAMIC_STATUS_LABELS[selectedStatus] || selectedStatus)}
              </span>
              {selectedNode.importedCache && <span className="xn-orch-chip" data-tone="info">{tr('缓存复用')}</span>}
            </div>
            <button type="button" onClick={() => setSelected(null)}>{tr('关闭')}</button>
          </div>
          <dl className="xn-orch-graph__kv">
            <div><dt>{tr('类型')}</dt><dd>{tr(NODE_KIND_LABELS[selectedNode.kind] || selectedNode.kind)}</dd></div>
            <div><dt>{tr('所属阶段')}</dt><dd>{selectedNode.phase || '—'}</dd></div>
            <div><dt>{tr('执行体')}</dt><dd>{selectedNode.actorId ? (run.actors[selectedNode.actorId]?.name || selectedNode.actorId) : '—'}</dd></div>
            <div><dt>{tr('模型')}</dt><dd>{selectedNode.model || (selectedNode.actorId ? run.actors[selectedNode.actorId]?.persona.model : undefined) || 'inherit'}</dd></div>
            <div><dt>{tr('耗时')}</dt><dd>{formatDuration(selectedNode.startedAt, selectedNode.endedAt)}</dd></div>
            <div><dt>{tr('时间窗口')}</dt><dd>{selectedNode.startedAt ? `${selectedNode.startedAt.slice(11, 19)} → ${selectedNode.endedAt ? selectedNode.endedAt.slice(11, 19) : '…'}` : '—'}</dd></div>
          </dl>
          {selectedNode.question && <p role="status">{tr('待回答：')}{selectedNode.question}</p>}
          {selectedNode.error && <p role="alert">{selectedNode.error}</p>}
          {selectedNode.result !== undefined && <pre>{formatJson(selectedNode.result)}</pre>}
        </div>
      )}
    </div>
  );
}
