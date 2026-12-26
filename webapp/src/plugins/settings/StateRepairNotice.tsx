/** Says which files of the data folder were damaged and what applies now. Otherwise settings that changed by themselves would look like a mistake of the person's. */
import React from 'react';
import { FileWarning } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import { getStateRepairs, markStateRepairsSeen, stateRepairPlace, stateRepairText, type StateRepairs } from './stateRepairs';
import '../../ui/notice.css';

const AGAIN_AFTER_MS = 30_000;

export function StateRepairNotice(): React.JSX.Element | null {
  const [found, setFound] = React.useState<StateRepairs>({ folder: '', repairs: [] }), [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    const stop = new AbortController();
    let last = 0;
    const load = (): void => {
      if (Date.now() - last < AGAIN_AFTER_MS) return;
      last = Date.now();
      void getStateRepairs(stop.signal).then(next => { if (!stop.signal.aborted) setFound(next); }).catch(() => { /* Nothing to say without an answer. */ });
    };
    load();
    window.addEventListener('focus', load);
    return () => { stop.abort(); window.removeEventListener('focus', load); };
  }, []);
  if (!found.repairs.length) return null;
  const close = async (): Promise<void> => {
    setBusy(true);
    try { setFound(await markStateRepairsSeen(found.repairs.map(row => row.id))); } catch { setFound({ folder: '', repairs: [] }); } finally { setBusy(false); }
  };
  return <section className="xn-notice-row" role="note" aria-label={tr('坏掉的设置文件')} data-testid="state-repair-notice">
    <FileWarning size={15} aria-hidden="true" />
    <ul>{found.repairs.map(row => <li key={row.id}>{stateRepairText(row)}<small>{row.keptAs ? tf('坏掉的那份还在：{0}', [stateRepairPlace(row, found.folder)]) : stateRepairPlace(row, found.folder)}</small></li>)}</ul>
    <div><button type="button" disabled={busy} onClick={() => { void close(); }}>{tr('知道了')}</button></div>
  </section>;
}
