/**
 * Markdown parsing for transcript prose (react-markdown + GFM). This module and
 * its parser stay out of the startup bundle: `SimpleMarkdown` in XuenessShell
 * loads it right after the first paint and renders plain text until it is ready.
 */
import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, ImageOff, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { CodeContent } from "../../ui/CodeContent";
import type { CodeLanguage } from "../../ui/CodePreview";
import { prepareStreamingMarkdown } from "../../ui/StreamingCommitGate";
import { copyTextToClipboard, MarkdownRenderOptionsContext } from "../../XuenessShell";
import { FileReferenceContext, parseFileReference, referenceLabel, type FileReference } from "../files/fileReference";

function CopyFeedbackAction({
  text,
  testId,
  label,
}: {
  text: string;
  testId: string;
  label: string;
}): React.JSX.Element {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => () => {
    mountedRef.current = false;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const copy = async () => {
    const copied = await copyTextToClipboard(text);
    if (!mountedRef.current) return;
    setState(copied ? "copied" : "failed");
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (mountedRef.current) setState("idle");
    }, copied ? 1200 : 2400);
  };

  return (
    <span className="xn-msg__copy-action">
      <button
        type="button"
        className="xn-msg__copy-button"
        aria-label={label}
        title={label}
        data-testid={testId}
        disabled={text.length === 0}
        onClick={() => void copy()}
      >
        {state === "copied" ? <Check size={14} aria-hidden="true" /> : state === "failed" ? <X size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      <span className={`xn-msg__copy-feedback${state === "failed" ? " xn-msg__copy-feedback--error" : ""}`} role="status" aria-live="polite">
        {state === "copied" ? tr("已复制") : state === "failed" ? tr("复制失败") : ""}
      </span>
    </span>
  );
}

const MARKDOWN_CODE_LANGUAGES: Record<string, CodeLanguage> = {
  bash: "bash", sh: "bash", shell: "bash", zsh: "bash",
  c: "cpp", cpp: "cpp", cxx: "cpp", h: "cpp", hpp: "cpp",
  css: "css", diff: "diff", patch: "diff", go: "go", golang: "go",
  html: "html", xml: "html", js: "javascript", javascript: "javascript", mjs: "javascript",
  jsx: "jsx", json: "json", md: "markdown", markdown: "markdown",
  py: "python", python: "python", rs: "rust", rust: "rust", sql: "sql",
  ts: "typescript", typescript: "typescript", tsx: "tsx", yml: "yaml", yaml: "yaml",
};

function markdownCodeLanguage(info?: string): CodeLanguage | "text" {
  const language = info?.trim().split(/\s+/u)[0]?.toLowerCase().replace(/^\./u, "");
  return language ? MARKDOWN_CODE_LANGUAGES[language] ?? "text" : "text";
}

function markdownNodeText(value: React.ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(markdownNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(value)) return markdownNodeText(value.props.children);
  return "";
}

function MarkdownCodeFence({
  text,
  info,
}: {
  text: string;
  info?: string;
}): React.JSX.Element {
  const options = React.useContext(MarkdownRenderOptionsContext);
  const language = markdownCodeLanguage(info);
  const languageLabel = info?.trim().split(/\s+/u)[0] || tr("纯文本");
  const testId = `xn-copy-code-${React.useId()}`;
  return (
    <div className="xn-md__code-fence" data-menu-mirror=".xn-md__code-header" data-language={language} data-highlight={options.codeHighlightTiming}>
      <header className="xn-md__code-header">
        <span>{languageLabel}</span>
        <CopyFeedbackAction text={text} testId={testId} label={tr("复制代码")} />
      </header>
      <CodeContent text={text} language={language} highlightTiming={options.codeHighlightTiming} />
    </div>
  );
}

function safeMarkdownUrl(url: string): string {
  const safe = defaultUrlTransform(url);
  // Keep the library's conservative protocol allowlist explicit at our render boundary.
  if (!safe || /^(?:javascript|data|vbscript):/iu.test(safe.trim())) return "";
  return safe;
}

/** A link to a file of the project: `[app.ts](src/app.ts:42)`. A web address, or anything with another protocol, is none. */
function linkedFile(href: string): FileReference | null {
  let path = href;
  try { path = decodeURI(href); } catch { /* a stray percent sign is part of the name */ }
  return /^[a-z][a-z0-9+.-]*:(?!\\|\/[^/])(?!\d)/iu.test(path) || /^(?:#|\/\/|mailto:)/iu.test(path) ? null : parseFileReference(path);
}
const FILE_LINK = "xn-file:";
/** Links to local places keep their own marker through the URL filter; the link component turns them into a button, never into an address. A picture under /api/ is this server's own. */
const markdownUrl = (url: string, key: string): string => (key === "href" || key === "src" && !url.startsWith("/api/")) && linkedFile(url) ? FILE_LINK + url : safeMarkdownUrl(url);

/** Opens the file where the conversation offers it; anywhere else, and for names that are no file here, the text stays as it was. */
function FileLink({ reference, children }: { reference: FileReference; children: React.ReactNode }): React.JSX.Element {
  const host = React.useContext(FileReferenceContext), inLink = React.useContext(MarkdownLinkContext), target = host && !inLink ? host.resolve(reference) : null;
  if (!host || !target) return <>{children}</>;
  return <button type="button" className="xn-md__file-link" title={tf("打开 {0}", [referenceLabel(target)])} data-menu="file" data-menu-value={target.path} data-menu-line={target.line ? `${target.line}${target.endLine ? `-${target.endLine}` : ""}` : undefined} onClick={() => host.open(target)}>{children}</button>;
}

/** `![chart](out/chart.png)`: the picture lies in the workspace, not on this server. */
function WorkspacePicture({ reference, alt }: { reference: FileReference; alt: string }): React.JSX.Element | null {
  const host = React.useContext(FileReferenceContext), target = host?.resolve(reference) ?? null, [missing, setMissing] = React.useState(false), name = (target ?? reference).path.split("/").at(-1)!;
  if (!target || !host?.picture || missing) return <FileLink reference={reference}><span className="xn-md__image-alt">{alt.trim() || name}</span></FileLink>;
  return <img src={host.picture(target.path)} alt={alt || name} loading="lazy" className="xn-md__image" data-picture="" data-picture-name={name} data-menu="file" data-menu-value={target.path} tabIndex={0} role="button" title={tf("打开 {0}", [target.path])} onError={() => setMissing(true)} />;
}

/** True while rendering inside a markdown link, where a blocked image must not become a second, nested link. */
const MarkdownLinkContext = React.createContext(false);

type MarkdownImageSource = { kind: "inline"; src: string } | { kind: "remote"; href: string; host: string };

/**
 * Both doors serve pages with `img-src 'self' data: blob:`, so an image from another origin would never load and
 * would tell that server the reader's address. Same-origin images render inline; http(s) images elsewhere are
 * offered as a link the reader can open in the system browser.
 */
function markdownImageSource(raw: string): MarkdownImageSource | null {
  const safe = safeMarkdownUrl(raw);
  if (!safe) return null;
  let url: URL;
  try { url = new URL(safe, window.location.href); } catch { return null; }
  if (url.origin === window.location.origin) return { kind: "inline", src: safe };
  if (url.protocol === "http:" || url.protocol === "https:") return { kind: "remote", href: url.href, host: url.host };
  return null;
}

function MarkdownImage({ src, alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>): React.JSX.Element | null {
  const insideLink = React.useContext(MarkdownLinkContext), file = typeof src === "string" && src.startsWith(FILE_LINK) ? linkedFile(src.slice(FILE_LINK.length)) : null;
  if (file) return <WorkspacePicture reference={file} alt={alt ?? ""} />;
  const source = typeof src === "string" ? markdownImageSource(src) : null;
  // An image that cannot be shown (a data: or script URL, say) still leaves its description in the text.
  if (!source) return alt?.trim() ? <span className="xn-md__image-alt">{alt}</span> : null;
  if (source.kind === "inline") return <img src={source.src} alt={alt ?? ""} loading="lazy" className="xn-md__image" {...insideLink ? {} : { "data-picture": "", tabIndex: 0, role: "button" }} {...props} />;
  const title = tf("已拦截远程图片：{0}", [source.host]);
  const content = <><ImageOff size={14} aria-hidden="true" /><span>{alt?.trim() || source.host}</span></>;
  // Inside a link (a badge, say) the surrounding link stays the one thing to click.
  return insideLink
    ? <span className="xn-md__image-link" title={title}>{content}</span>
    : <a href={source.href} target="_blank" rel="noopener noreferrer" className="xn-md__image-link" title={title}>{content}</a>;
}

const markdownComponents: Components = {
  h1: ({ node: _node, children, ...props }) => <h1 className="xn-md__heading xn-md__heading--1" {...props}>{children}</h1>,
  h2: ({ node: _node, children, ...props }) => <h2 className="xn-md__heading xn-md__heading--2" {...props}>{children}</h2>,
  h3: ({ node: _node, children, ...props }) => <h3 className="xn-md__heading xn-md__heading--3" {...props}>{children}</h3>,
  h4: ({ node: _node, children, ...props }) => <h4 className="xn-md__heading xn-md__heading--4" {...props}>{children}</h4>,
  h5: ({ node: _node, children, ...props }) => <h5 className="xn-md__heading xn-md__heading--5" {...props}>{children}</h5>,
  h6: ({ node: _node, children, ...props }) => <h6 className="xn-md__heading xn-md__heading--6" {...props}>{children}</h6>,
  p: ({ node: _node, children, ...props }) => <p className="xn-md__paragraph" {...props}>{children}</p>,
  ul: ({ node: _node, children, className, ...props }) => <ul className={`xn-md__list xn-md__list--unordered ${className ?? ""}`.trim()} {...props}>{children}</ul>,
  ol: ({ node: _node, children, className, ...props }) => <ol className={`xn-md__list xn-md__list--ordered ${className ?? ""}`.trim()} {...props}>{children}</ol>,
  li: ({ node: _node, children, className, ...props }) => <li className={`xn-md__list-item ${className ?? ""}`.trim()} {...props}>{children}</li>,
  blockquote: ({ node: _node, children, ...props }) => <blockquote className="xn-md__blockquote" {...props}>{children}</blockquote>,
  table: ({ node: _node, children, ...props }) => <div className="xn-md__table-wrap"><table className="xn-md__table" {...props}>{children}</table></div>,
  thead: ({ node: _node, children, ...props }) => <thead {...props}>{children}</thead>,
  tbody: ({ node: _node, children, ...props }) => <tbody {...props}>{children}</tbody>,
  tr: ({ node: _node, children, ...props }) => <tr {...props}>{children}</tr>,
  th: ({ node: _node, children, ...props }) => <th className="xn-md__table-cell xn-md__table-cell--head" {...props}>{children}</th>,
  td: ({ node: _node, children, ...props }) => <td className="xn-md__table-cell" {...props}>{children}</td>,
  a: ({ node: _node, href, children, ...props }) => {
    const file = href?.startsWith(FILE_LINK) ? linkedFile(href.slice(FILE_LINK.length)) : null;
    if (file) return <FileLink reference={file}>{children}</FileLink>;
    const safeHref = href ? safeMarkdownUrl(href) : "";
    if (!safeHref) return <span>{children}</span>;
    const external = /^https?:\/\//iu.test(safeHref);
    return (
      <a href={safeHref} {...props} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
        <MarkdownLinkContext.Provider value>{children}</MarkdownLinkContext.Provider>
      </a>
    );
  },
  img: ({ node: _node, ...props }) => <MarkdownImage {...props} />,
  code: ({ node: _node, children, className, ...props }) => {
    const code = <code className={`xn-md__inline-code ${className ?? ""}`.trim()} {...props}>{children}</code>;
    const reference = className ? null : parseFileReference(markdownNodeText(children));
    return reference ? <FileLink reference={reference}>{code}</FileLink> : code;
  },
  strong: ({ node: _node, children, ...props }) => <strong className="xn-md__bold" {...props}>{children}</strong>,
  em: ({ node: _node, children, ...props }) => <em className="xn-md__italic" {...props}>{children}</em>,
  del: ({ node: _node, children, ...props }) => <del className="xn-md__strike" {...props}>{children}</del>,
  pre: ({ node: _node, children, ...props }) => {
    const child = React.Children.toArray(children)[0];
    if (React.isValidElement<{ children?: React.ReactNode; className?: string }>(child)) {
      const code = child.props;
      return <MarkdownCodeFence text={markdownNodeText(code.children).replace(/\n$/u, "")} info={code.className?.match(/language-([^\s]+)/u)?.[1]} />;
    }
    return <pre className="xn-md__code-block" {...props}>{children}</pre>;
  },
};

const REMARK_PLUGINS = [remarkGfm];

/** Entries kept in the content-keyed markdown element cache before the oldest is evicted. */
export const MARKDOWN_ELEMENT_CACHE_LIMIT = 240;
/** Byte budget for cached markdown sources so large outputs cannot pin unbounded memory. */
export const MARKDOWN_ELEMENT_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const MARKDOWN_SINGLE_ENTRY_MAX_BYTES = 512 * 1024;
const markdownElementCache = new Map<string, { element: React.JSX.Element; bytes: number }>();
let markdownElementCacheBytes = 0;

/** Completed top-level blocks split out of a live stream are cached by content
 * so streaming only reparses the active tail block instead of the full document. */
const STREAMING_BLOCK_CACHE_LIMIT = 128;
const STREAMING_BLOCK_CACHE_MAX_BYTES = 1024 * 1024;
const streamingBlockCache = new Map<string, { element: React.JSX.Element; bytes: number }>();
let streamingBlockCacheBytes = 0;

/** Streaming text is revealed a few characters per frame; while the reveal
 * is inside a withheld row or marker the prepared source is unchanged, so a
 * few recent trees are reused instead of parsing the same source again. */
const streamingElementCache = new Map<string, React.JSX.Element>();
const streamingRawCache = new Map<string, React.JSX.Element>();
const STREAMING_ELEMENT_CACHE_LIMIT = 8;

function compileMarkdown(source: string): React.JSX.Element {
  return ReactMarkdown({
    children: source,
    remarkPlugins: REMARK_PLUGINS,
    components: markdownComponents,
    skipHtml: true,
    urlTransform: markdownUrl,
  });
}

function cachedStreamingBlock(block: string): React.JSX.Element {
  const hit = streamingBlockCache.get(block);
  if (hit) {
    streamingBlockCache.delete(block);
    streamingBlockCache.set(block, hit);
    return hit.element;
  }
  const prepared = prepareStreamingMarkdown(`${block}\n`);
  const element = compileMarkdown(prepared);
  const bytes = block.length * 2;
  if (bytes <= MARKDOWN_SINGLE_ENTRY_MAX_BYTES) {
    streamingBlockCache.set(block, { element, bytes });
    streamingBlockCacheBytes += bytes;
    while (streamingBlockCache.size > STREAMING_BLOCK_CACHE_LIMIT || streamingBlockCacheBytes > STREAMING_BLOCK_CACHE_MAX_BYTES) {
      const oldestKey = streamingBlockCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = streamingBlockCache.get(oldestKey);
      streamingBlockCache.delete(oldestKey);
      if (oldest) streamingBlockCacheBytes -= oldest.bytes;
    }
  }
  return element;
}

/** Split streaming markdown into completed top-level blocks and the active tail.
 * Returns null if the text has no safe top-level split or uses link/footnote
 * definitions that span blocks. */
function splitStreamingMarkdownBlocks(text: string): { settled: string[]; tail: string } | null {
  if (text.length < 256) return null;
  const normalized = text.replace(/\r\n?/gu, "\n");
  if (/^\s{0,3}\[[^\]]+\]:/mu.test(normalized) || /\[\^[^\]]+\]/u.test(normalized)) return null;
  const lines = normalized.split("\n");
  const settled: string[] = [];
  let blockStart = 0;
  let fence: { marker: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/u);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (!fence) fence = { marker: marker[0] ?? "`", length: marker.length };
      else if (fence.marker === marker[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence || line.trim().length > 0) continue;

    // Blank line outside any fence: find the next non-blank line.
    let next = i + 1;
    while (next < lines.length && (lines[next] ?? "").trim().length === 0) next += 1;
    if (next >= lines.length) break;

    const nextLine = lines[next] ?? "";
    // Do not split if the next block could continue an indented/list/quote structure.
    if (/^(?:\s{2,}|\t|[-*+]\s|\d{1,9}[.)]\s|>)/u.test(nextLine)) {
      i = next - 1;
      continue;
    }
    const chunk = lines.slice(blockStart, i).join("\n").trimEnd();
    if (chunk.length > 0) settled.push(chunk);
    blockStart = next;
    i = next - 1;
  }

  if (settled.length === 0) return null;
  return { settled, tail: lines.slice(blockStart).join("\n") };
}

function renderMarkdownElements(text: string, streaming = false): React.JSX.Element {
  const rawHit = streaming ? streamingRawCache.get(text) : undefined;
  if (rawHit) return rawHit;

  let elements: React.JSX.Element;
  if (streaming) {
    const split = splitStreamingMarkdownBlocks(text);
    if (split) {
      const tailSource = prepareStreamingMarkdown(split.tail);
      const cachedTail = streamingElementCache.get(tailSource);
      const tailElement = cachedTail ?? compileMarkdown(tailSource);
      if (!cachedTail) {
        streamingElementCache.set(tailSource, tailElement);
        if (streamingElementCache.size > STREAMING_ELEMENT_CACHE_LIMIT) {
          const oldest = streamingElementCache.keys().next().value;
          if (oldest !== undefined) streamingElementCache.delete(oldest);
        }
      }
      elements = (
        <>
          {split.settled.map((block, index) => (
            <React.Fragment key={index}>{cachedStreamingBlock(block)}</React.Fragment>
          ))}
          {tailElement}
        </>
      );
    } else {
      const source = prepareStreamingMarkdown(text);
      const reused = streamingElementCache.get(source);
      elements = reused ?? compileMarkdown(source);
      if (!reused) {
        streamingElementCache.set(source, elements);
        if (streamingElementCache.size > STREAMING_ELEMENT_CACHE_LIMIT) {
          const oldest = streamingElementCache.keys().next().value;
          if (oldest !== undefined) streamingElementCache.delete(oldest);
        }
      }
    }
    streamingRawCache.set(text, elements);
    if (streamingRawCache.size > STREAMING_ELEMENT_CACHE_LIMIT) streamingRawCache.delete(streamingRawCache.keys().next().value!);
  } else {
    elements = compileMarkdown(text);
  }
  return elements;
}

/**
 * ReactMarkdown element tree for `text`, memoized by exact content: identical
 * markdown (virtual-window remounts, session switches, repeated renders of
 * unchanged history) parses and compiles once. `ReactMarkdown` is a pure
 * function without hooks (react-markdown v10 `Markdown`), so calling it
 * directly here yields the same element tree the JSX path would render.
 * With `cacheResults=false` the tree is rendered fresh and the cache is left
 * untouched (used for still-growing streaming text).
 */
export function cachedMarkdownElements(text: string, cacheResults = true, streaming = false): React.JSX.Element {
  if (!cacheResults) return renderMarkdownElements(text, streaming);
  // Streaming and settled parses of identical source have intentionally
  // different syntax trees (tables/links are deferred while streaming).
  const cacheKey = streaming ? `\u0000streaming:${text}` : text;
  const cached = markdownElementCache.get(cacheKey);
  if (cached) {
    // Re-insert so Map insertion order keeps this entry as most-recently used.
    markdownElementCache.delete(cacheKey);
    markdownElementCache.set(cacheKey, cached);
    return cached.element;
  }
  const element = renderMarkdownElements(text, streaming);
  const bytes = cacheKey.length * 2;
  if (bytes <= MARKDOWN_SINGLE_ENTRY_MAX_BYTES) {
    markdownElementCache.set(cacheKey, { element, bytes });
    markdownElementCacheBytes += bytes;
    while (markdownElementCache.size > MARKDOWN_ELEMENT_CACHE_LIMIT || markdownElementCacheBytes > MARKDOWN_ELEMENT_CACHE_MAX_BYTES) {
      const oldestKey = markdownElementCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = markdownElementCache.get(oldestKey);
      markdownElementCache.delete(oldestKey);
      if (oldest) markdownElementCacheBytes -= oldest.bytes;
    }
  }
  return element;
}
