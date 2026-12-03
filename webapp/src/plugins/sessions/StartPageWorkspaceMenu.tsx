/**
 * Empty-state workspace picker. Loaded on demand so the start-page shell
 * does not carry the remote/local catalog menu in the startup graph.
 */
import React from "react";
import { t as tr } from "../../i18n";
import { Cloud, Folder, FolderOpen, House, Search, X } from "lucide-react";
import { abbreviatedWorkspacePath, startPageProjectName } from "./XuenessStartPage";

export type StartPageWorkspace = {
  path: string;
  label: string;
  kind?: "local" | "remote";
  remoteId?: string;
  connected?: boolean;
  connectionState?: string;
};

/** Keep the empty-state picker searchable while bounding the rendered catalog. */
export function filterStartPageWorkspaces(
  workspaces: readonly StartPageWorkspace[] | null | undefined,
  query = "",
  limit = 5,
): StartPageWorkspace[] {
  const needle = query.trim().toLocaleLowerCase();
  const seen = new Set<string>();
  return (workspaces ?? []).filter((item) => {
    const path = typeof item?.path === "string" ? item.path.trim() : "";
    const label = typeof item?.label === "string" ? item.label.trim() : "";
    if (!path || !label) return false;
    if (item.kind === "remote" && item.connected === false) return false;
    const key = `${item.kind ?? "local"}:${item.remoteId ?? ""}:${path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return !needle || `${label} ${path} ${item.remoteId ?? ""}`.toLocaleLowerCase().includes(needle);
  }).slice(0, Math.max(0, limit));
}

export type StartPageWorkspaceMenuProps = {
  workspaces: readonly StartPageWorkspace[];
  currentPath?: string | null;
  pickerOpen: boolean;
  onSelectWorkspace(path: string, remoteId?: string): void;
  onOpenFolder?(opener: HTMLElement): void;
  onConnectRemote?(): void;
  onDetachProject?(): void;
  allowOpenFolder?: boolean;
  allowRemote?: boolean;
};

/** ChatEmptyState-like workspace picker, owned by the sessions plugin. */
export function StartPageWorkspaceMenu({
  workspaces,
  currentPath,
  pickerOpen,
  onSelectWorkspace,
  onOpenFolder,
  onConnectRemote,
  onDetachProject,
  allowOpenFolder = true,
  allowRemote = false,
}: StartPageWorkspaceMenuProps): React.JSX.Element {
  const [query, setQuery] = React.useState("");
  const menu = React.useRef<HTMLDetailsElement>(null);
  const trigger = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    if (pickerOpen && menu.current) menu.current.open = false;
  }, [pickerOpen]);
  const visible = filterStartPageWorkspaces(workspaces, query);
  const current = workspaces.find(item => item.path === currentPath);
  const CurrentIcon = current?.kind === "remote" ? Cloud : House;
  // A recent folder's label is often its full path; the chip names the project and keeps the path for hover.
  const shownLabel = (item: StartPageWorkspace) => item.label && item.label !== item.path ? item.label : startPageProjectName({ path: item.path });
  const currentLabel = current ? shownLabel(current) : currentPath ? startPageProjectName({ path: currentPath }) : tr("选择工作区");
  return (
    <details ref={menu} className="xn-start-page__workspace" data-testid="xn-start-page-workspace-menu">
      <summary ref={trigger} data-shortcut-action="open-workspace" aria-label={tr("选择工作区")} title={currentPath || undefined}>
        <CurrentIcon size={15} aria-hidden="true" />
        <span>{currentLabel}</span>
      </summary>
      <div className="xn-start-page__workspace-popover">
        <label className="xn-start-page__workspace-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={query} placeholder={tr("搜索工作区")} aria-label={tr("搜索工作区")}
            onChange={event => setQuery(event.currentTarget.value)} data-testid="xn-start-page-workspace-search" />
        </label>
        <div className="xn-start-page__workspace-list" role="listbox" aria-label={tr("工作区列表")}>
          {visible.map(item => {
            const Icon = item.kind === "remote" ? Cloud : Folder;
            return <button type="button" role="option" aria-selected={item.path === currentPath}
              key={`${item.kind ?? "local"}:${item.remoteId ?? ""}:${item.path}`}
              data-testid={`start-workspace-${item.remoteId ?? item.path}`}
              onClick={() => onSelectWorkspace(item.path, item.remoteId)}>
              <Icon size={14} aria-hidden="true" /><span>{shownLabel(item)}</span><small>{abbreviatedWorkspacePath(item.path)}</small>
            </button>;
          })}
          {visible.length === 0 && <p className="xn-start-page__workspace-empty">{tr("没有匹配的工作区")}</p>}
        </div>
        <div className="xn-start-page__workspace-actions">
          {allowOpenFolder && onOpenFolder && <button type="button" onClick={() => { if (trigger.current) onOpenFolder(trigger.current); }}><FolderOpen size={14} aria-hidden="true" />{tr("打开文件夹")}</button>}
          {allowRemote && onConnectRemote && <button type="button" onClick={onConnectRemote}><Cloud size={14} aria-hidden="true" />{tr("连接或重连 SSH")}</button>}
          {onDetachProject && current && current.kind !== "remote" && <button type="button" onClick={onDetachProject}><X size={14} aria-hidden="true" />{tr("脱离项目")}</button>}
        </div>
      </div>
    </details>
  );
}

export default StartPageWorkspaceMenu;
