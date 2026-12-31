/** The button under a message of one's own that leads back to it (`sessions.rewind_here`). */
import React from 'react';
import { History } from 'lucide-react';
import { registerLocaleLoader, t as tr, useLocale } from '../../i18n';
import { SessionIdContext } from './conversationDisclosure';
import type { User } from './conversationTypes';
import type { RewindChoice } from './RewindDialog';

registerLocaleLoader('sessions.rewind', () => import('./rewindEnglish'));
const RewindDialog = React.lazy(() => import('./RewindDialog'));

export function RewindHere({ row, workspaceRoot, filesAvailable, onReturn }: { row: User; workspaceRoot?: string; filesAvailable: boolean; onReturn(row: User, choice: RewindChoice): Promise<boolean> }) {
  useLocale();
  const [open, setOpen] = React.useState(false), sessionId = React.useContext(SessionIdContext);
  return <><button type="button" className="xn-zc-action" aria-label={tr('回到这里')} title={tr('回到这里：撤销之后的修改或对话')} data-testid="rewind-here" onClick={() => setOpen(true)}><History size={14} /></button>
    {open && sessionId && <React.Suspense fallback={null}><RewindDialog row={row} sessionId={sessionId} workspaceRoot={workspaceRoot} filesAvailable={filesAvailable} onReturn={onReturn} onClose={() => setOpen(false)} /></React.Suspense>}</>;
}
