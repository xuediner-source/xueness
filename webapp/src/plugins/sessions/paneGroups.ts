import { findTreeSession, focusTreePane, initialPaneTree, replaceTreeBinding, splitTreePane, validPaneId, validTreeBinding, type PaneSide, type PaneTree, type TreeBinding } from './paneTree';
export const MAX_PANE_GROUPS = 32;
export type PaneGroup = { readonly groupId: string; readonly tree: PaneTree; readonly updatedAt: number };
export type PaneGroups = { readonly v: 2; readonly groups: readonly PaneGroup[]; readonly activeGroupId: string | null };
export type PanePlacement = { readonly groupId: string; readonly paneId: string };
export const initialPaneGroups = (): PaneGroups => ({ v: 2, groups: [], activeGroupId: null });
export const validGroupTime = (time: number): boolean => Number.isSafeInteger(time) && time >= 0;
export function resolveSessionPlacement(state: PaneGroups, binding: TreeBinding): PanePlacement | null {
  // Prefer the active group if legacy state has the same session in several groups.
  const ordered = [...state.groups].sort((a, b) => Number(b.groupId === state.activeGroupId) - Number(a.groupId === state.activeGroupId));
  for (const group of ordered) {
    const paneId = findTreeSession(group.tree, binding);
    if (paneId) return { groupId: group.groupId, paneId };
  }
  return null;
}
export function updatePaneGroup(state: PaneGroups, groupId: string, tree: PaneTree, now: number): PaneGroups {
  const group = state.groups.find(item => item.groupId === groupId);
  if (!group || group.tree === tree || !validGroupTime(now)) return state;
  return { ...state, groups: state.groups.map(item => item === group ? { ...item, tree, updatedAt: Math.max(now, item.updatedAt) } : item) };
}
export function focusGroupPane(state: PaneGroups, placement: PanePlacement, now: number): PaneGroups {
  const group = state.groups.find(item => item.groupId === placement.groupId);
  if (!group || !Object.hasOwn(group.tree.bindings, placement.paneId) || !validGroupTime(now)) return state;
  const changed = updatePaneGroup(state, group.groupId, focusTreePane(group.tree, placement.paneId), now);
  return changed.activeGroupId === group.groupId ? changed : { ...changed, activeGroupId: group.groupId };
}
/** One conversation on its own is the current view; only what the person divided is a split. */
export const isSplitGroup = (group: PaneGroup): boolean => group.tree.root.type === 'split';
/** A single view whose unsent text is filed under another name (layouts from before v2). */
const ownsOldDraft = (group: PaneGroup): boolean => group.tree.bindings.primary.sessionId === null && group.tree.bindings.primary.draftAlias !== undefined;
/**
 * Keeps every split and the view on screen. Opening a conversation used to leave a
 * group behind each time, so layouts saved earlier carry up to 32 of them.
 */
export function tidyPaneGroups(state: PaneGroups): PaneGroups {
  const kept = state.groups.filter(group => isSplitGroup(group) || group.groupId === state.activeGroupId || ownsOldDraft(group));
  return kept.length === state.groups.length ? state : { ...state, groups: kept };
}
/** Shows a conversation: where it already stands, else in the single view, which it takes over. */
export function showPaneGroup(state: PaneGroups, groupId: string, binding: TreeBinding, now: number): PaneGroups {
  if (!validTreeBinding(binding) || !validGroupTime(now)) return state;
  const existing = resolveSessionPlacement(state, binding);
  if (existing) return focusGroupPane(state, existing, now);
  const free = (group: PaneGroup): boolean => !isSplitGroup(group) && !ownsOldDraft(group);
  const single = state.groups.find(group => group.groupId === state.activeGroupId && free(group)) ?? state.groups.find(free);
  if (single) {
    const next = updatePaneGroup(state, single.groupId, replaceTreeBinding(single.tree, 'primary', binding), now);
    return next.activeGroupId === single.groupId ? next : { ...next, activeGroupId: single.groupId };
  }
  if (!validPaneId(groupId) || state.groups.some(group => group.groupId === groupId)) return state;
  // At the limit the split left alone the longest makes room: a conversation must always open.
  const room = state.groups.length < MAX_PANE_GROUPS ? state.groups : [...state.groups].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_PANE_GROUPS - 1);
  return { ...state, groups: [...state.groups.filter(group => room.includes(group)), { groupId, tree: initialPaneTree(binding), updatedAt: now }], activeGroupId: groupId };
}
/** Ends a split; the pane in focus becomes the single view. */
export function unsplitGroup(state: PaneGroups, groupId: string, now: number): PaneGroups {
  const group = state.groups.find(item => item.groupId === groupId);
  return !group || !isSplitGroup(group) ? state : updatePaneGroup(state, groupId, initialPaneTree(group.tree.bindings[group.tree.focus]!), now);
}
/** Ends every split at once. */
export function closeSplits(state: PaneGroups, now: number): PaneGroups {
  const active = state.groups.find(group => group.groupId === state.activeGroupId), base = active ? unsplitGroup(state, active.groupId, now) : state;
  return { ...base, groups: base.groups.filter(group => !isSplitGroup(group)) };
}
export function removePaneGroup(state: PaneGroups, groupId: string): PaneGroups {
  if (!state.groups.some(group => group.groupId === groupId)) return state;
  const groups = state.groups.filter(group => group.groupId !== groupId);
  return { ...state, groups, activeGroupId: state.activeGroupId === groupId ? groups[groups.length - 1]?.groupId ?? null : state.activeGroupId };
}
/** Resolve existing ownership before capacity checks. Never move a draft between groups. */
export function openGroupSession(state: PaneGroups, groupId: string, anchor: string, side: PaneSide, binding: TreeBinding, paneId: string, splitId: string, now: number): PaneGroups {
  if (!validTreeBinding(binding) || !validGroupTime(now)) return state;
  const existing = resolveSessionPlacement(state, binding);
  if (existing) return focusGroupPane(state, existing, now);
  const group = state.groups.find(item => item.groupId === groupId);
  if (!group) return state;
  const tree = splitTreePane(group.tree, anchor, side, binding, paneId, splitId);
  if (tree === group.tree) return state;
  return { ...updatePaneGroup(state, groupId, tree, now), activeGroupId: groupId };
}
