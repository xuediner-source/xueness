import type { MouseEvent } from 'react';
import type { SessionSummary } from '../../xuenessWorkbench';
import { decodePaneDrop } from './paneDrop';
import { paneDragPayload } from './paneLayout';
import type { TreeBinding } from './paneTree';

/** The split view, while it is on screen and wide enough for one more. */
let open: ((binding: TreeBinding) => void) | null = null;
export function besideOpener(opener: (binding: TreeBinding) => void): () => void { open = opener; return () => { if (open === opener) open = null; }; }
export const canOpenBeside = (): boolean => open !== null;
/** Opens a task beside the one on screen, the same way as dragging it there. */
export function openTaskBeside(session: SessionSummary | undefined): boolean {
  const payload = session && paneDragPayload(session), binding = payload ? decodePaneDrop(payload) : null;
  if (!open || !binding) return false;
  open(binding);
  return true;
}
/** For a list of tasks: the middle button, or a click with Ctrl, opens one beside, as in a browser. */
export function besideHandlers(sessions: readonly SessionSummary[]) {
  const take = (event: MouseEvent): void => { const id = (event.target as HTMLElement).closest<HTMLElement>('[data-session-id]')?.dataset.sessionId; if (id && openTaskBeside(sessions.find(item => item.id === id))) { event.preventDefault(); event.stopPropagation(); } };
  return {
    // Without this the middle button starts scrolling.
    onMouseDown: (event: MouseEvent) => { if (event.button === 1) event.preventDefault(); },
    onAuxClick: (event: MouseEvent) => { if (event.button === 1) take(event); },
    onClickCapture: (event: MouseEvent) => { if (event.ctrlKey || event.metaKey) take(event); },
  };
}
