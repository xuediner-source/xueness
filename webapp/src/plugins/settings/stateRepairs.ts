/** Damaged files of the data folder: what the service did about them, in words a person knows from the interface. */
import { dateText, t as tr, tf } from '../../i18n';
import { get, post } from '../../xuenessBridge';

export type StateRepair = { id: string; file: string; at: string; outcome: 'restored' | 'reset' | 'unreadable'; copyFrom: string | null; keptAs: string | null };
export type StateRepairs = { folder: string; repairs: StateRepair[] };

const text = (value: unknown): value is string => typeof value === 'string';
const CONVERSATION = /^[0-9a-f]{32}\.json$/u;
/** Anything else than the expected shape counts as nothing to say. */
export function parseStateRepairs(value: unknown): StateRepairs {
  const body = value && typeof value === 'object' ? value as { folder?: unknown; repairs?: unknown } : {};
  const rows = Array.isArray(body.repairs) ? body.repairs : [];
  return { folder: text(body.folder) ? body.folder : '', repairs: rows.filter((row): row is StateRepair => !!row && typeof row === 'object' && text(row.id) && text(row.file)
    && ['restored', 'reset', 'unreadable'].includes(row.outcome)) };
}
export const getStateRepairs = async (signal?: AbortSignal): Promise<StateRepairs> => parseStateRepairs(await get('/api/settings/repairs', signal));
export const markStateRepairsSeen = async (ids: readonly string[]): Promise<StateRepairs> => parseStateRepairs(await post('/api/settings/repairs', { seen: ids }));

/** What the file is called in the interface. */
export function stateFileName(file: string): string {
  switch (file) {
    case 'plugin-state.json': return tr('插件开关');
    case 'settings.json': return tr('通用设置');
    case 'runtime-config.json': return tr('运行配置');
    case 'shell-config.json': return tr('命令执行设置');
    case 'browser-settings.json': return tr('浏览器设置');
    case 'network/settings.json': return tr('网络搜索设置');
    case 'swarm/settings.json': return tr('蜂群设置');
    case 'tool_judge/settings.json': return tr('工具调用判定设置');
    case 'vision/settings.json': return tr('图片模型设置');
    case 'automations.json': return tr('自动化任务');
    case 'offpeak.json': return tr('闲时任务');
    case 'offpeak-settings.json': return tr('闲时时段');
    case 'memory/ocean.json': return tr('记忆之海');
  }
  const id = file.slice(file.lastIndexOf('/') + 1).replace(/\.json$/u, '');
  if (file.startsWith('network/')) return tr('网络搜索的密钥');
  if (file.startsWith('providers/')) return tf('模型“{0}”', [id]);
  if (file.startsWith('resources/mcp/')) return tf('连接器“{0}”', [id]);
  if (file.startsWith('resources/hooks/')) return tf('钩子“{0}”', [id]);
  if (file.startsWith('resources/subagents/')) return tf('子代理“{0}”', [id]);
  if (file.startsWith('resources/commands/')) return tf('命令“{0}”', [id]);
  if (file.startsWith('session-message-queues/')) return tr('一个对话里排队的消息');
  if (CONVERSATION.test(file)) return tr('一个对话');
  return file;
}

export function stateRepairText(row: StateRepair): string {
  const name = stateFileName(row.file);
  if (CONVERSATION.test(row.file)) return tr('有一个对话的文件坏了，读不出来，所以列表里没有它。文件还留在原来的位置。');
  if (row.outcome === 'unreadable') return tf('{0}的文件坏了，读不出来，所以列表里没有它。请重新添加一次。', [name]);
  if (row.outcome === 'restored') return tf('{0}的文件坏了，已经换回上一份能用的（{1}）。', [name, row.copyFrom ? dateText(row.copyFrom) : tr('时间不明')]);
  return row.file.startsWith('session-message-queues/') ? tf('{0}坏了，已经清空；没发出去的内容还在原来的文件里。', [name]) : tf('{0}的文件坏了，也没有能换回的一份，现在用的是默认值。', [name]);
}

/** Where the damaged content is now. */
export function stateRepairPlace(row: StateRepair, folder: string): string {
  const slash = folder.includes('\\') ? '\\' : '/', parts = row.file.split('/');
  if (row.keptAs) parts[parts.length - 1] = row.keptAs;
  return [folder.replace(/[\\/]+$/u, ''), ...parts].filter(Boolean).join(slash);
}
