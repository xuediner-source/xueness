/**
 * What can be done with a file of the workspace, for every place that names one: the menu of the right mouse button and the
 * buttons under a file that cannot be shown. The workbench says what its host can do; a host that cannot leaves it out.
 */
import { createContext, useContext, useEffect } from 'react';
import { AtSign, Copy, ExternalLink, FileSearch, FolderOpen, PanelRight } from 'lucide-react';
import { t as tr } from '../../i18n';
import { menuSource, type MenuItem } from '../../ui/contextMenu';
import { writeClipboard } from '../../ui/pictures';
import { referenceLabel, type FileReference } from './fileReference';

export type FileActions = {
  sessionId: string;
  root?: string;
  /** Every file that can be found by name. */
  files: readonly string[];
  /** The place in this workspace that a name means, or null. */
  resolve: (reference: FileReference) => FileReference | null;
  openPanel: (path: string) => void;
  /** Puts a reference into the message being written. */
  quote: (text: string) => void;
  /** The desktop only: in the file manager, and with the program made for it. */
  reveal?: (path: string) => Promise<void>;
  openWith?: (path: string) => Promise<void>;
};
export const FileActionsContext = createContext<FileActions | null>(null);

/** What a program is made for; anything else is only shown in its folder. The desktop decides again by the real file. */
const DOCUMENT = /\.(?:a?png|jpe?g|jfif|gif|webp|avif|bmp|ico|svg|tiff?|hei[cf]|psd|mp3|wav|og[gav]|opus|m4[av]|aac|flac|wma|mp4|webm|mov|mkv|avi|wmv|pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|txt|md|markdown|csv|tsv|log|json|ya?ml|toml|zip|7z|rar|tar|gz)$/iu;
export const opensElsewhere = (path: string): boolean => DOCUMENT.test(path);

/** The drawer beside a conversation, while there is one and it can be seen: in another view it would open behind that. */
let drawer: { open: (place: FileReference) => void; visible: () => boolean } | null = null;
export function filePeek(open: (place: FileReference) => void, visible: () => boolean): () => void { const own = { open, visible }; drawer = own; return () => { if (drawer === own) drawer = null; }; }

const full = (root: string, path: string): string => root.includes('\\') || /^[A-Za-z]:/u.test(root) ? `${root.replace(/[\\/]+$/u, '')}\\${path.replaceAll('/', '\\')}` : `${root.replace(/\/+$/u, '')}/${path}`;

export function fileItems(actions: FileActions, place: FileReference, { folder = false, inPanel = false } = {}): MenuItem[] {
  const { path } = place, peek = !folder && !inPanel && drawer?.visible() ? drawer.open : null;
  return [
    ...peek ? [{ label: tr('预览'), icon: <FileSearch size={14} />, run: () => peek(place) }] : [],
    ...!folder ? [{ label: tr(peek ? '在文件面板打开' : '打开'), icon: <PanelRight size={14} />, run: () => actions.openPanel(path) }] : [],
    ...!folder && actions.openWith && opensElsewhere(path) ? [{ label: tr('用默认程序打开'), icon: <ExternalLink size={14} />, run: () => actions.openWith!(path) }] : [],
    ...actions.reveal ? [{ label: tr('在文件夹中显示'), icon: <FolderOpen size={14} />, run: () => actions.reveal!(path) }] : [],
    { label: tr('引用到输入框'), icon: <AtSign size={14} />, run: () => actions.quote(`\`${referenceLabel(place)}\` `) },
    { label: tr('复制路径'), icon: <Copy size={14} />, run: () => writeClipboard(referenceLabel(place)) },
    ...actions.root ? [{ label: tr('复制完整路径'), run: () => writeClipboard(full(actions.root!, path)) }] : [],
  ];
}

/** Elements marked `data-menu="file"` (or `folder`) with the path as their value get these entries. */
export function useFileMenus(actions: FileActions | null): void {
  useEffect(() => menuSource('place', value => ({ title: value, items: [{ label: tr('复制完整路径'), icon: <Copy size={14} />, run: () => writeClipboard(value) }] })), []);
  useEffect(() => {
    if (!actions) return;
    const read = (value: string, element: HTMLElement): FileReference | null => {
      // A split may show a task of another workspace, where the same name is another file.
      const pane = element.closest<HTMLElement>('[data-pane-session-id]')?.dataset.paneSessionId, [line, endLine] = (element.dataset.menuLine ?? '').split('-').map(Number);
      const place = { path: value.replaceAll('\\', '/'), ...line ? { line, ...endLine ? { endLine } : {} } : {} };
      return pane && pane !== actions.sessionId ? null : element.dataset.menuExact === undefined ? actions.resolve(place) : place;
    };
    const offs = [menuSource('file', (value, element) => { const place = read(value, element); return place && { title: referenceLabel(place), items: fileItems(actions, place, { inPanel: !!element.closest('.xn-files') }) }; }),
      menuSource('folder', (value) => ({ title: value, items: fileItems(actions, { path: value }, { folder: true }) }))];
    return () => { for (const off of offs) off(); };
  }, [actions]);
}

/** A file that cannot be shown here is not the end: another program may, and its folder is one click away. */
export function FileElsewhere({ path, reason, role }: { path: string; reason: string; role?: 'alert' }) {
  const actions = useContext(FileActionsContext), items = actions ? fileItems(actions, { path }, { inPanel: true }).filter(item => [tr('用默认程序打开'), tr('在文件夹中显示'), tr('复制完整路径')].includes(item.label)) : [];
  return <div className="xn-file-elsewhere" data-testid="file-elsewhere"><p role={role}>{reason}</p>{items.length > 0 && <div>{items.map(item => <button key={item.label} type="button" onClick={() => void Promise.resolve(item.run()).catch(() => {})}>{item.icon as React.ReactNode}{item.label}</button>)}</div>}</div>;
}
