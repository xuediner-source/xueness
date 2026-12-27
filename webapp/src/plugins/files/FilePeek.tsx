import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Copy, FolderOpen, Quote, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { FileChip } from "../../ui/FileChip";
import { copyTextToClipboard } from "../../XuenessShell";
import { loadFilePreview, type FilePreview } from "../../xuenessWorkbench";
import { FileElsewhere, filePeek } from "./fileActions";
import { FileView, fileContentUrl, isText, MARKDOWN, type ShownFile } from "./FileView";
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
  const [target, setTarget] = useState<FileReference & { given?: ShownFile } | null>(null);
  const opener = useRef<HTMLElement | null>(null), here = useRef<HTMLSpanElement>(null);
  const host = useMemo<FileReferenceHost | null>(() => enabled ? {
    resolve: (reference) => resolveFileReference(reference, root, files),
    open: (next) => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setTarget(next); },
    show: (path, given) => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setTarget({ path, given }); },
    picture: (path) => fileContentUrl(sessionId, path),
  } : null, [enabled, root, files, sessionId]);
  useEffect(() => { setTarget(null); }, [sessionId, enabled]);
  useEffect(() => host ? filePeek(host.open, () => !!here.current?.parentElement?.getClientRects().length) : undefined, [host]);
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
      <span ref={here} hidden />
      {target && enabled && <FilePeek sessionId={sessionId} target={target} onClose={close}
        onOpenPanel={() => { setTarget(null); onOpenPanel(target.path); }} onQuote={(place) => { onQuote(`\`${referenceLabel(place)}\` `); close(); }} />}
    </FileReferenceContext.Provider>
  );
}

function FilePeek({ sessionId, target, onClose, onOpenPanel, onQuote }: { sessionId: string; /** With `given` it is a file as it was sent, not one of the workspace. */ target: FileReference & { given?: ShownFile }; onClose: () => void; onOpenPanel: () => void; onQuote: (place: FileReference) => void }): React.JSX.Element {
  const [state, setState] = useState<{ path: string; file: FilePreview | null; error: string }>({ path: "", file: null, error: "" }), { given } = target;
  const [copied, setCopied] = useState(false);
  const panel = useRef<HTMLElement>(null), title = useId(), selected = useSelectedLines(panel);
  // The selected lines are what is meant now; without a selection it is the place that was opened.
  const place: FileReference = selected ? { path: target.path, line: selected[0], ...selected[1] > selected[0] ? { endLine: selected[1] } : {} } : target;
  useEffect(() => {
    if (given) return;
    const request = new AbortController();
    void loadFilePreview(sessionId, target.path, request.signal, true).then((result) => {
      if (!request.signal.aborted) setState({ path: target.path, file: result.ok ? result.value : null, error: result.ok ? "" : result.error });
    });
    return () => request.abort();
  }, [sessionId, target.path, given]);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); setCopied(false); }, [target]);
  const file: ShownFile | null = given ?? (state.path === target.path ? state.file : null), error = !given && state.path === target.path ? state.error : "";
  const cut = target.path.lastIndexOf("/"), text = file && isText(file) ? file.text : null, lines = text === null ? 0 : text.split("\n").length;
  const beyond = text !== null && !!target.line && target.line > lines;
  return (
    <aside ref={panel} className="xn-file-peek" role="dialog" aria-labelledby={title} tabIndex={-1} data-testid="file-peek"
      onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
      <header>
        <h2 id={title}><FileChip name={target.path.slice(cut + 1)} dir={cut > 0 ? target.path.slice(0, cut) : undefined} title={target.path} />
          {place.line && <span className="xn-file-peek__line" data-selected={selected ? "" : undefined}>{place.endLine ? tf("第 {0}–{1} 行", [place.line, place.endLine]) : tf("第 {0} 行", [place.line])}</span>}</h2>
        {given ? <span className="xn-file-peek__line">{tr("发出时的内容")}</span> : <>
        <button type="button" aria-label={tr("引用到输入框")} title={tr("引用到输入框")} onMouseDown={(event) => event.preventDefault()} onClick={() => onQuote(place)}><Quote size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={copied ? tr("已复制") : tr("复制路径")} title={copied ? tr("已复制") : tr("复制路径")} onMouseDown={(event) => event.preventDefault()} onClick={() => void copyTextToClipboard(referenceLabel(place)).then(setCopied)}><Copy size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={tr("在文件面板打开")} title={tr("在文件面板打开")} onClick={onOpenPanel}><FolderOpen size={14} aria-hidden="true" /></button></>}
        <button type="button" aria-label={tr("关闭")} title={tr("关闭")} onClick={onClose}><X size={15} aria-hidden="true" /></button>
      </header>
      <div className="xn-file-peek__body" tabIndex={0} role="region" aria-label={target.path}>
        {error ? <FileElsewhere path={target.path} role="alert" reason={/[。.]$/u.test(error) ? error : tf("打不开这个文件：{0}", [error])} />
          : !file ? <p className="xn-file-peek__note" role="status">{tr("正在读取…")}</p>
            : <>
              {beyond && <p className="xn-file-peek__note">{file.truncated ? tr("文件太长，这一行不在预览范围内。") : tf("文件现在只有 {0} 行，可能在这条回复之后改过。", [lines])}</p>}
              <FileView sessionId={sessionId} path={target.path} file={file} prose={MARKDOWN.test(target.path) && !target.line} focusLines={target.line && !beyond ? [target.line, target.endLine ?? target.line] : undefined} />
            </>}
      </div>
    </aside>
  );
}
