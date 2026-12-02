import React, { useState } from "react";
import { ChevronDown, ChevronRight, Activity, Brain, CornerDownLeft, Send } from "lucide-react";

export interface ParsedAssistantReply {
  prose: string;
  statusRaw: string;
  options: string[];
  abnormalSummary: string | null;
}

export function extractReplyOptions(text: string): string[] {
  const match = text.match(/(?:^|\n)#{1,4}\s*(?:可选回复|Reply options)[^\n]*\n([\s\S]*)$/u);
  if (!match) return [];
  const options: string[] = [];
  for (const line of match[1]!.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*•]\s*)?(?:\*\*)?(\d+)[.)、．:：]\s*(.+)$/);
    if (!m) continue;
    const cleaned = m[2]!.replace(/\*\*/g, "").replace(/^\s*[:：]\s*/, "").trim();
    if (cleaned) options.push(cleaned);
  }
  return options;
}

export function parseAssistantReply(raw: string): ParsedAssistantReply {
  let working = raw || "";

  // Extract reply options block at the end
  const options = extractReplyOptions(working);
  working = working.replace(/(?:^|\n)#{1,4}\s*(?:可选回复|Reply options)[^\n]*\n[\s\S]*$/u, "").trimEnd();

  // Collect <StatusBlocks>...</StatusBlocks> or standalone <details> status panels
  const statusChunks: string[] = [];
  working = working.replace(/<StatusBlocks\b[^>]*>([\s\S]*?)<\/StatusBlocks>/giu, (_m, inner: string) => {
    statusChunks.push(inner);
    return "";
  });

  if (!statusChunks.length) {
    working = working.replace(
      /<details>\s*<summary>[^<]*(?:查看状态栏|查看异常状态栏|状态栏|Status panel)[^<]*<\/summary>([\s\S]*?)<\/details>/giu,
      (_m, inner: string) => {
        statusChunks.push(inner);
        return "";
      }
    );
  }

  // Handle drift where ## 异常状态监测 precedes <StatusBlocks>
  working = working.replace(/(?:^|\n)(#{1,4}\s*异常状态监测[\s\S]*)$/u, (m) => {
    statusChunks.unshift(m.trim());
    return "";
  });

  const cleanStatusHtml = statusChunks
    .join("\n\n")
    .replace(/<\/?details>/giu, "")
    .replace(/<summary>[\s\S]*?<\/summary>/giu, "")
    .replace(/<\/?p>/giu, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  let abnormalSummary: string | null = null;
  const abMatch = cleanStatusHtml.match(/异常计数与注意[：:]\s*([^\n]+)/u) || cleanStatusHtml.match(/即时[^\n]*?\d+[^\n]*?永续[^\n]*?\d+/u);
  if (abMatch) {
    abnormalSummary = (abMatch[1] || abMatch[0]).trim();
  }

  return {
    prose: working.trim(),
    statusRaw: cleanStatusHtml,
    options,
    abnormalSummary,
  };
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*\n]+?\*\*|`[^`\n]+?`)/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index));
    }
    const token = m[0]!;
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={idx++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(<code key={idx++} className="inline-code">{token.slice(1, -1)}</code>);
    }
    last = regex.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function SafeMarkdown({ text, compact }: { text: string; compact?: boolean }) {
  const lines = text.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let listBuf: string[] = [];
  let keyCounter = 0;

  const flushList = () => {
    if (!listBuf.length) return;
    nodes.push(
      <ul key={`ul-${keyCounter++}`} className={compact ? "md-list md-list--compact" : "md-list"}>
        {listBuf.map((item, idx) => (
          <li key={idx}>{renderInline(item)}</li>
        ))}
      </ul>
    );
    listBuf = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      flushList();
      nodes.push(<hr key={`hr-${keyCounter++}`} className="md-hr" />);
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushList();
      const level = heading[1]!.length;
      nodes.push(
        <div key={`h-${keyCounter++}`} className={`md-h md-h--${level}`}>
          {renderInline(heading[2]!)}
        </div>
      );
      continue;
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      listBuf.push(trimmed.replace(/^[-*•]\s+/, ""));
      continue;
    }
    flushList();
    if (trimmed.startsWith(">")) {
      nodes.push(
        <blockquote key={`bq-${keyCounter++}`} className="md-quote">
          {renderInline(trimmed.replace(/^>\s*/, ""))}
        </blockquote>
      );
      continue;
    }
    nodes.push(
      <p key={`p-${keyCounter++}`} className={compact ? "md-p md-p--compact" : "md-p"}>
        {renderInline(trimmed)}
      </p>
    );
  }
  flushList();

  return <div className="md-root">{nodes}</div>;
}

interface Props {
  content: string;
  reasoning?: string;
  isStreaming?: boolean;
  isLastAssistant?: boolean;
  onSendOption?: (opt: string) => void;
  onFillOption?: (opt: string) => void;
}

export function AssistantMessageContent({
  content,
  reasoning,
  isStreaming,
  isLastAssistant,
  onSendOption,
  onFillOption,
}: Props) {
  const [showReasoning, setShowReasoning] = useState(false);
  const [showStatus, setShowStatus] = useState(false);

  const parsed = parseAssistantReply(content);

  return (
    <div className="assistant-body">
      {reasoning && reasoning.trim().length > 0 && (
        <div className="collapsible-box collapsible-box--think">
          <button
            type="button"
            className="collapsible-trigger"
            onClick={() => setShowReasoning((v) => !v)}
          >
            <Brain size={14} />
            <span>思考过程（{reasoning.length} 字）</span>
            {showReasoning ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          {showReasoning && <pre className="reasoning-pre">{reasoning}</pre>}
        </div>
      )}

      {parsed.prose ? (
        <SafeMarkdown text={parsed.prose} />
      ) : isStreaming ? (
        <p className="muted-hint">正在生成中...</p>
      ) : null}

      {parsed.statusRaw && (
        <div className="collapsible-box collapsible-box--status">
          <button
            type="button"
            className="collapsible-trigger"
            onClick={() => setShowStatus((v) => !v)}
          >
            <Activity size={14} />
            <span className="status-trigger-label">
              查看状态栏
              {parsed.abnormalSummary ? ` · ${parsed.abnormalSummary.slice(0, 26)}` : ""}
            </span>
            {showStatus ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          {showStatus && (
            <div className="status-panel-body">
              <SafeMarkdown text={parsed.statusRaw} compact />
            </div>
          )}
        </div>
      )}

      {isLastAssistant && !isStreaming && parsed.options.length > 0 && (
        <div className="quick-options">
          <div className="quick-options__title">可选回复（轻触直接发送，右侧填入可编辑）</div>
          {parsed.options.map((opt, idx) => (
            <div key={idx} className="quick-option-row">
              <button
                type="button"
                className="quick-option-send"
                onClick={() => onSendOption?.(opt)}
              >
                <span className="quick-option-num">{idx + 1}</span>
                <span className="quick-option-text">{opt}</span>
                <Send size={13} className="quick-option-icon" />
              </button>
              <button
                type="button"
                className="quick-option-fill"
                title="填入输入框"
                onClick={() => onFillOption?.(opt)}
              >
                <CornerDownLeft size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
