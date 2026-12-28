/** What is worth a word when it starts or ends. Compares two answers of the service; says nothing about what ran before the page was opened. */
import { t as tr, tf } from '../../../i18n';
import { isRunning, type Activity, type AgentRun, type BackgroundRun } from './activityStore';

export type RunNote = {
  /** One note for one matter: a later word about it takes the place of the earlier one. */
  key: string; kind: 'subagents' | 'swarm' | 'workflow' | 'background' | 'gateway' | 'control'; phase: 'start' | 'end' | 'failed';
  sessionId: string | null; title: string; detail: string; ids: string[];
  /** The page it is about, when that is not the usual one of its kind. */
  panel?: 'geodesic' | 'workflows';
};

const names = (list: readonly AgentRun[]): string => list.map(item => item.title).filter(Boolean).join('、');
const tally = (list: readonly { status: string }[]): string => ([['completed', '{0} 个完成'], ['failed', '{0} 个没做成'], ['paused', '{0} 个暂停'], ['cancelled', '{0} 个停止']] as const)
  .flatMap(([status, words]) => { const n = list.filter(item => item.status === status).length; return n ? [tf(words, [n])] : []; }).join(' · ');
const SWARM_END: Record<string, string> = { completed: '蜂群做完了', failed: '蜂群没有做成', cancelled: '蜂群已停止', paused: '蜂群暂停了', stalled: '蜂群停住了，需要你看一下', interrupted: '蜂群中断了' };
const WORKFLOW_END: Record<string, string> = { completed: '工作流做完了', failed: '工作流没有做成', cancelled: '工作流已停止', paused: '工作流暂停了', awaiting_user: '工作流在等你回答', interrupted: '工作流中断了' };

const BACKGROUND_END: Record<string, string> = { completed: '后台任务做完了', failed: '后台任务没有做成', timed_out: '后台任务超时停止了', paused: '后台任务暂停了', awaiting_user: '后台任务在等你回答', interrupted: '后台任务中断了' };
const howItEnded = (item: BackgroundRun): string => item.status === 'failed' && item.exitCode !== null ? `${item.title} · ${tf('退出码 {0}', [item.exitCode])}` : item.title;

export function activityNotes(before: Activity | null, after: Activity | null): RunNote[] {
  if (!before || !after) return [];
  const notes: RunNote[] = [], ran = new Map(before.subagents.map(item => [item.id, item]));
  for (const sessionId of new Set(after.subagents.map(item => item.sessionId))) {
    const list = after.subagents.filter(item => item.sessionId === sessionId), fresh = list.filter(item => isRunning(item) && !isRunning(ran.get(item.id) ?? { status: '' })), still = list.some(isRunning);
    if (fresh.length) notes.push({ key: `subagents:${sessionId}`, kind: 'subagents', phase: 'start', sessionId, title: tf('开启了 {0} 个子智能体', [fresh.length]), detail: names(fresh), ids: fresh.map(item => item.id) });
    const was = before.subagents.filter(item => item.sessionId === sessionId && isRunning(item));
    if (!still && was.length) {
      // Those that ran together, not only the last to end.
      const from = Math.min(...was.map(item => item.startedAt ?? Infinity)), group = list.filter(item => was.some(old => old.id === item.id) || (item.endedAt ?? 0) >= from);
      if (group.some(item => item.status !== 'cancelled')) notes.push({ key: `subagents:${sessionId}`, kind: 'subagents', phase: group.every(item => item.status === 'failed') ? 'failed' : 'end', sessionId, title: tr('子智能体都结束了'), detail: tally(group), ids: group.map(item => item.id) });
    }
  }
  const pairs = [['swarm', before.swarms, after.swarms, SWARM_END], ['workflow', before.workflows, after.workflows, WORKFLOW_END]] as const;
  for (const [kind, old, now, ends] of pairs) for (const item of now) {
    const was = old.find(other => other.id === item.id), key = `${kind}:${item.id}`;
    if (isRunning(item) && (!was || !isRunning(was))) notes.push({ key, kind, phase: 'start', sessionId: item.sessionId, ids: [item.id], title: tr(kind === 'swarm' ? '蜂群开始工作' : '工作流开始运行'), detail: 'members' in item ? `${item.title} · ${tf('{0} 名成员', [item.members.length])}` : item.title });
    else if (was && isRunning(was) && !isRunning(item) && ends[item.status]) notes.push({ key, kind, phase: item.status === 'failed' || item.status === 'stalled' ? 'failed' : 'end', sessionId: item.sessionId, ids: [item.id], title: tr(ends[item.status]!), detail: item.title });
  }
  for (const item of after.background) {
    const was = before.background.find(other => other.id === item.id), note = { key: `background:${item.id}`, kind: 'background' as const, sessionId: item.sessionId || null, ids: [item.id], ...(item.kind === 'job' ? { panel: 'workflows' as const } : {}) };
    if (isRunning(item) && (!was || !isRunning(was))) notes.push({ ...note, phase: 'start', title: tr('开始在后台运行'), detail: item.title });
    else if (was && isRunning(was) && !isRunning(item) && BACKGROUND_END[item.status]) notes.push({ ...note, phase: ['failed', 'timed_out', 'interrupted'].includes(item.status) ? 'failed' : 'end', title: tr(BACKGROUND_END[item.status]!), detail: howItEnded(item) });
  }
  for (const item of after.control) {
    if (item.plugin) continue; // Asked for on its own page, and shown there.
    const was = before.control.find(other => other.id === item.id);
    if (!was || was.phase !== item.phase && item.phase === 'act') notes.push({ key: `control:${item.id}`, kind: 'control', phase: 'start', sessionId: item.sessionId, ids: [item.id], title: tr(item.phase === 'act' ? '开始控制电脑' : '开始查看屏幕'), detail: tr('屏幕上方会一直显示，随时可以停止。') });
  }
  for (const item of before.control) if (item.plugin && !after.control.some(other => other.id === item.id)) notes.push({ key: `control:${item.id}`, kind: 'control', phase: 'end', sessionId: null, panel: item.plugin, ids: [item.id], title: tr('测地线停下了'), detail: tr('去看看做了什么') });
    else if (!after.control.some(other => other.id === item.id)) notes.push({ key: `control:${item.id}`, kind: 'control', phase: 'end', sessionId: item.sessionId, ids: [item.id], title: tr(item.phase === 'act' ? '不再控制电脑了' : '不再查看屏幕了'), detail: '' });
  for (const item of after.gateways) {
    const was = before.gateways.find(other => other.id === item.id), name = gatewayName(item.id), key = `gateway:${item.id}`;
    if (!was || was.state === item.state) continue;
    if (item.state === 'starting') notes.push({ key, kind: 'gateway', phase: 'start', sessionId: null, ids: [item.id], title: tf('正在启动 {0} 网关', [name]), detail: tr('模型从这里接入，稍等几秒。') });
    else if (item.state === 'running' && was.state !== 'stopping') notes.push({ key, kind: 'gateway', phase: 'start', sessionId: null, ids: [item.id], title: tf('{0} 网关已启动', [name]), detail: tr('它的模型现在可以用了。') });
    else if (item.state === 'failed') notes.push({ key, kind: 'gateway', phase: 'failed', sessionId: null, ids: [item.id], title: tf('{0} 网关没有启动成功', [name]), detail: item.error ?? '' });
  }
  return notes;
}

export const gatewayName = (id: string): string => id === 'magpie' ? 'Magpie' : id === 'colab' ? 'Colab' : id;
/** More of the same while its note is still up are counted together. */
export function mergeNote(shown: readonly RunNote[], note: RunNote): RunNote[] {
  const before = shown.find(item => item.key === note.key);
  if (before?.kind === 'subagents' && before.phase === 'start' && note.phase === 'start') {
    const ids = [...new Set([...before.ids, ...note.ids])];
    note = { ...note, ids, title: tf('开启了 {0} 个子智能体', [ids.length]), detail: [before.detail, note.detail].filter(Boolean).join('、') };
  }
  return [note, ...shown.filter(item => item.key !== note.key)].slice(0, 3);
}
