/**
 * Sub-sessions in the sidebar (`sessions.sub_sessions`): each child row sits
 * indented under its parent with a hairline orbit connector, and the parent
 * shows how many it has. More than three children start folded; the count
 * toggles them. A child whose parent is not in the same list stays a plain row.
 */
import React, { useCallback, useState } from 'react';
import { tf } from '../../i18n';
import type { SessionSummary } from '../../xuenessWorkbench';
import './sub-sessions.css';

/** Row fields the sidebar list renders for sub-sessions. */
export type SubSessionRowFields = { subDepth?: 1; subLast?: boolean; subCount?: number; subExpanded?: boolean };
const FOLD_ABOVE = 3;

export function parentSessionIdOf(session: SessionSummary): string | undefined {
  const value = session.parentSessionId ?? session.sidecar?.parentSessionId;
  return typeof value === 'string' && /^[0-9a-f]{32}$/u.test(value) && value !== session.id ? value : undefined;
}

/** Order `items` so each child follows its parent; `expanded` decides whether a parent's children are listed. */
export function nestSubSessions(items: SessionSummary[], expanded: (parentId: string, count: number, children: SessionSummary[]) => boolean): { session: SessionSummary; fields: SubSessionRowFields }[] {
  const ids = new Set(items.map(item => item.id));
  const children = new Map<string, SessionSummary[]>();
  for (const item of items) {
    const parent = parentSessionIdOf(item);
    if (parent && ids.has(parent)) children.set(parent, [...children.get(parent) ?? [], item]);
  }
  const rows: { session: SessionSummary; fields: SubSessionRowFields }[] = [];
  for (const item of items) {
    const parent = parentSessionIdOf(item);
    if (parent && ids.has(parent)) continue;
    const own = children.get(item.id) ?? [];
    const open = own.length > 0 && expanded(item.id, own.length, own);
    rows.push({ session: item, fields: own.length ? { subCount: own.length, subExpanded: open } : {} });
    if (open) own.forEach((child, index) => rows.push({ session: child, fields: { subDepth: 1, subLast: index === own.length - 1 } }));
  }
  return rows;
}

/** Fold state per parent: the user's choice, else open for up to three children (or while one of them is selected). */
export function useSubSessionNesting(activeId: string | null) {
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const nest = (items: SessionSummary[]) => nestSubSessions(items, (parentId, count, children) =>
    choices[parentId] ?? (count <= FOLD_ABOVE || children.some(child => child.id === activeId)));
  const toggle = useCallback((parentId: string, open: boolean) => setChoices(previous => ({ ...previous, [parentId]: !open })), []);
  return { nest, toggle };
}

/** The parent row's count; pressing it folds or unfolds the children. */
export function SubSessionsToggle({ id, count, expanded, onToggle }: { id: string; count: number; expanded: boolean; onToggle: (id: string, open: boolean) => void }): React.JSX.Element {
  return <button type="button" className="xn-shell-nav__sub-toggle" aria-expanded={expanded} data-testid={`xn-sidebar-sub-toggle-${id}`}
    title={tf(expanded ? '收起 {0} 个子会话' : '展开 {0} 个子会话', [count])} aria-label={tf(expanded ? '收起 {0} 个子会话' : '展开 {0} 个子会话', [count])}
    onClick={() => onToggle(id, expanded)}><span aria-hidden="true">⊃</span>{count}</button>;
}
