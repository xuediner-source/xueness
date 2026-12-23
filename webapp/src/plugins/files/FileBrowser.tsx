import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Copy, FileSearch, FolderOpen, FolderTree, Quote } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { CodeContent } from "../../ui/CodeContent";
import { EmptyState } from "../../ui/primitives";
import type { FilePreview } from "../../xuenessWorkbench";
import { copyTextToClipboard, SimpleMarkdown } from "../../XuenessShell";
import { gitRequests, isStaged, isUnstaged } from "../git/gitWorkbenchApi";
import { PatchView } from "../git/PatchView";
import { OfficeDocumentRenderer } from "../office/OfficeDocumentRenderer";
import { FileFinder, Mark } from "./FileFinder";
import { fileName } from "./fileTree";
import { referenceLabel, type FileReference } from "./fileReference";
import { useFileTree } from "./useFileTree";
import { useGitMarks, type GitMarks } from "./useGitMarks";
import { useSelectedLines } from "./useSelectedLines";
import { useWorkspaceRefresh } from "./useWorkspaceRefresh";
import "../../styles/office.css";
import "./files.css";

const MARKDOWN = /\.(?:md|markdown|mdx)$/iu;

export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type View = "read" | "source" | "changes";
export type FileBrowserProps = {
  /** Without a session there is no workspace to show. */
  sessionId?: string | null;
  /** The session's files live on another computer. */
  remote?: boolean;
  /** The assistant is working, so files may be changing. */
  running?: boolean;
  /** Every file that can be found by name. */
  files: readonly { path: string }[];
  truncated?: boolean;
  selectedPath?: string | null;
  /** `image`/`embed` are data URLs served by the backend for whitelisted binary types. */
  preview?: Omit<FilePreview, "size"> & { size?: number } | null;
  previewError?: string;
  officePreviewEnabled?: boolean;
  gitEnabled?: boolean;
  /** Null goes back to no file. */
  onSelect?: (path: string | null) => void;
  /** Reads the index and the open file again. */
  onRefresh?: () => void;
  /** Puts a reference to a place in a file into the message being written. */
  onQuote?: (text: string) => void;
  /** Shows the file in the system file manager, where the host can do that. */
  onReveal?: (path: string) => Promise<void>;
  onOpenGit?: () => void;
};

/** The workspace of a session: a tree to look around in, a search by name, and the chosen file. */
export function FileBrowser({ sessionId = null, remote = false, running = false, files, truncated = false, selectedPath = null, preview = null, previewError = "", officePreviewEnabled = true, gitEnabled = false, onSelect, onRefresh, onQuote, onReveal, onOpenGit }: FileBrowserProps): React.JSX.Element {
  const local = remote ? null : sessionId, tree = useFileTree(local), marks = useGitMarks(local, gitEnabled);
  const [spot, setSpot] = useState<{ path: string } | null>(null), [view, setView] = useState<{ path: string; view: View } | null>(null);
  const paths = useMemo(() => files.map((file) => file.path), [files]);
  const refresh = useCallback(() => { if (local) { tree.refresh(); marks.refresh(); onRefresh?.(); } }, [local, tree.refresh, marks.refresh, onRefresh]);
  useWorkspaceRefresh(running, refresh);
  // A file opened from a reply or the command palette shows where it lives, too.
  useEffect(() => { if (selectedPath) { tree.reveal(selectedPath); setSpot({ path: selectedPath }); } }, [selectedPath, tree.reveal]);
  const select = (path: string, wanted?: "changes") => { setView(wanted ? { path, view: wanted } : null); onSelect?.(path); };
  return (
    <div data-testid="file-browser" className="xn-files" data-file={selectedPath || preview ? "" : undefined}>
      {local ? <FileFinder tree={tree} marks={marks} files={paths} truncated={truncated} selectedPath={selectedPath} spot={spot} onSelect={select} onRefresh={refresh} onOpenGit={onOpenGit} />
        : <div className="xn-files__side" data-testid="file-browser-empty"><EmptyState compact icon={<FolderTree size={18} />} title={remote ? tr("文件在另一台电脑上") : tr("先打开一个任务")}
          hint={remote ? tr("这个任务在远程运行。可以在对话里让助手读取文件，或用终端查看。") : tr("这里显示当前任务所在文件夹的文件。")} /></div>}
      <div className="xn-files__main">
        {previewError && !(selectedPath && view?.path === selectedPath && view.view === "changes")
          ? <div className="xn-files__failed"><button type="button" className="xn-files__back" onClick={() => onSelect?.(null)}><ArrowLeft size={14} aria-hidden="true" />{tr("返回文件列表")}</button>
            <p role="alert" data-testid="file-preview-error">{tr("预览失败：")}{previewError}</p></div>
          : preview || selectedPath && marks.of.has(selectedPath) ? <Preview key={preview?.path ?? selectedPath} sessionId={local} path={preview?.path ?? selectedPath!} file={preview} marks={marks} officePreviewEnabled={officePreviewEnabled}
            view={view && view.path === (preview?.path ?? selectedPath) ? view.view : null} onView={(next) => setView({ path: preview?.path ?? selectedPath!, view: next })}
            onBack={() => onSelect?.(null)} onFolder={(path) => { tree.reveal(path, true); setSpot({ path }); }} onQuote={onQuote} onReveal={onReveal} />
            : selectedPath ? <p className="xn-files__reading" role="status">{tr("正在读取…")}</p>
              : <div data-testid="file-preview-empty" className="xn-files__nothing"><EmptyState icon={<FileSearch size={20} />} title={tr("选择一个文件查看内容")} hint={tr("从左边打开，或按名字查找。选中几行后可以引用到对话里。")} /></div>}
      </div>
    </div>
  );
}

function Preview({ sessionId, path, file, marks, officePreviewEnabled, view, onView, onBack, onFolder, onQuote, onReveal }: {
  sessionId: string | null; path: string; file: FileBrowserProps["preview"]; marks: GitMarks; officePreviewEnabled: boolean;
  view: View | null; onView: (view: View) => void; onBack: () => void; onFolder: (path: string) => void; onQuote?: (text: string) => void; onReveal?: (path: string) => Promise<void>;
}): React.JSX.Element {
  const body = useRef<HTMLDivElement>(null), lines = useSelectedLines(body), [copied, setCopied] = useState(false), [pixels, setPixels] = useState(""), [broken, setBroken] = useState<string | null>(null), [refusal, setRefusal] = useState("");
  const change = sessionId ? marks.files.find((item) => item.path === path) : undefined;
  const text = !!file && !file.image && !file.embed && !file.office, prose = text && MARKDOWN.test(path);
  const views: [View, string][] = [...prose ? [["read", tr("阅读")], ["source", tr("源码")]] as [View, string][] : text ? [["source", tr("内容")]] as [View, string][] : file ? [["read", tr("预览")]] as [View, string][] : [], ...change ? [["changes", tr("改动")]] as [View, string][] : []];
  const now = views.some(([id]) => id === view) ? view! : views[0]?.[0] ?? "read";
  const folders = path.split("/").slice(0, -1), place: FileReference = lines && now === "source" ? { path, line: lines[0], ...lines[1] > lines[0] ? { endLine: lines[1] } : {} } : { path };
  const quote = place.line ? place.endLine ? tf("引用第 {0}–{1} 行", [place.line, place.endLine]) : tf("引用第 {0} 行", [place.line]) : tr("引用到输入框");
  return (
    <div data-testid="file-preview" className="xn-files__preview">
      <header>
        <button type="button" className="xn-files__back" aria-label={tr("返回文件列表")} title={tr("返回文件列表")} onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /></button>
        <h2 title={path}>
          {folders.map((name, at) => <React.Fragment key={at}><button type="button" title={tf("在文件列表里打开 {0}", [folders.slice(0, at + 1).join("/")])} onClick={() => onFolder(folders.slice(0, at + 1).join("/"))}>{name}</button><span aria-hidden="true">/</span></React.Fragment>)}
          <strong>{fileName(path)}</strong><Mark mark={marks.of.get(path)} />
        </h2>
        <span className="xn-files__facts">{[formatFileSize(file?.size), pixels, text && !file.truncated ? tf("{0} 行", [file.text.replace(/\n$/u, "").split("\n").length]) : ""].filter(Boolean).join(" · ")}</span>
        {views.length > 1 && <div className="xn-files__views" role="group" aria-label={tr("怎样显示")}>{views.map(([id, label]) => <button key={id} type="button" aria-pressed={now === id} onClick={() => onView(id)}>{label}</button>)}</div>}
        {onQuote && <button type="button" className="xn-files__quote" data-lines={place.line ? "" : undefined} aria-label={quote} title={quote} onMouseDown={(event) => event.preventDefault()} onClick={() => onQuote(`\`${referenceLabel(place)}\` `)}><Quote size={13} aria-hidden="true" />{place.line ? <span>{quote}</span> : null}</button>}
        <button type="button" className="xn-files__icon" aria-label={copied ? tr("已复制") : tr("复制路径")} title={copied ? tr("已复制") : tr("复制路径")} onMouseDown={(event) => event.preventDefault()} onClick={() => void copyTextToClipboard(referenceLabel(place)).then(setCopied)} onBlur={() => setCopied(false)}><Copy size={13} aria-hidden="true" /></button>
        {onReveal && <button type="button" className="xn-files__icon" aria-label={tr("在文件夹中显示")} title={tr("在文件夹中显示")} onClick={() => { setRefusal(""); onReveal(path).catch((error: Error) => setRefusal(error.message)); }}><FolderOpen size={14} aria-hidden="true" /></button>}
      </header>
      {refusal && <p className="xn-files__reading" role="alert">{refusal}</p>}
      <div ref={body} className="xn-files__body" data-view={now} tabIndex={0} role="region" aria-label={path}>
        {now === "changes" && change && sessionId ? <>
          {([["staged", isStaged(change), tr("已暂存")], ["unstaged", isUnstaged(change), tr("未暂存")]] as const).filter(([, there]) => there).map(([side, , title], _, all) => <section key={side} className="xn-files__patch">
            {all.length > 1 && <h3>{title}</h3>}
            <PatchView path={path} version={`${marks.version}:${side}`} load={(signal) => gitRequests.fileDiff(sessionId, path, side === "staged", signal)} />
          </section>)}
        </> : !file ? <p className="xn-files__reading" role="status">{tr("正在读取…")}</p>
          : file.image && broken === file.image ? <p className="xn-files__reading">{tr("这张图片打不开，可能已经损坏。")}</p>
          : file.image ? <img src={file.image} onError={() => setBroken(file.image!)} alt={tf("预览 {0}", [path])} data-testid="file-preview-image" onLoad={(event) => setPixels(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />
            : file.embed ? file.embed.mime === "application/pdf" ? <embed src={file.embed.dataUrl} type="application/pdf" data-testid="file-preview-embed" />
              : file.embed.mime.startsWith("audio/") ? <audio controls src={file.embed.dataUrl} data-testid="file-preview-audio" />
                : <video controls src={file.embed.dataUrl} data-testid="file-preview-video" />
              : file.office ? officePreviewEnabled ? <div className="xn-files__prose"><OfficeDocumentRenderer office={file.office} /></div> : <p className="xn-file-preview-disabled">{tr("Office 预览插件已停用。")}</p>
                : <>
                  {now === "read" ? <div data-testid="file-preview-markdown" className="xn-files__prose"><SimpleMarkdown text={file.text} /></div>
                    : file.text ? <CodeContent text={file.text} path={path} /> : <p className="xn-files__reading">{tr("这个文件是空的。")}</p>}
                  {file.truncated && <p className="xn-files__reading">{tr("文件太长，只显示前面一部分。")}</p>}
                </>}
      </div>
    </div>
  );
}
