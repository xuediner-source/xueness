/**
 * The views of a conversation as a rail of icons at the right of the top bar.
 *
 * A view nobody is looking at is only its icon; the one being looked at settles into
 * a name. The person decides which icons stay on the rail (the pin in the menu); the
 * menu always lists all of them by name.
 */
import { useState } from 'react';
import {
  Activity, Aperture, Atom, Beer, Blocks, Bot, BrainCircuit, Bug, CalendarClock, ChartNoAxesColumn, ChartScatter, CloudCog, FileDiff, Files, FolderTree, GitBranch, Globe, LayoutGrid, MessageSquare,
  Orbit, Pin, Puzzle, Radar, ScanSearch, Server, Settings, Spline, SquareTerminal, Store, Waves, Waypoints, Workflow, type LucideIcon,
} from 'lucide-react';
import { getWorkbenchStorage } from '../desktop/desktopStorage';
import { t as tr, tf } from '../../i18n';
import { BAR_MENU, chooseFromMenu, menuDismissal } from './SplitMenu';
import './session-header.css';

const ICONS: Record<string, LucideIcon> = {
  chat: MessageSquare, files: Files, changes: FileDiff, git: GitBranch, directory: FolderTree, terminal: SquareTerminal, 'context-lens': ScanSearch, subagents: Bot, swarm: Orbit, memory: Waves,
  browser: Globe, usage: ChartNoAxesColumn, workflows: Workflow, automations: CalendarClock, providers: BrainCircuit, 'local-deploy': Atom, magpie: Waypoints, colab: CloudCog, comfyui: Aperture, geodesic: Spline, ensemble: ChartScatter, 'model-monitor': Radar,
  capabilities: Blocks, marketplace: Store, diagnostics: Activity, remote: Server, tavern: Beer, plugins: Puzzle, settings: Settings,
};
/** Views of this conversation first, then what belongs to the whole workbench. */
const ORDER = ['files', 'changes', 'git', 'directory', 'terminal', 'browser', 'context-lens', 'subagents', 'swarm', 'memory', 'workflows', 'usage', 'model-monitor'];
const SHARED_FROM = ORDER.indexOf('memory');
/** `comfyui`, `geodesic` and `ensemble` are there only once their plugins are installed and on; whoever added them finds them at once. */
const DEFAULT_PINS = ['files', 'git', 'terminal', 'context-lens', 'comfyui', 'geodesic', 'ensemble'];
export const PINNED_VIEWS_KEY = 'xueness.workbench.pinned-views.v1';
const MAX_PINS = 7;

export function readPinnedViews(raw: string | null | undefined): string[] {
  if (!raw) return [...DEFAULT_PINS];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && Object.hasOwn(ICONS, id) && id !== 'chat'))].slice(0, MAX_PINS) : [...DEFAULT_PINS];
  } catch { return [...DEFAULT_PINS]; }
}
const rank = (id: string): number => { const at = ORDER.indexOf(id); return at < 0 ? ORDER.length : at; };

export function WorkbenchViewSwitcher<T extends string>({ value, options, onChange, layout = 'rail' }: {
  value: T; options: readonly { id: T; label: string }[]; onChange(value: T): void;
  /** `list`: names only, for the desktop title bar's own menu. */
  layout?: 'rail' | 'list';
}) {
  const [pins, setPins] = useState<string[]>(() => { try { return readPinnedViews(getWorkbenchStorage()?.getItem(PINNED_VIEWS_KEY)); } catch { return [...DEFAULT_PINS]; } });
  const name = (option: { id: T; label: string }) => option.id === 'chat' ? tr('对话') : option.label;
  const chat = options.filter(option => option.id === 'chat'), views = options.filter(option => option.id !== 'chat' && option.id !== 'settings').sort((a, b) => rank(a.id) - rank(b.id));
  const togglePin = (id: T) => {
    const next = pins.includes(id) ? pins.filter(item => item !== id) : [...pins, id].slice(-MAX_PINS);
    setPins(next); try { getWorkbenchStorage()?.setItem(PINNED_VIEWS_KEY, JSON.stringify(next)); } catch { /* It holds for this window. */ }
  };
  const row = (option: { id: T; label: string }) => { const Icon = ICONS[option.id] ?? LayoutGrid; return <><Icon size={16} aria-hidden="true" /><span>{name(option)}</span></>; };
  if (layout === 'list') return <nav className="xn-view-rail__list" aria-label={tr('会话视图')}>{[...chat, ...views].map(option => <button type="button" key={option.id} aria-current={option.id === value ? 'page' : undefined} onClick={() => onChange(option.id)}>{row(option)}</button>)}</nav>;
  const shown = [...chat, ...views.filter(option => pins.includes(option.id) || option.id === value)];
  return <nav className="xn-view-rail" aria-label={tr('会话视图')}>
    {shown.map(option => <button type="button" key={option.id} className="xn-view-rail__item" data-view={option.id} aria-label={name(option)} data-tip={name(option)} aria-current={option.id === value ? 'page' : undefined}
      onClick={() => onChange(option.id)}>{row(option)}</button>)}
    {views.length > 0 && <details name={BAR_MENU} className="xn-view-rail__more" {...menuDismissal}>
      <summary aria-label={tr('全部视图')} data-tip={tr('全部视图')}><LayoutGrid size={16} aria-hidden="true" /></summary>
      <div className="xn-view-rail__popover"><ul>{views.map((option, index) => { const pinned = pins.includes(option.id); return <li key={option.id} data-group={index > 0 && rank(option.id) >= SHARED_FROM && rank(views[index - 1]!.id) < SHARED_FROM || undefined}>
        <button type="button" className="xn-view-rail__open" aria-current={option.id === value ? 'page' : undefined} onClick={event => chooseFromMenu(event, () => onChange(option.id))}>{row(option)}</button>
        <button type="button" className="xn-view-rail__pin" aria-pressed={pinned} aria-label={tf(pinned ? '从顶栏取下：{0}' : '钉在顶栏：{0}', [name(option)])} title={tr(pinned ? '从顶栏取下' : '钉在顶栏')} onClick={() => togglePin(option.id)}><Pin size={14} aria-hidden="true" /></button>
      </li>; })}</ul></div>
    </details>}
  </nav>;
}
