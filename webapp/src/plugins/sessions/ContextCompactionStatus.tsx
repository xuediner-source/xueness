import { t as tr, tf } from '../../i18n';
import { conversationCompactionLabel, type ConversationCompactionMarker } from './conversationCompaction';
import './context-compaction-status.css';

/**
 * One line across the conversation with the words in its middle, as Codex tells it: light runs from both ends towards the
 * middle and three lines draw together while the context is being condensed; then it stands still as the boundary.
 */
export function ContextCompactionStatus({ complete = false, label, detail }: { complete?: boolean; label?: string; detail?: string }) {
  return <span className="xn-context-compaction-status" data-state={complete ? 'complete' : 'running'} title={detail}>
    <span className="xn-context-compaction-status__words">
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.5 3H4.2A1.7 1.7 0 0 0 2.5 4.7v10.6A1.7 1.7 0 0 0 4.2 17h1.3M14.5 3h1.3a1.7 1.7 0 0 1 1.7 1.7v10.6a1.7 1.7 0 0 1-1.7 1.7h-1.3" />
        <path d="M7 6h6" /><path d="M7 10h6" /><path d="M7 14h6" />
      </svg>
      <span>{label ?? tr(complete ? '上下文已自动压缩' : '正在压缩上下文 · 可能需要几分钟')}</span>
    </span>
  </span>;
}

export function CompactionBoundary({ marker }: { marker: ConversationCompactionMarker }) {
  const label = conversationCompactionLabel(marker), { preCompactTokens: before, postCompactTokens: after } = marker.latest ?? {};
  const size = typeof before === 'number' && typeof after === 'number' && before > 0 ? tf('对话已压缩：约 {0} → {1} token', [before.toLocaleString('en-US'), after.toLocaleString('en-US')]) : null;
  const detail = [size, tr('此边界以上的历史已压缩或掩码出模型上下文，原文保留在会话日志。')].filter(Boolean).join('\n');
  return <div className="xn-zc-compaction" data-testid="timeline-compaction-boundary" role="note" aria-label={`${label} ${detail}`}>
    <ContextCompactionStatus complete label={label} detail={detail} />
  </div>;
}
