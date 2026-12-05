/** Actor roster cards with quantum glyph emblems, linked node summary, and lazy transcript viewer. */
import React, { useEffect, useRef, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import {
  actorAccent, actorGlyph, DYNAMIC_STATUS_LABELS, formatDuration, nodeDisplayLabel,
  readActorJournal, type DynamicActorJournalMessage, type DynamicActorView,
  type DynamicNodeView, type DynamicScriptRun,
} from './orchestratorApi';

type Props = {
  sessionId: string;
  run: DynamicScriptRun;
};

function renderContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === undefined || content === null) return '';
  try { return JSON.stringify(content, null, 2); } catch { return String(content); }
}

function roleLabel(role: string): string {
  if (role === 'assistant') return tr('执行体');
  if (role === 'user') return tr('指令输入');
  if (role === 'tool') return tr('工具返回');
  return tr('系统');
}

function ActorCard({ sessionId, runId, actor, nodes }: {
  sessionId: string;
  runId: string;
  actor: DynamicActorView;
  nodes: DynamicNodeView[];
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<DynamicActorJournalMessage[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setOpen(false);
    setMessages(null);
    setError('');
    return () => { abortRef.current?.abort(); };
  }, [runId, actor.id]);

  const loadJournal = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError('');
    try {
      const res = await readActorJournal(sessionId, runId, actor.id, ctrl.signal);
      if (!ctrl.signal.aborted) setMessages(res.messages ?? []);
    } catch (e) {
      if (!ctrl.signal.aborted && !(e instanceof DOMException && e.name === 'AbortError')) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  };

  const toggleTranscript = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (messages === null) void loadJournal();
  };

  const completedCount = nodes.filter((n) => n.status === 'completed').length;
  const failedCount = nodes.filter((n) => n.status === 'failed').length;
  const runningCount = nodes.filter((n) => n.status === 'running' || n.status === 'awaiting_user').length;
  const glyph = actorGlyph(actor.id);
  const accent = actorAccent(actor.id);

  return (
    <article className="xn-orch-actor-card" data-testid={`actor-card-${actor.id}`}>
      <div className="xn-orch-actor-card__head">
        <span className="xn-orch-actor-card__emblem" style={{ borderColor: accent }} aria-hidden="true">
          {glyph}
        </span>
        <div className="xn-orch-actor-card__title">
          <strong>{actor.name || actor.id}</strong>
          <span>{actor.persona.role || tr('通用执行体')} · <code>{actor.id}</code></span>
        </div>
      </div>

      <div className="xn-orch-actor-card__meta">
        <span className="xn-orch-chip" data-tone="info">{actor.persona.model || 'inherit'}</span>
        <span className="xn-orch-chip">{tf('{0} 次调用', [actor.asks])}</span>
        {actor.sessionId && <span className="xn-orch-chip">{tr('已绑定会话')}</span>}
      </div>

      {actor.persona.system && (
        <details className="xn-plan-review">
          <summary>{tr('角色设定 (System)')}</summary>
          <pre>{actor.persona.system}</pre>
        </details>
      )}

      <div className="xn-orch-actor-card__nodes">
        <div>
          <strong>{tr('关联节点')} ({nodes.length})</strong>
          {' · '}
          {tf('{0} 完成', [completedCount])}
          {runningCount > 0 ? ` · ${tf('{0} 进行中', [runningCount])}` : ''}
          {failedCount > 0 ? ` · ${tf('{0} 失败', [failedCount])}` : ''}
        </div>
        {nodes.slice(0, 4).map((node) => (
          <div key={node.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <code>{node.id}</code> {nodeDisplayLabel(node)}
            </span>
            <span>{tr(DYNAMIC_STATUS_LABELS[node.status] || node.status)} · {formatDuration(node.startedAt, node.endedAt)}</span>
          </div>
        ))}
        {nodes.length > 4 && <span>{tf('其余 {0} 个节点…', [nodes.length - 4])}</span>}
      </div>

      <div className="xn-operations-actions">
        <button type="button" aria-expanded={open} onClick={toggleTranscript}>
          {open ? tr('收起对话记录') : tr('对话记录')}
        </button>
        {open && (
          <button type="button" disabled={loading} onClick={() => void loadJournal()}>
            {loading ? tr('加载中…') : tr('刷新记录')}
          </button>
        )}
      </div>

      {error && <p role="alert">{error}</p>}

      {open && messages && (
        messages.length > 0 ? (
          <ol className="xn-orch-journal" aria-label={tr('执行体对话记录')}>
            {messages.map((msg, idx) => (
              <li key={idx} data-role={msg.role}>
                <div className="xn-orch-journal__role">
                  <span>{roleLabel(msg.role)}</span>
                  {msg.tools.length > 0 && <span>{msg.tools.join(', ')}</span>}
                </div>
                {renderContent(msg.content).trim() && <pre>{renderContent(msg.content)}</pre>}
              </li>
            ))}
          </ol>
        ) : (
          <p>{tr('暂无对话记录。')}</p>
        )
      )}
    </article>
  );
}

export function OrchestratorActorsView({ sessionId, run }: Props): React.JSX.Element {
  const actors = Object.values(run.actors ?? {});
  const nodes = Object.values(run.nodes ?? {});

  if (!actors.length) {
    return (
      <div className="xn-operation-empty xn-operation-empty--small">
        <p>{tr('当前运行未创建模型执行体（纯文件读取或计算编排）。')}</p>
      </div>
    );
  }

  return (
    <div className="xn-orch-actors" data-testid="orchestrator-actors-view">
      {actors.map((actor) => (
        <ActorCard
          key={actor.id}
          sessionId={sessionId}
          runId={run.id}
          actor={actor}
          nodes={nodes.filter((node) => node.actorId === actor.id)}
        />
      ))}
    </div>
  );
}
