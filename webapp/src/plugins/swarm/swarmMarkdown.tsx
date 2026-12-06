/**
 * Lightweight XSS-safe markdown renderer for swarm board posts: headings, lists,
 * fenced code blocks, inline code, bold, status pills, clickable #seq citations,
 * and clickable @member / @#channel pills. Zero external markdown dependencies.
 */
import React from "react";

interface SwarmMarkdownProps {
  text: string;
  onCite?: (seq: number) => void;
  onMention?: (mention: string) => void;
}

const TOKEN_RE = /(\*\*[^*\n]+\*\*|\[(?:done|stall|blocked|verdict)\]|#[1-9]\d*|@#[a-z][a-z0-9-]{0,23}|@[a-z][a-z0-9_-]{0,31})/gi;
const STATUS_CLASS: Record<string, string> = {
  "[done]": "done",
  "[stall]": "stall",
  "[blocked]": "blocked",
  "[verdict]": "verdict",
};
const WORD_CHAR = /[a-zA-Z0-9_-]/;

function renderPlainSegment(
  segment: string,
  keyPrefix: string,
  onCite?: (seq: number) => void,
  onMention?: (mention: string) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let cursor = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(segment)) !== null) {
    const start = match.index;
    const token = match[0];
    const end = start + token.length;
    const prev = start > 0 ? segment[start - 1]! : "";
    const next = end < segment.length ? segment[end]! : "";
    const isBoundaryTarget = token.startsWith("@") || token.startsWith("#");
    if (
      isBoundaryTarget &&
      (WORD_CHAR.test(prev) || (token.startsWith("@") && (next === "/" || (next === "." && WORD_CHAR.test(segment[end + 1] ?? "")))))
    ) {
      continue;
    }
    if (start > cursor) out.push(segment.slice(cursor, start));

    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      out.push(<strong key={`${keyPrefix}-b-${start}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("[")) {
      const tone = STATUS_CLASS[token.toLowerCase()] ?? "done";
      out.push(<span key={`${keyPrefix}-s-${start}`} className="xn-swarm-md__pill" data-pill={tone}>{token}</span>);
    } else if (token.startsWith("#")) {
      const seq = Number(token.slice(1));
      out.push(
        <button key={`${keyPrefix}-c-${start}`} type="button" className="xn-swarm-cite" onClick={() => onCite?.(seq)}>
          {token}
        </button>,
      );
    } else {
      out.push(
        <button key={`${keyPrefix}-m-${start}`} type="button" className="xn-swarm-mention" onClick={() => onMention?.(token)}>
          {token}
        </button>,
      );
    }
    cursor = end;
  }
  if (cursor < segment.length) out.push(segment.slice(cursor));
  return out;
}

function renderInline(
  line: string,
  keyPrefix: string,
  onCite?: (seq: number) => void,
  onMention?: (mention: string) => void,
): React.ReactNode[] {
  const parts = line.split(/(`[^`\n]+`)/g);
  const out: React.ReactNode[] = [];
  parts.forEach((part, index) => {
    if (!part) return;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      out.push(<code key={`${keyPrefix}-code-${index}`} className="xn-swarm-md__code">{part.slice(1, -1)}</code>);
    } else {
      out.push(...renderPlainSegment(part, `${keyPrefix}-${index}`, onCite, onMention));
    }
  });
  return out;
}

export function SwarmMarkdown({ text, onCite, onMention }: SwarmMarkdownProps): React.JSX.Element {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <div key={`pre-${i}`} className="xn-swarm-md__prewrap">
          {lang && <span className="xn-swarm-md__lang">{lang}</span>}
          <pre className="xn-swarm-md__pre"><code>{codeLines.join("\n")}</code></pre>
        </div>,
      );
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push(
        <div key={`h-${i}`} className="xn-swarm-md__heading" data-level={heading[1]!.length}>
          {renderInline(heading[2]!, `h-${i}`, onCite, onMention)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*[-*]\s+(.+)$/.test(lines[i]!)) {
        const content = /^\s*[-*]\s+(.+)$/.exec(lines[i]!)![1]!;
        items.push(<li key={`ul-${i}`}>{renderInline(content, `ul-${i}`, onCite, onMention)}</li>);
        i += 1;
      }
      blocks.push(<ul key={`uls-${i}`} className="xn-swarm-md__list">{items}</ul>);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*\d+\.\s+(.+)$/.test(lines[i]!)) {
        const content = /^\s*\d+\.\s+(.+)$/.exec(lines[i]!)![1]!;
        items.push(<li key={`ol-${i}`}>{renderInline(content, `ol-${i}`, onCite, onMention)}</li>);
        i += 1;
      }
      blocks.push(<ol key={`ols-${i}`} className="xn-swarm-md__list xn-swarm-md__list--ordered">{items}</ol>);
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^```/.test(lines[i]!) &&
      !/^#{1,3}\s+/.test(lines[i]!) &&
      !/^\s*[-*]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="xn-swarm-md__p">
        {paraLines.map((pLine, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pLine, `p-${i}-${idx}`, onCite, onMention)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return <div className="xn-swarm-md">{blocks}</div>;
}

export default SwarmMarkdown;
