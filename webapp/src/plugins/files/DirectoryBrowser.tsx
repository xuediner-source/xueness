import React, { useContext, useState } from "react";
import { ChevronRight, File, Folder } from "lucide-react";
import { t as tr } from "../../i18n";
import { Button, EmptyState, Panel, Spinner } from "../../ui/primitives";
import { FileActionsContext } from "./fileActions";
import { pathInWorkspace } from "./fileReference";
import "./directory-browser.css";

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type DirectoryBrowserProps = {
  /** 当前目录绝对路径，未选为 null */
  currentPath: string | null;
  /** From the allowed root down to the current folder; the way back up. */
  crumbs?: { name: string; path: string }[];
  /** `size` is absent when the host did not report one. */
  entries: { name: string; path: string; isDir: boolean; size?: number }[];
  error?: string;
  truncated?: boolean;
  loading?: boolean;
  onNavigate?: (path: string) => void;     // 进入子目录 / 上级
  onCreateDir?: (name: string) => void;    // 新建文件夹
};

export function DirectoryBrowser({
  currentPath,
  crumbs = [],
  entries,
  error,
  truncated = false,
  loading = false,
  onNavigate,
  onCreateDir,
}: DirectoryBrowserProps): React.ReactElement {
  const [newDirName, setNewDirName] = useState(""), [elsewhere, setElsewhere] = useState("");
  const actions = useContext(FileActionsContext), inside = (path: string): string | null => pathInWorkspace(actions?.root, path);
  /** Only files of the open task can be shown; for the others there is a word instead of nothing. */
  const openFile = (path: string) => { const place = inside(path); if (actions && place) actions.openPanel(place); else setElsewhere(path); };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newDirName.trim();
    if (trimmed && onCreateDir) {
      onCreateDir(trimmed);
      setNewDirName("");
    }
  };

  // 目录列在前面，然后按文件名排序
  const sortedEntries = [...entries].sort((a, b) => a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1);

  return (
    <Panel
      title={tr("目录浏览")}
      subtitle={currentPath ? currentPath : tr("未选择目录")}
      padding="flush"
      actions={onCreateDir ? (
        <form onSubmit={handleCreateSubmit} data-testid="create-dir-form" className="xn-directory__create">
          <input type="text" aria-label={tr("新建文件夹名称")} placeholder={tr("新文件夹名称...")} value={newDirName} onChange={(e) => setNewDirName(e.target.value)} />
          <Button type="submit" size="sm" variant="primary" disabled={!newDirName.trim()}>{tr("新建文件夹")}</Button>
        </form>
      ) : undefined}
    >
      <div data-testid="directory-browser" className="xn-directory" aria-busy={loading || undefined}>
        {onNavigate && crumbs.length > 1 && <nav className="xn-directory__crumbs" aria-label={tr("所在位置")}>
          {crumbs.map((crumb, index) => <React.Fragment key={crumb.path}>
            {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
            {index === crumbs.length - 1 ? <span aria-current="location">{crumb.name}</span>
              : <button type="button" title={crumb.path} onClick={() => onNavigate(crumb.path)}>{crumb.name}</button>}
          </React.Fragment>)}
        </nav>}

        {loading && <div data-testid="directory-loading" className="xn-directory__loading"><Spinner label={tr("加载目录中...")} /></div>}

        {error && <div role="alert" data-testid="directory-error" className="xn-directory__error">{tr("目录读取失败：")}{error}</div>}

        {!loading && !error && sortedEntries.length === 0 && (
          <EmptyState title={tr("目录为空")} hint={tr("当前目录下没有文件或子目录")} />
        )}

        {sortedEntries.length > 0 && <ul aria-label={tr("目录内容")} data-testid="directory-list">
          {sortedEntries.map((item) => {
            const open = item.isDir ? onNavigate : openFile, place = inside(item.path), size = item.isDir ? "" : formatSize(item.size);
            const body = <>
              {item.isDir ? <Folder size={15} aria-label={tr("目录")} /> : <File size={15} aria-label={tr("文件")} />}
              <span>{item.name}</span>
              {size && <small>{size}</small>}
            </>;
            return <li key={item.path} data-testid={`${item.isDir ? "dir" : "file"}-entry-${item.name}`} data-directory={item.isDir || undefined}
              data-menu={place ? item.isDir ? "folder" : "file" : "place"} data-menu-value={place ?? item.path} data-menu-exact="">
              {open ? <button type="button" data-testid={`${item.isDir ? "dir-navigate" : "file-open"}-${item.name}`} onClick={() => open(item.path)}>{body}</button> : <div>{body}</div>}
              {elsewhere === item.path && <p role="status">{tr("这个文件不在当前任务的文件夹里。打开它所在的项目后可以预览。")}</p>}
            </li>;
          })}
        </ul>}

        {truncated && <div data-testid="directory-truncated" className="xn-directory__truncated">{tr("内容过多，仅显示部分结果")}</div>}
      </div>
    </Panel>
  );
}
