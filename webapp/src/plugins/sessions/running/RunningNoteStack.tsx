/** A word in the corner when something starts to work on its own, and when it has ended. It leaves by itself; the mouse on it holds it. */
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { t as tr } from '../../../i18n';
import type { WorkbenchPanel } from '../../../xuenessPluginRegistry';
import { activityNotes, mergeNote, type RunNote } from './activityNotes';
import { showRunning, useActivity, type Activity } from './activityStore';
import { AgentMark, AtomMark, ControlMark, PrismMark, StringMark } from './RunningMarks';

const PANEL: Record<RunNote['kind'], WorkbenchPanel> = { subagents: 'subagents', swarm: 'swarm', workflow: 'workflows', background: 'chat', gateway: 'magpie', control: 'chat' };
const STAY = { start: 6000, end: 8000, failed: 14_000 };

function Note({ note, onClose, onOpen }: { note: RunNote; onClose: () => void; onOpen: () => void }) {
  const [held, setHeld] = useState(false), close = useRef(onClose); close.current = onClose;
  useEffect(() => { if (held) return; const timer = setTimeout(() => close.current(), STAY[note.phase]); return () => clearTimeout(timer); }, [held, note]);
  const running = note.phase === 'start';
  return <div className="xn-run-note" data-phase={note.phase} data-testid="run-note" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    <span className="xn-run-note__marks">{note.kind === 'subagents' ? note.ids.slice(0, 3).map(id => <AgentMark key={id} id={id} status={running ? 'running' : note.phase === 'failed' ? 'failed' : 'completed'} />) : note.kind === 'gateway' ? <PrismMark state={note.phase === 'failed' ? 'failed' : 'running'} active={running} size={22} /> : note.kind === 'background' ? <StringMark running={running} size={22} /> : note.kind === 'control' && running ? <ControlMark size={22} /> : <AtomMark running={running} size={22} />}</span>
    <p><strong>{note.title}</strong>{note.detail && <span title={note.detail}>{note.detail}</span>}</p>
    <button type="button" onClick={onOpen}>{tr('查看')}</button>
    <button type="button" aria-label={tr('关闭提示')} onClick={onClose}><X size={14} aria-hidden="true" /></button>
  </div>;
}

export function RunningNoteStack({ enabled, activeId, panel: shownPanel, setPanel, selectSession, canShow }: { enabled: boolean; activeId: string | null; /** What the person looks at: no word about what is in front of them. */ panel?: WorkbenchPanel; setPanel: (panel: WorkbenchPanel) => void; selectSession: (id: string) => void; canShow: (panel: WorkbenchPanel) => boolean }) {
  const activity = useActivity(), before = useRef<Activity | null>(null), [notes, setNotes] = useState<RunNote[]>([]);
  useEffect(() => {
    const fresh = (enabled ? activityNotes(before.current, activity) : []).filter(note => !note.panel || note.panel !== shownPanel);
    before.current = activity;
    if (fresh.length) setNotes(shown => fresh.reduce(mergeNote, shown));
  }, [activity, enabled]); // eslint-disable-line react-hooks/exhaustive-deps -- turning a page is no news
  useEffect(() => { if (!enabled) setNotes([]); }, [enabled]);
  const close = (note: RunNote) => setNotes(shown => shown.filter(item => item.key !== note.key));
  return <div className="xn-run-notes" role="status" aria-live="polite">{notes.map(note => <Note key={note.key} note={note} onClose={() => close(note)} onOpen={() => {
    close(note);
    if (note.sessionId && note.sessionId !== activeId) selectSession(note.sessionId);
    const panel = note.panel ?? PANEL[note.kind];
    setPanel(canShow(panel) ? panel : 'chat');
    if (note.kind === 'background' && !note.panel && note.sessionId) showRunning(note.sessionId);
  }} />)}</div>;
}
