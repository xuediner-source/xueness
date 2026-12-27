import React from "react";
import { Archive, Ellipsis, ListOrdered, Pencil, Pin, PinOff, RefreshCw } from "lucide-react";
import { t as tr } from "../../i18n";
import type { WorkbenchSession } from "../../xuenessWorkbench";
import { BAR_MENU, chooseFromMenu, menuDismissal } from "./SplitMenu";
import { permissionChoices } from "./permissionChoices";
import "./session-header.css";

/** 时段问候（ZCode 式）：按本地时间分五档。 */
export function heroGreeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 9) return tr("早上好呀，新的一天开始啦");
  if (h >= 9 && h < 12) return tr("上午好呀，有什么想让我帮忙的吗");
  if (h >= 12 && h < 14) return tr("中午好呀，要不要先休息一下");
  if (h >= 14 && h < 18) return tr("下午好呀，接下来交给我吧");
  if (h >= 18 && h < 23) return tr("晚上好呀，今天辛苦啦");
  return tr("夜深啦，别忘了照顾好自己哦");
}

export type WorkbenchHeaderProps = {
  session?: WorkbenchSession | null;
  fallbackTitle?: string;
  /** Instead of the project and the title: who the conversation is with. */
  lead?: React.ReactNode;
  /** Beside the title: where this conversation came from (a sub-session's parent). */
  provenance?: React.ReactNode;
  /** The views of the conversation, at the right. */
  navigation?: React.ReactNode;
  /** Controls of the window itself (splitting, the info pane), after the views. */
  actions?: React.ReactNode;
  /** The composer already shows the permission mode; the header repeats it only where the composer cannot. */
  showPermissionMode?: boolean;
  menuItems?: React.ReactNode;
  pinned?: boolean;
  onTogglePin?: () => void;
  onRefresh?: () => void;
  onRename?: () => void;
  onDelete?: () => void;
};

/** One row of the title's menu. */
export function HeaderMenuItem({ icon, danger, children, onClick, ...button }: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "className" | "type"> & { icon: React.ReactNode; danger?: boolean; "data-testid"?: string }) {
  return <button {...button} type="button" className="xn-topbar__row" data-danger={danger || undefined} onClick={event => chooseFromMenu(event, () => onClick?.(event))}>{icon}<span>{children}</span></button>;
}

/**
 * The bar above a conversation, one line at every width: its name and what can be done
 * with it on the left, the ways of looking at it on the right. Without a session or a
 * title it renders nothing; the start page has its own.
 */
export function WorkbenchHeader({ session, fallbackTitle, lead, provenance, navigation, actions, showPermissionMode = false, menuItems, pinned = false, onTogglePin, onRefresh, onRename, onDelete }: WorkbenchHeaderProps) {
  if (!session && !fallbackTitle) return null;
  const title = session?.title || session?.task || fallbackTitle || tr("未命名任务");
  const project = session?.root?.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || undefined;
  const queued = session?.queued_messages?.length ?? 0, mode = showPermissionMode && session ? permissionChoices.find(choice => choice.value === (session.permission_mode ?? "build")) : undefined;
  return <header aria-label={title} className={lead ? "xn-topbar xn-topbar--bot" : "xn-topbar"}>
    <div className="xn-topbar__lead">
      {lead ?? <>{project && <span className="xn-topbar__project" title={session?.root}>{project}</span>}
      <h2 title={title}>{title}</h2></>}
      {(onRefresh || onTogglePin || onRename || onDelete || menuItems) && <details name={BAR_MENU} className="xn-topbar__menu" {...menuDismissal}>
        <summary aria-label={tr("更多操作")} data-tip={tr("更多操作")}><Ellipsis size={16} aria-hidden="true" /></summary>
        <div className="xn-topbar__popover">
          {onRename && <HeaderMenuItem icon={<Pencil size={15} aria-hidden="true" />} onClick={onRename}>{tr("重命名任务")}</HeaderMenuItem>}
          {onTogglePin && <HeaderMenuItem icon={pinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />} aria-pressed={pinned} data-testid="xn-conv-pin" onClick={onTogglePin}>{tr(pinned ? "取消置顶" : "置顶任务")}</HeaderMenuItem>}
          {menuItems}
          {onRefresh && <HeaderMenuItem icon={<RefreshCw size={15} aria-hidden="true" />} onClick={onRefresh}>{tr("刷新历史")}</HeaderMenuItem>}
          {onDelete && <HeaderMenuItem danger icon={<Archive size={15} aria-hidden="true" />} onClick={onDelete}>{tr("归档任务")}</HeaderMenuItem>}
        </div>
      </details>}
      {provenance}
      {mode && <span className="xn-topbar__fact" data-permission={mode.value}><mode.Icon size={14} />{tr(mode.label)}</span>}
      {/* An empty queue says nothing; the count appears once something waits. */}
      {queued > 0 && <span className="xn-topbar__fact" title={tr("待处理消息")}><ListOrdered size={14} aria-hidden="true" />{queued} {tr("队列")}</span>}
    </div>
    {navigation}
    {actions && <div className="xn-topbar__actions">{actions}</div>}
  </header>;
}
