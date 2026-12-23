import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Copy, FolderOpen, Quote, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { CodeContent } from "../../ui/CodeContent";
import { FileChip } from "../../ui/FileChip";
import { copyTextToClipboard, SimpleMarkdown } from "../../XuenessShell";
import { loadFilePreview, type FilePreview } from "../../xuenessWorkbench";
import { FileReferenceContext, referenceLabel, resolveFileReference, type FileReference, type FileReferenceHost } from "./fileReference";
import { useSelectedLines } from "./useSelectedLines";
import "./file-peek.css";

/** Makes the file references inside `children` open in a drawer beside the conversation. */
export function FileReferences({ enabled, sessionId, root, files, loadFiles, onOpenPanel, onQuote, children }: {
  enabled: boolean;
  sessionId: string;
  root?: string;
  files: readonly string[];
  /** Fetches the listing; without it a bare file name is not known to be a file. */
  loadFiles: (sessionId: string) => Promise<void>;
  /** Opens the file in the files panel. */
  onOpenPanel: (path: string) => void;
  /** Puts a reference to the place into the message being written. */
  onQuote: (text: string) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const [target, setTarget] = useState<FileReference | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const host = useMemo<FileReferenceHost | null>(() => enabled ? {
    resolve: (reference) => resolveFileReference(reference, root, files),
    open: (next) => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setTarget(next); },
  } : null, [enabled, root, files]);
  useEffect(() => { setTarget(null); }, [sessionId, enabled]);
  // After the conversation has settled; it is only needed to tell names apart.
  const listed = files.length > 0;
  useEffect(() => {
    if (!enabled || listed) return;
    const timer = setTimeout(() => { void loadFiles(sessionId); }, 800);
    return () => clearTimeout(timer);
  }, [enabled, listed, sessionId, loadFiles]);
  const close = () => { setTarget(null); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); };
  return (
    <FileReferenceContext.Provider value={host}>
      {children}
      {target && enabled && <FilePeek sessionId={sessionId} target={target} onClose={close}
        onOpenPanel={() => { setTarget(null); onOpenPanel(target.path); }} onQuote={(place) => { onQuote(`\`${referenceLabel(place)}\` `); close(); }} />}
    </FileReferenceContext.Provider>
  );
}

const MARKDOWN = /\.(?:md|markdown|mdx)$/iu;

function FilePeek({ sessionId, target, onClose, onOpenPanel, onQuote }: { sessionId: string; target: FileReference; onClose: () => void; onOpenPanel: () => void; onQuote: (place: FileReference) => void }): React.JSX.Element {
  const [state, setState] = useState<{ path: string; file: FilePreview | null; error: string }>({ path: "", file: null, error: "" });
  const [copied, setCopied] = useState(false);
  const panel = useRef<HTMLElement>(null), title = useId(), selected = useSelectedLines(panel);
  // The selected lines are what is meant now; without a selection it is the place that was opened.
  const place: FileReference = selected ? { path: target.path, line: selected[0], ...selected[1] > selected[0] ? { endLine: selected[1] } : {} } : target;
  useEffect(() => {
    const request = new AbortController();
    void loadFilePreview(sessionId, target.path, request.signal, true).then((result) => {
      if (!request.signal.aborted) setState({ path: target.path, file: result.ok ? result.value : null, error: result.ok ? "" : result.error });
    });
    return () => request.abort();
  }, [sessionId, target.path]);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); setCopied(false); }, [target]);
  const file = state.path === target.path ? state.file : null, error = state.path === target.path ? state.error : "";
  const cut = target.path.lastIndexOf("/"), lines = file ? file.text.split("\n").length : 0;
  const beyond = !!file && !file.image && !file.embed && !!target.line && target.line > lines;
  return (
    <aside ref={panel} className="xn-file-peek" role="dialog" aria-labelledby={title} tabIndex={-1} data-testid="file-peek"
      onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <header>
        <h2 id={title}><FileChip name={target.path.slice(cut + 1)} dir={cut > 0 ? target.path.slice(0, cut) : undefined} title={target.path} />
          {place.line && <span className="xn-file-peek__line" data-selected={selected ? "" : undefined}>{place.endLine ? tf("第 {0}–{1} 行", [place.line, place.endLine]) : tf("第 {0} 行", [place.line])}</span>}</h2>
        <button type="button" aria-label={tr("引用到输入框")} title={tr("引用到输入框")} onMouseDown={(event) => event.preventDefault()} onClick={() => onQuote(place)}><Quote size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={copied ? tr("已复制") : tr("复制路径")} title={copied ? tr("已复制") : tr("复制路径")} onMouseDown={(event) => event.preventDefault()} onClick={() => void copyTextToClipboard(referenceLabel(place)).then(setCopied)}><Copy size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={tr("在文件面板打开")} title={tr("在文件面板打开")} onClick={onOpenPanel}><FolderOpen size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={tr("关闭")} title={tr("关闭")} onClick={onClose}><X size={15} aria-hidden="true" /></button>
      </header>
      <div className="xn-file-peek__body" tabIndex={0} role="region" aria-label={target.path}>
        {error ? <p className="xn-file-peek__note" role="alert">{tf("打不开这个文件：{0}", [error])}</p>
          : !file ? <p className="xn-file-peek__note" role="status">{tr("正在读取…")}</p>
            : file.image ? <img src={file.image} alt={target.path} />
              : file.embed || file.office ? <p className="xn-file-peek__note">{tr("这种文件请在文件面板里预览。")}</p>
                : <>
                  {beyond && <p className="xn-file-peek__note">{file.truncated ? tr("文件太长，这一行不在预览范围内。") : tf("文件现在只有 {0} 行，可能在这条回复之后改过。", [lines])}</p>}
                  {MARKDOWN.test(target.path) && !target.line ? <div className="xn-file-peek__prose"><SimpleMarkdown text={file.text} /></div>
                    : <CodeContent text={file.text} path={target.path} focusLines={target.line && !beyond ? [target.line, target.endLine ?? target.line] : undefined} />}
                  {file.truncated && !beyond && <p className="xn-file-peek__note">{tr("文件太长，只显示前面一部分。")}</p>}
                </>}
      </div>
    </aside>
  );
}
