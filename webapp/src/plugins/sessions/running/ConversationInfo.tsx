/**
 * What came out of a conversation and what it went by: two short lists in the menu of the bar, where one also sees what
 * is running. They take no column of the page.
 */
import React from 'react';
import { ChevronRight, FileText, FolderOpen, Globe } from 'lucide-react';
import { t as tr, tf } from '../../../i18n';
import type { TimelineRow, WorkbenchSession } from '../../../xuenessWorkbench';
import { chooseFromMenu } from '../SplitMenu';
import { toolPathDisplay } from '../toolPathDisplay';

export type ContextSource = { kind: 'url' | 'file'; value: string; label: string };

/** Only successful tool records supply sources. Assistant prose is not evidence.
 * Traversal is bounded because arbitrary tool outputs can be large or cyclic. */
export function sessionContextSources(rows: TimelineRow[], filesEnabled = true): ContextSource[] {
  const found = new Map<string, ContextSource>();
  const add = (kind: ContextSource['kind'], value: unknown, title?: unknown) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || found.size >= 200) return;
    if (kind === 'file' && !filesEnabled) return;
    if (kind === 'url') {
      try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return; }
      catch { return; }
    }
    const key = `${kind}:${value}`;
    if (!found.has(key)) found.set(key, { kind, value, label: typeof title === 'string' && title.trim() ? title : kind === 'file' ? value.split(/[/\\]/u).pop() || value : value });
  };
  let visited = 0;
  const seen = new Set<object>();
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || visited++ > 2000 || !value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { value.slice(0, 200).forEach(item => walk(item, depth + 1)); return; }
    const record = value as Record<string, unknown>;
    add('url', record.url, record.title);
    Object.values(record).slice(0, 100).forEach(item => walk(item, depth + 1));
  };
  for (const row of rows) {
    if (row.kind !== 'tool' || row.status !== 'ok') continue;
    // Paths are accepted from successful read/preview tools, never from a claim
    // in free text or a failed request. Opening still uses the workspace API.
    if (/^(read|read_file|file_read|preview_file|office_preview)$/u.test(row.name)) add('file', row.input?.path);
    if (/^(web_fetch|browser_\w+)$/u.test(row.name)) add('url', row.input?.url);
    walk(row.output, 0);
  }
  return [...found.values()];
}

const FEW = 5;
/** A list that shows its first few and the rest on request. */
function Part({ title, icon, count, children }: { title: string; icon?: React.ReactNode; count: number; children: React.ReactNode[] }) {
  const [all, setAll] = React.useState(false);
  return <section aria-label={title}><h3>{title}<b>{count}</b>{icon}</h3>
    <ul>{all ? children : children.slice(0, FEW)}</ul>
    {children.length > FEW && <button type="button" className="xn-run-menu__more" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? tr('收起') : tf('还有 {0} 个', [children.length - FEW])}</button>}
  </section>;
}

export type ConversationInfoProps = { session: WorkbenchSession; rows: TimelineRow[]; filesEnabled: boolean; onOpenFile(path: string): void; onBrowseFiles?(): void };

/** `children`: what is said while there is nothing to list. */
export function ConversationInfo({ session, rows, filesEnabled, onOpenFile, onBrowseFiles, children }: ConversationInfoProps & { children?: React.ReactNode }) {
  const outputs = filesEnabled ? [...new Set(session.changed_files ?? [])] : [], made = new Set(outputs.map(path => toolPathDisplay(path, session.root).full));
  // A file that was read and then changed is told once, as what came out.
  const sources = React.useMemo(() => sessionContextSources(rows, filesEnabled), [rows, filesEnabled]).filter(item => item.kind === 'url' || !made.has(toolPathDisplay(item.value, session.root).full));
  const file = (path: string) => { const at = toolPathDisplay(path, session.root); return <li key={`file:${path}`}><button type="button" title={at.full} data-menu="file" data-menu-value={at.full} onClick={event => chooseFromMenu(event, () => onOpenFile(path))}><FileText size={15} aria-hidden="true" /><strong>{at.name}</strong>{at.dir && <span>{at.dir}</span>}<ChevronRight size={14} aria-hidden="true" /></button></li>; };
  if (!outputs.length && !sources.length) return <>{children}</>;
  return <div className="xn-run-info" data-testid="conversation-info">
    {outputs.length > 0 && <Part title={tr('输出内容')} count={outputs.length} icon={onBrowseFiles && <button type="button" aria-label={tr('打开工作区文件')} title={tr('打开工作区文件')} onClick={event => chooseFromMenu(event, onBrowseFiles)}><FolderOpen size={14} aria-hidden="true" /></button>}>{outputs.map(file)}</Part>}
    {sources.length > 0 && <Part title={tr('来源')} count={sources.length}>{sources.map(item => item.kind === 'file' ? file(item.value)
      : <li key={`url:${item.value}`}><a href={item.value} target="_blank" rel="noreferrer" title={item.value}><Globe size={15} aria-hidden="true" /><strong>{item.label === item.value ? new URL(item.value).hostname : item.label}</strong><span>{item.label === item.value ? new URL(item.value).pathname : new URL(item.value).hostname}</span></a></li>)}</Part>}
  </div>;
}
