/** Labels describe the host's current request phase; missing metadata is unknown. */
export function conversationActivityLabel(phase?: string): string {
  switch (phase) {
    case 'waiting_model': return '等待模型响应…';
    case 'queued_model': return '等待模型并发名额…';
    case 'retrying': return '模型请求失败，正在自动重试…';
    case 'restarting': return '模型陷入重复，已丢弃那次回复并重新生成…';
    case 'thinking': return '思考中…';
    case 'generating': return '正在生成回复…';
    case 'tools': return '正在执行工具…';
    case 'compacting': return '正在压缩上下文 · 可能需要几分钟';
    case 'repairing': return '正在修复工具调用格式…';
    case 'verifying': return '回答已完成，正在独立核验…';
    case 'starting': return '正在开始新一轮…';
    default: return '正在处理请求…';
  }
}

export function reasoningIsActive(streaming: boolean | undefined, phase: string | undefined, text: string): boolean {
  return streaming === true && (phase ? phase === 'thinking' : !text.trim());
}
