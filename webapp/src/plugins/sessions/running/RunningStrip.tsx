/** On the start page: the gateway the chosen model comes through, and what is at work in the tasks. Nothing of it, no strip. */
import { tf, t as tr } from '../../../i18n';
import type { SessionSummary } from '../../../xuenessWorkbench';
import type { WorkbenchPanel } from '../../../xuenessPluginRegistry';
import type { ComposerModel } from '../../../xuenessComposer';
import { gatewayName } from './activityNotes';
import { byTask, useActivity } from './activityStore';
import { AtomMark, gatewayWords, PrismMark } from './RunningMarks';
import { gatewayOf, runningWords } from './RunningMenu';

export function RunningStrip({ model, sessions, isPluginEffective, setPanel, selectSession }: { model?: ComposerModel; sessions: readonly SessionSummary[]; isPluginEffective: (id: string) => boolean; setPanel: (panel: WorkbenchPanel) => void; selectSession: (id: string) => void }) {
  const activity = useActivity(), { others } = byTask(activity, null), through = gatewayOf(model);
  // A gateway that is off is only worth a word when the chosen model needs it.
  const gateways = (activity?.gateways ?? []).filter(item => isPluginEffective(item.id) && (item.id === through || item.state !== 'stopped' || item.active > 0));
  const elsewhere = [...others].flatMap(([id, counts]) => { const other = sessions.find(item => item.id === id); return other ? [{ id, counts, title: other.title || other.task }] : []; }).slice(0, 4);
  if (!gateways.length && !elsewhere.length) return null;
  return <div className="xn-run-strip" role="group" aria-label={tr('正在运行')} data-testid="running-strip">
    {gateways.map(item => <button type="button" key={item.id} data-state={item.state} data-active={item.active > 0 || undefined} onClick={() => setPanel('magpie')}>
      <PrismMark state={item.state} active={item.active > 0} size={20} /><strong>{tf('{0} 网关', [gatewayName(item.id)])}</strong><span>{gatewayWords(item)}{item.active > 0 && item.models[0] ? ` · ${item.models.join('、')}` : item.id === through && model ? ` · ${tf('当前模型 {0}', [model.name.replace(/^Magpie\s*·\s*/iu, '')])}` : ''}</span></button>)}
    {elsewhere.map(({ id, counts, title }) => <button type="button" key={id} data-active="" onClick={() => selectSession(id)}><AtomMark running size={20} /><strong>{title}</strong><span>{runningWords(counts)}</span></button>)}
  </div>;
}
