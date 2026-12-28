/**
 * The models a user can pick outside the composer (automation steps, swarm
 * members, sub-agents, the tool judge): saved profiles and those a plugin
 * supplies, in one shape and one order.
 */
import { t as tr } from '../../i18n';
import { get, post } from '../../xuenessBridge';
import { externalSourceName } from './ProviderPanels';
import type { ModelKind } from './protocols';
import { listProviders, type ProviderSummary } from './providerApi';

export type ModelOption = {
  providerId: string; model: string | null;
  /** Without the source in front: the group heading already says it. */
  name: string;
  /** `saved`, or the plugin that supplies it. */
  source: string;
  /** A magpie routing group: it moves on when one account runs out. */
  group: boolean;
  contextWindow?: number;
  /** Only on what is no chat model. */
  kind?: ModelKind;
};
export type ModelOptionGroup = { id: string; label: string; options: ModelOption[] };

const isRoutingGroup = (model: string | null | undefined): boolean => /^(?:group|auto)\//u.test(model ?? '');
export const plainModelName = (name: string): string => name.replace(/^(?:Magpie|Colab)\s*·\s*/iu, '');

export function modelOption(input: { providerId: string; model: string | null; name?: string; source?: string; contextWindow?: number }): ModelOption {
  const source = input.source || 'saved';
  return { providerId: input.providerId, model: input.model, name: plainModelName(input.name || input.model || input.providerId), source,
    group: source === 'magpie' && isRoutingGroup(input.model), ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}) };
}

export function providerOption(provider: ProviderSummary): ModelOption {
  const external = provider.source === 'subscription';
  return { ...modelOption({ providerId: provider.id, model: provider.model || null, source: external ? provider.subscriptionId || 'plugin' : 'saved', contextWindow: provider.contextWindow,
    name: external ? provider.name : provider.model && provider.name !== provider.model ? `${provider.name || provider.id} · ${provider.model}` : provider.name || provider.id }), ...(provider.kind ? { kind: provider.kind } : {}) };
}

/** Who asks says what it can use; almost everything needs a model that chats. */
export const loadModelOptions = async (kinds: readonly ModelKind[] = ['chat']): Promise<ModelOption[]> =>
  (await listProviders()).providers.filter(provider => kinds.includes(provider.kind ?? 'chat')).map(providerOption);

/** Saved profiles, routing groups, then each plugin's single models; `query` matches every word. */
export function groupModelOptions(options: readonly ModelOption[], query = ''): ModelOptionGroup[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const groups = new Map<string, ModelOptionGroup>();
  const add = (id: string, label: string, option: ModelOption) => {
    if (!groups.has(id)) groups.set(id, { id, label, options: [] });
    groups.get(id)!.options.push(option);
  };
  for (const option of options) {
    const text = `${option.name} ${option.model ?? ''} ${option.providerId} ${option.source}`.toLocaleLowerCase();
    if (!words.every(word => text.includes(word))) continue;
    if (option.source === 'saved') add('0:saved', tr('已保存的配置'), option);
    else if (option.group) add('1:groups', tr('Magpie 路由组 · 额度用完自动换'), option);
    else add(`2:${option.source}`, externalSourceName(option.source), option);
  }
  return [...groups.values()].sort((a, b) => a.id < b.id ? -1 : 1);
}

/** What to call a saved choice; an id nobody offers any more is shown as it is. */
export function modelChoiceLabel(options: readonly ModelOption[], providerId: string, model?: string | null): string {
  const exact = options.find(option => option.providerId === providerId && (!model || option.model === model));
  if (exact) return exact.name;
  const profile = options.find(option => option.providerId === providerId);
  if (profile) return model ? `${profile.name} · ${model}` : profile.name;
  return providerId.startsWith('magpie.') ? `Magpie · ${model || providerId.replace(/^magpie\.|\.[0-9a-f]{8}$/gu, '')}` : [providerId, model].filter(Boolean).join(' · ');
}

/** `null` while Magpie is off or not installed. */
export const magpieState = (): Promise<string | null> => get<{ state?: string }>('/api/magpie/status').then(status => status.state ?? null, () => null);

/** Start magpie (it answers once the gateway is up) and have it list its models again. */
export async function wakeMagpie(kinds?: readonly ModelKind[]): Promise<ModelOption[]> {
  await post('/api/magpie/start', {});
  await get('/api/magpie/models');
  return loadModelOptions(kinds);
}
