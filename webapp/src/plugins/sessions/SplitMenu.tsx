import React from 'react';
import { Columns2, X } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import type { PaneSide } from './paneTree';
import './session-header.css';

type Leaf = { paneId: string; title: string; x: number; y: number; width: number; height: number };
export interface SplitLayout { id: string; leaves: readonly Leaf[] }
const SIDES: readonly PaneSide[] = ['left', 'right', 'up', 'down'];
const LABELS: Record<PaneSide, string> = { left: '向左分屏', right: '向右分屏', up: '向上分屏', down: '向下分屏' };
/** Where the new pane appears, drawn instead of written. */
const NEW_PANE: Record<PaneSide, { x: number; y: number; width: number; height: number }> = {
  left: { x: 0, y: 0, width: .5, height: 1 }, right: { x: .5, y: 0, width: .5, height: 1 }, up: { x: 0, y: 0, width: 1, height: .5 }, down: { x: 0, y: .5, width: 1, height: .5 },
};
function Sketch({ leaves, filled }: { leaves: readonly Omit<Leaf, 'title' | 'paneId'>[]; filled?: number }) {
  return <svg className="xn-split-menu__sketch" viewBox="0 0 28 20" width="28" height="20" aria-hidden="true">
    <rect x=".75" y=".75" width="26.5" height="18.5" rx="3.5" />
    {leaves.map((leaf, index) => <rect key={index} data-filled={index === filled || undefined} x={2 + leaf.x * 24 + .5} y={2 + leaf.y * 16 + .5} width={Math.max(1, leaf.width * 24 - 1)} height={Math.max(1, leaf.height * 16 - 1)} rx="1.5" />)}
  </svg>;
}

/** Menus of the bar share a name, so that opening one closes the others. */
export const BAR_MENU = 'xn-topbar';
/** Runs a menu choice and hands the focus back to the button that opened the menu. */
export const chooseFromMenu = (event: React.MouseEvent<HTMLElement>, run: () => void) => {
  const details = event.currentTarget.closest('details');
  if (details) { details.open = false; details.querySelector('summary')?.focus(); }
  run();
};
export const menuDismissal: Pick<React.DetailsHTMLAttributes<HTMLDetailsElement>, 'onBlur' | 'onKeyDown'> = {
  onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false; },
  onKeyDown: event => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus();
  },
};

/** Everything about splitting in one place: make one, go back to one, end one, end them all. */
export function SplitMenu({ wide, full, activeId, splits, onSplit, onSelect, onClose, onCloseAll }: {
  /** The window has room for panes side by side. */
  wide: boolean; /** The layout on screen has as many panes as fit. */ full: boolean;
  activeId: string | null; splits: readonly SplitLayout[];
  onSplit(side: PaneSide): void; onSelect(id: string): void; onClose(id: string): void; onCloseAll(): void;
}) {
  if (!wide && !splits.length) return null;
  const elsewhere = splits.filter(split => split.id !== activeId).length, here = splits.some(split => split.id === activeId);
  return <details name={BAR_MENU} className="xn-split-menu" data-testid="split-menu" {...menuDismissal}>
    <summary aria-label={elsewhere ? tf('分屏，另有 {0} 个', [elsewhere]) : tr('分屏')} data-tip={tr('分屏')} data-active={here || undefined}><Columns2 size={16} aria-hidden="true" />{elsewhere > 0 && <b aria-hidden="true">{elsewhere}</b>}</summary>
    <div className="xn-split-menu__popover">
      {wide && <div className="xn-split-menu__sides" role="group" aria-label={tr('新分屏放在哪边')}>{SIDES.map(side => <button type="button" key={side} aria-label={tr(LABELS[side])} title={tr(LABELS[side])} disabled={full}
        onClick={event => chooseFromMenu(event, () => onSplit(side))}><Sketch leaves={[NEW_PANE[side]]} filled={0} /></button>)}</div>}
      {full && wide && <p>{tr('最多同时放 4 个。')}</p>}
      {splits.length > 0 && <ul>{splits.map(split => { const names = split.leaves.map(leaf => leaf.title).join(' · '); return <li key={split.id} data-active={split.id === activeId || undefined}>
        <button type="button" className="xn-split-menu__open" aria-current={split.id === activeId ? 'true' : undefined} title={names} onClick={event => chooseFromMenu(event, () => { if (split.id !== activeId) onSelect(split.id); })}><Sketch leaves={split.leaves} /><span>{names}</span></button>
        <button type="button" className="xn-split-menu__close" aria-label={tf('关闭分屏：{0}', [names])} title={tr('关闭分屏')} onClick={event => chooseFromMenu(event, () => onClose(split.id))}><X size={14} aria-hidden="true" /></button>
      </li>; })}</ul>}
      {splits.length > 1 && <button type="button" className="xn-split-menu__all" onClick={event => chooseFromMenu(event, onCloseAll)}>{tr('全部关闭，对话不受影响')}</button>}
    </div>
  </details>;
}
