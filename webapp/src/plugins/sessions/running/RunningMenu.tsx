/**
 * The mark in the bar above a conversation. Quiet while nothing runs; when sub-agents, a swarm, a workflow or background
 * tasks are at work it says so and how many. Opened, it lists them with the time each has taken, below the folder and the
 * model, and then the files that came out of the conversation and what it went by.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Folder, Gauge, Settings } from 'lucide-react';
import { t as tr, tf } from '../../../i18n';
import type { SessionSummary, WorkbenchSession } from '../../../xuenessWorkbench';
import type { WorkbenchPanel } from '../../../xuenessPluginRegistry';
import type { ComposerModel } from '../../../xuenessComposer';
import { BAR_MENU, chooseFromMenu, menuDismissal } from '../SplitMenu';
import { byTask, isRunning, takeWanted, useActivity, type Activity, type Counts } from './activityStore';
import { BackgroundRow } from './BackgroundRow';
import { ConversationInfo, type ConversationInfoProps } from './ConversationInfo';
import { AgentMark, AtomMark, ControlMark, duration, Elapsed, GatewayChip, gatewayWords, PrismMark } from './RunningMarks';
import { gatewayName } from './activityNotes';

export type RunningMenuProps = {
  session: WorkbenchSession | null; sessions: readonly SessionSummary[]; model?: ComposerModel;
  isPluginEffective: (id: string) => boolean; setPanel: (panel: WorkbenchPanel) => void; selectSession: (id: string) => void; openSettings?: () => void;
  /** What came out of the conversation and its sources; without it there is nothing to tell while nothing runs. */
  info?: Omit<ConversationInfoProps, 'session'>;
  /** The light layout: no mark while nothing runs. */
  quiet?: boolean;
};
/** The gateway a model comes through, if it does. */
export const gatewayOf = (model: { id: string; supplierId?: string } | undefined): string | null => !model ? null : model.supplierId === 'subscription:magpie' || model.id.startsWith('magpie.') ? 'magpie' : null;
const ENDED: Record<string, string> = { completed: '完成', failed: '没做成', cancelled: '已停止', paused: '已暂停', stalled: '停住了', interrupted: '已中断', awaiting_user: '等你回答' };
const SHOWN = 8;

export function runningWords(counts: Counts): string {
  return [counts.control && tr(counts.control === 'act' ? '正在控制电脑' : '正在查看屏幕'), counts.subagents && tf('子智能体 {0}', [counts.subagents]), counts.swarms && tf('蜂群 {0}', [counts.swarms]), counts.workflows && tf('工作流 {0}', [counts.workflows]), counts.background && tf('后台任务 {0}', [counts.background])].filter(Boolean).join(' · ');
}

export function RunningMenu(props: RunningMenuProps) {
  const activity = useActivity(), [open, setOpen] = useState(false), { session, model, isPluginEffective, setPanel } = props, own = byTask(activity, session?.id ?? null);
  const worked = own.control ?? own.plugin, counts = { control: worked?.phase ?? null, subagents: own.subagents.filter(isRunning).length, swarms: own.swarms.filter(isRunning).length, workflows: own.workflows.filter(isRunning).length, background: own.background.filter(isRunning).length }, words = runningWords(counts), elsewhere = own.others.size + own.loose.length, box = useRef<HTMLDetailsElement>(null), sid = session?.id ?? null;
  // Somebody pressed "show" on a note about one of these.
  useEffect(() => { const show = () => { if (box.current && takeWanted(sid)) box.current.open = true; }; show(); window.addEventListener('xueness:running', show); return () => window.removeEventListener('xueness:running', show); }, [sid]);
  const through = gatewayOf(model), gateway = isPluginEffective('magpie') ? activity?.gateways.find(item => item.id === through) ?? activity?.gateways.find(item => item.active > 0) : undefined;
  return <>
    {gateway && <GatewayChip gateway={gateway} onOpen={() => setPanel('magpie')} />}
    {(!props.quiet || open || words || elsewhere > 0) && <details ref={box} name={BAR_MENU} className="xn-run-menu" data-testid="running-menu" {...menuDismissal} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary aria-label={words ? tf('正在运行：{0}', [words]) : elsewhere ? tf('运行情况，另有 {0} 个任务在忙', [elsewhere]) : tr(session ? '会话信息' : '运行情况')} data-tip={words ? undefined : tr(session ? '会话信息' : '运行情况')} data-running={words ? '' : undefined}>
        {worked ? <ControlMark /> : <AtomMark running={!!words || elsewhere > 0} />}{words && <span>{words}</span>}{!words && elsewhere > 0 && <b aria-hidden="true">{elsewhere}</b>}
      </summary>
      {open && <RunningPanel {...props} activity={activity} own={own} />}
    </details>}
  </>;
}

function RunningPanel({ session, sessions, model, isPluginEffective, setPanel, selectSession, openSettings, info, activity, own }: RunningMenuProps & { activity: Activity | null; own: ReturnType<typeof byTask> }) {
  const folder = session?.root?.replace(/[\\/]+$/u, ''), skew = activity?.skew ?? 0, through = gatewayOf(model), gateway = through && isPluginEffective(through) ? activity?.gateways.find(item => item.id === through) : undefined, agents = own.subagents.slice(0, SHOWN);
  const calm = !own.control && !own.plugin && !own.subagents.length && !own.swarms.length && !own.workflows.length && !own.background.length && !own.loose.length && !own.others.size ? <p className="xn-run-menu__calm">{tr('现在没有子智能体、蜂群、工作流或后台任务在运行。')}</p> : null;
  const go = (panel: WorkbenchPanel) => (event: React.MouseEvent<HTMLElement>) => chooseFromMenu(event, () => setPanel(panel));
  return <div className="xn-run-menu__popover">
    {(folder || model) && <section aria-label={tr('环境')}><h3>{tr('环境')}{openSettings && <button type="button" aria-label={tr('打开设置')} title={tr('打开设置')} onClick={event => chooseFromMenu(event, openSettings)}><Settings size={14} aria-hidden="true" /></button>}</h3>
      {folder && <p title={folder}><Folder size={15} aria-hidden="true" /><strong>{folder.split(/[\\/]/u).at(-1)}</strong><span>{folder}</span></p>}
      {model && <button type="button" onClick={go(gateway ? 'magpie' : 'providers')} title={model.model}>{gateway ? <PrismMark state={gateway.state} active={gateway.active > 0} /> : <Gauge size={15} aria-hidden="true" />}<strong>{model.name.replace(/^(?:Magpie|Colab)\s*·\s*/iu, '')}</strong><span>{gateway ? `${tf('经 {0} 网关', [gatewayName(gateway.id)])} · ${gatewayWords(gateway)}` : model.supplierName}</span></button>}
    </section>}
    {own.control && <section aria-label={tr('这台电脑')}><h3>{tr('这台电脑')}</h3>
      <p><ControlMark size={18} /><strong>{tr(own.control.waiting ? '在等你批准' : own.control.phase === 'act' ? '正在控制电脑' : '正在查看屏幕')}</strong><span><Elapsed from={own.control.startedAt} to={null} skew={skew} /></span></p>
    </section>}
    {own.plugin && <section aria-label={tr('测地线')}><h3>{tr('测地线')}</h3>
      <button type="button" onClick={go('geodesic')}><ControlMark size={18} /><strong>{tr(own.plugin.waiting ? '在等你批准' : own.plugin.phase === 'act' ? '正在控制电脑' : '正在查看屏幕')}</strong><span><Elapsed from={own.plugin.startedAt} to={null} skew={skew} /></span></button>
    </section>}
    {agents.length > 0 && <section aria-label={tr('子智能体')}><h3>{tr('子智能体')}<b>{own.subagents.length}</b></h3>
      <ul>{agents.map(item => <li key={item.id}><button type="button" onClick={go('subagents')} title={item.title} data-status={item.status}><AgentMark id={item.id} status={item.status} /><strong>{item.title || tr('子智能体')}</strong>
        <span>{!isRunning(item) && ENDED[item.status] ? `${tr(ENDED[item.status]!)} · ` : ''}<Elapsed from={item.startedAt} to={item.endedAt} skew={skew} /></span><ChevronRight size={14} aria-hidden="true" /></button></li>)}</ul>
      {own.subagents.length > SHOWN && <button type="button" className="xn-run-menu__more" onClick={go('subagents')}>{tf('还有 {0} 个', [own.subagents.length - SHOWN])}</button>}
    </section>}
    {own.swarms.length > 0 && <section aria-label={tr('蜂群')}><h3>{tr('蜂群')}<b>{own.swarms.length}</b></h3>
      <ul>{own.swarms.map(item => { const at = item.members.filter(member => member.state === 'active').length; return <li key={item.id}><button type="button" onClick={go('swarm')} title={item.title} data-status={item.status}><AtomMark running={isRunning(item)} size={18} /><strong>{item.title}</strong>
        <span>{isRunning(item) ? tf('{0} / {1} 在工作', [at, item.members.length]) : tr(ENDED[item.status] ?? '已停止')}{' · '}<Elapsed from={item.startedAt} to={item.endedAt} skew={skew} /></span><ChevronRight size={14} aria-hidden="true" />
        <em aria-hidden="true">{item.members.map(member => <i key={member.name} data-state={member.state} title={`@${member.name}`} />)}</em></button></li>; })}</ul>
    </section>}
    {own.workflows.length > 0 && <section aria-label={tr('工作流')}><h3>{tr('工作流')}<b>{own.workflows.length}</b></h3>
      <ul>{own.workflows.map(item => <li key={item.id}><button type="button" onClick={go('workflows')} title={item.title} data-status={item.status}><AtomMark running={isRunning(item)} size={18} /><strong>{item.title}</strong>
        <span>{isRunning(item) ? tf('{0} / {1} 步', [item.done, item.total]) : tr(ENDED[item.status] ?? '已停止')}{' · '}<Elapsed from={item.startedAt} to={item.endedAt} skew={skew} /></span><ChevronRight size={14} aria-hidden="true" /></button></li>)}</ul>
    </section>}
    {own.background.length > 0 && <section aria-label={tr('后台任务')} data-testid="running-background"><h3>{tr('后台任务')}<b>{own.background.length}</b></h3>
      <ul>{own.background.slice(0, SHOWN).map(item => <BackgroundRow key={item.id} item={item} skew={skew} onJobs={go('workflows')} />)}</ul>
      {own.background.length > SHOWN && <p className="xn-run-menu__calm">{tf('还有 {0} 个', [own.background.length - SHOWN])}</p>}
    </section>}
    {(own.others.size > 0 || own.loose.length > 0) && <section aria-label={tr('其他任务')}><h3>{tr('其他任务')}</h3>
      <ul>{own.loose.map(item => <BackgroundRow key={item.id} item={item} skew={skew} onJobs={go('workflows')} />)}{[...own.others].map(([id, counts]) => { const other = sessions.find(item => item.id === id); return <li key={id}><button type="button" disabled={!other} onClick={event => chooseFromMenu(event, () => selectSession(id))}><AtomMark running size={18} /><strong>{other?.title || other?.task || tr('另一个任务')}</strong><span>{runningWords(counts)}</span><ChevronRight size={14} aria-hidden="true" /></button></li>; })}</ul>
    </section>}
    {session && info ? <ConversationInfo session={session} {...info}>{calm}</ConversationInfo> : calm}
  </div>;
}
export { duration };
