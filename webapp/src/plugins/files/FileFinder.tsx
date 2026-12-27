import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronRight, ChevronsDownUp, RefreshCw, Search, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { FileChip } from "../../ui/FileChip";
import { isImeComposingEvent } from "../../xuenessShortcutDisplay";
import type { ChangeMark } from "../git/gitMessages";
import { fileName, folderOf, isEntry, rankFiles, treeRows, type TreeEntry, type TreeNote } from "./fileTree";
import type { FileTreeControl } from "./useFileTree";
import type { GitMarks } from "./useGitMarks";

const MAX_RESULTS = 80;
const TYPE_AHEAD_MS = 700;

export function Mark({ mark }: { mark: ChangeMark | undefined }): React.JSX.Element | null {
  return mark ? <span className="xn-files__mark" data-tone={mark.tone} title={tr(mark.name)}><span aria-hidden="true">{mark.letter}</span><span className="xn-files__hidden">{tr(mark.name)}</span></span> : null;
}

export function FileFinder({ tree, marks, files, truncated, selectedPath, spot, onSelect, onRefresh, onOpenGit }: {
  tree: FileTreeControl;
  marks: GitMarks;
  /** Every file that can be found by name. */
  files: readonly string[];
  truncated: boolean;
  selectedPath: string | null;
  /** An entry to bring into view; a new object asks again. */
  spot: { path: string } | null;
  onSelect: (path: string, view?: "changes") => void;
  onRefresh: () => void;
  onOpenGit?: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState(""), [changedOnly, setChangedOnly] = useState(false), [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null), id = useId();
  const onlyChanged = changedOnly && marks.files.length > 0, finding = query.trim() !== "" || onlyChanged;
  const found = useMemo(() => {
    const among = onlyChanged ? marks.files.map((file) => file.path) : files;
    return query.trim() ? rankFiles(query, among, MAX_RESULTS) : onlyChanged ? among : [];
  }, [query, files, onlyChanged, marks.files]);
  useEffect(() => setActive(0), [query, onlyChanged]);
  const current = Math.min(active, found.length - 1);
  useEffect(() => { list.current?.children[current]?.scrollIntoView({ block: "nearest" }); }, [current]);
  const choose = (path: string) => onSelect(path, onlyChanged ? "changes" : undefined);
  return (
    <div className="xn-files__side">
      <div className="xn-files__find">
        <label className="xn-files__search">
          <Search size={13} aria-hidden="true" />
          <input type="text" value={query} placeholder={tr("查找文件")} aria-label={tr("查找文件")} spellCheck={false} autoComplete="off"
            role="combobox" aria-expanded={finding} aria-controls={finding ? id : undefined} aria-activedescendant={finding && found.length ? `${id}-${current}` : undefined}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposingEvent(event)) return;
              if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
              else if (event.key === "Enter" && found[current]) { event.preventDefault(); choose(found[current]); }
              else if (event.key === "ArrowDown" && found.length) { event.preventDefault(); setActive((current + 1) % found.length); }
              else if (event.key === "ArrowUp" && found.length) { event.preventDefault(); setActive((current + found.length - 1) % found.length); }
            }} />
          {query && <button type="button" aria-label={tr("清除查找")} title={tr("清除查找")} onClick={() => setQuery("")}><X size={12} aria-hidden="true" /></button>}
        </label>
        <button type="button" className="xn-files__icon" aria-label={tr("全部收起")} title={tr("全部收起")} disabled={finding || !tree.open.size} onClick={tree.collapse}><ChevronsDownUp size={14} aria-hidden="true" /></button>
        <button type="button" className="xn-files__icon" aria-label={tr("刷新")} title={tr("刷新")} onClick={onRefresh}><RefreshCw size={13} aria-hidden="true" /></button>
      </div>
      {marks.files.length > 0 && <div className="xn-files__chips">
        <button type="button" aria-pressed={onlyChanged} data-testid="files-changed" onClick={() => setChangedOnly(!changedOnly)}>{tr("还没提交的改动")}<span>{marks.files.length}</span></button>
        {onlyChanged && onOpenGit && <button type="button" data-link="" onClick={onOpenGit}>{tr("去提交")}</button>}
      </div>}
      {finding ? <>
        <ul ref={list} id={id} role="listbox" aria-label={tr("找到的文件")} className="xn-files__found">
          {found.map((path, at) => (
            <li key={path} id={`${id}-${at}`} role="option" aria-selected={at === current} data-current={path === selectedPath || undefined} onMouseDown={(event) => event.preventDefault()} onClick={() => { setActive(at); choose(path); }}>
              <FileChip name={fileName(path)} dir={folderOf(path) || undefined} title={path} /><Mark mark={marks.of.get(path)} />
            </li>
          ))}
        </ul>
        {!found.length && <p className="xn-files__note" role="status">{tr("没有找到这个文件。")}</p>}
      </> : <Tree tree={tree} marks={marks} selectedPath={selectedPath} spot={spot} onSelect={onSelect} />}
      {query.trim() && truncated && <p className="xn-files__note">{tf("项目很大，只能按名字查找其中 {0} 个文件；其余的可以在文件夹里逐层打开。", [files.length])}</p>}
    </div>
  );
}

function Tree({ tree, marks, selectedPath, spot, onSelect }: { tree: FileTreeControl; marks: GitMarks; selectedPath: string | null; spot: { path: string } | null; onSelect: (path: string) => void }): React.JSX.Element {
  const rows = useMemo(() => treeRows(tree), [tree.folders, tree.open]), entries = useMemo(() => rows.filter(isEntry), [rows]);
  const [focused, setFocused] = useState<string | null>(null), box = useRef<HTMLDivElement>(null), typed = useRef({ text: "", at: 0 }), shown = useRef<unknown>(null);
  // One row takes part in the tab order: where the focus was, else the open file, else the first.
  const stop = [focused, selectedPath].find((path) => path !== null && entries.some((entry) => entry.path === path)) ?? entries[0]?.path;
  const row = (path: string) => box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`) ?? null;
  const focus = (path: string | undefined) => { if (path === undefined) return; setFocused(path); row(path)?.focus(); };
  // The entry asked for may lie in folders that are still being read; it comes into view once it is there.
  useEffect(() => {
    if (!spot || shown.current === spot) return;
    const target = row(spot.path);
    if (target) { shown.current = spot; target.scrollIntoView({ block: "nearest" }); setFocused(spot.path); }
  }, [spot, rows]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const at = entries.findIndex((entry) => entry.path === stop), entry = entries[at];
    if (!entry || isImeComposingEvent(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowDown") focus(entries[at + 1]?.path);
    else if (event.key === "ArrowUp") focus(entries[at - 1]?.path);
    else if (event.key === "Home") focus(entries[0]?.path);
    else if (event.key === "End") focus(entries.at(-1)?.path);
    else if (event.key === "ArrowRight") { if (entry.kind === "folder") { if (!entry.open) tree.toggle(entry.path); else if (entries[at + 1]?.depth === entry.depth + 1) focus(entries[at + 1]!.path); } }
    else if (event.key === "ArrowLeft") { if (entry.open) tree.toggle(entry.path); else focus(folderOf(entry.path) || undefined); }
    else if (event.key.length === 1 && event.key !== " ") {
      const now = Date.now(), text = (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : "") + event.key.toLowerCase();
      typed.current = { text, at: now };
      const from = text.length === 1 ? at + 1 : at;
      focus([...entries.slice(from), ...entries.slice(0, from)].find((item) => item.name.toLowerCase().startsWith(text))?.path);
    } else return;
    event.preventDefault();
  };
  return (
    <div ref={box} role="tree" aria-label={tr("工作区文件")} className="xn-files__tree" data-testid="file-tree" onKeyDown={onKeyDown}>
      {rows.map((item) => isEntry(item)
        ? <Entry key={item.path} entry={item} mark={marks.of.get(item.path)} changed={item.kind === "folder" && marks.folders.has(item.path)} selected={item.path === selectedPath} tabStop={item.path === stop}
          onOpen={() => { setFocused(item.path); if (item.kind === "folder") tree.toggle(item.path); else onSelect(item.path); }} />
        : <Note key={`${item.path}:${item.kind}`} note={item} onRetry={tree.refresh} />)}
    </div>
  );
}

function Entry({ entry, mark, changed, selected, tabStop, onOpen }: { entry: TreeEntry; mark: ChangeMark | undefined; changed: boolean; selected: boolean; tabStop: boolean; onOpen: () => void }): React.JSX.Element {
  const folder = entry.kind === "folder";
  return (
    <button type="button" role="treeitem" className="xn-files__row" data-menu={folder ? "folder" : "file"} data-menu-value={entry.path} data-menu-exact="" data-path={entry.path} data-kind={entry.kind} data-ignored={entry.ignored || undefined} data-testid={`file-item-${entry.path}`}
      aria-level={entry.depth} aria-expanded={folder ? entry.open : undefined} aria-selected={selected} tabIndex={tabStop ? 0 : -1} title={entry.ignored ? tf("{0}（查找时会略过）", [entry.name]) : entry.name}
      style={{ "--depth": entry.depth } as React.CSSProperties} onClick={onOpen}>
      {folder ? <><ChevronRight size={13} aria-hidden="true" className="xn-files__chevron" /><span className="xn-files__name">{entry.name}</span></> : <FileChip name={entry.name} />}
      {changed && <span className="xn-files__dot"><span className="xn-files__hidden">{tr("里面有改动")}</span></span>}
      <Mark mark={mark} />
    </button>
  );
}

function Note({ note, onRetry }: { note: TreeNote; onRetry: () => void }): React.JSX.Element {
  return (
    <div role="none" className="xn-files__note" data-kind={note.kind} style={{ "--depth": note.depth } as React.CSSProperties}>
      {note.kind === "loading" ? <span role="status">{tr("正在读取…")}</span> : note.kind === "empty" ? tr("空文件夹") : note.kind === "more" ? tr("这个文件夹里还有更多，没有全部显示。")
        : <><span role="alert">{tf("读不到这个文件夹：{0}", [note.error])}</span> <button type="button" onClick={onRetry}>{tr("重试")}</button></>}
    </div>
  );
}
