/**
 * The ways a model service is spoken to. The server owns the table (`PROTOCOLS` in ts/packages/providers, answered by
 * `GET /api/providers/protocols`) with its names, hints and known services, so a new protocol needs no change here.
 * The three oldest are built in: the page works with them until the answer is there.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { getLocale, registerLocaleLoader } from '../../i18n';
import { get } from '../../xuenessBridge';

registerLocaleLoader('providers.protocols', () => import('./protocolEnglish'));

export type ModelKind = 'chat' | 'decision' | 'transcription';
export type Words = { zh: string; en: string };
/** A service that speaks the protocol. `model`: a name that works there, to begin with. */
export type KnownService = { label: Words; baseUrl: string; model?: string };
export type ProtocolInfo = {
  id: string; kind: ModelKind; name: Words; hint: Words; services: KnownService[];
  /** Levels of thinking are sent. */ effort: boolean; /** Has the settings of OpenAI-compatible servers. */ compatible: boolean;
  /** Temperature, top_p and seed are sent. */ sampling: boolean; /** The service can say which models it has. */ lists: boolean;
};

/** Headings of the kinds; the texts are translated where they are shown. */
export const KIND_NAMES: Record<ModelKind, string> = { chat: '对话模型', decision: '决策模型', transcription: '语音转文字' };
const KINDS = Object.keys(KIND_NAMES) as ModelKind[];
/** In the language of the page. */
export const said = (words: Words): string => getLocale() === 'en' ? words.en : words.zh;

const same = (name: string): Words => ({ zh: name, en: name }), NO_HINT: Words = { zh: '', en: '' };
const at = (zh: string, en: string, baseUrl: string, model?: string): KnownService => ({ label: { zh, en }, baseUrl, ...(model ? { model } : {}) });
const BUILT_IN: readonly ProtocolInfo[] = [
  { id: 'openai', kind: 'chat', name: { zh: 'OpenAI 兼容（Chat Completions）', en: 'OpenAI-compatible (Chat Completions)' }, hint: NO_HINT, effort: true, compatible: true, sampling: true, lists: true, services: [
    at('阿里百炼', 'Alibaba Model Studio', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), at('智谱', 'Zhipu', 'https://open.bigmodel.cn/api/paas/v4'), at('硅基流动', 'SiliconFlow', 'https://api.siliconflow.cn/v1'),
    at('DeepSeek', 'DeepSeek', 'https://api.deepseek.com/v1'), at('OpenAI', 'OpenAI', 'https://api.openai.com/v1'), at('本机 Ollama', 'Local Ollama', 'http://127.0.0.1:11434/v1'), at('本机 LM Studio', 'Local LM Studio', 'http://127.0.0.1:1234/v1') ] },
  { id: 'anthropic', kind: 'chat', name: same('Anthropic Messages'), hint: NO_HINT, effort: false, compatible: false, sampling: false, lists: true, services: [at('Anthropic', 'Anthropic', 'https://api.anthropic.com/v1')] },
  { id: 'openai-audio', kind: 'transcription', name: { zh: 'OpenAI 式语音转文字', en: 'OpenAI-style speech to text' }, hint: NO_HINT, effort: false, compatible: false, sampling: false, lists: true, services: [
    at('硅基流动', 'SiliconFlow', 'https://api.siliconflow.cn/v1', 'FunAudioLLM/SenseVoiceSmall'), at('OpenAI', 'OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini-transcribe'),
    at('Groq', 'Groq', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo'), at('本机 Whisper', 'Local Whisper', 'http://127.0.0.1:8178/v1', 'whisper-1') ] },
];

let table: readonly ProtocolInfo[] = BUILT_IN, asked: Promise<void> | null = null;
const listeners = new Set<() => void>(), subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const current = (): readonly ProtocolInfo[] => table;

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const words = (value: unknown): Words | null => { const row = value as Words | null, zh = text(row?.zh), en = text(row?.en); return zh || en ? { zh: zh || en, en: en || zh } : null; };
/** One row that cannot be read is left out; the others still help. */
export function parseProtocols(value: unknown): ProtocolInfo[] {
  const rows = (value as { protocols?: unknown } | null)?.protocols;
  return (Array.isArray(rows) ? rows as Record<string, unknown>[] : []).flatMap((row): ProtocolInfo[] => {
    const id = text(row?.id), kind = row?.kind as ModelKind, name = words(row?.name);
    if (!id || !name || !KINDS.includes(kind)) return [];
    const services = (Array.isArray(row.services) ? row.services as Record<string, unknown>[] : []).flatMap((item): KnownService[] => {
      const label = words(item?.label), baseUrl = text(item?.baseUrl), model = text(item?.model);
      return label && /^https?:\/\//u.test(baseUrl) ? [{ label, baseUrl, ...(model ? { model } : {}) }] : [];
    });
    return [{ id, kind, name, hint: words(row.hint) ?? NO_HINT, services, effort: row.effort === true, compatible: row.compatible === true, sampling: row.sampling === true, lists: row.lists === true }];
  });
}
/** Asked for once; a failed answer is asked for again by the next place that needs it. */
export function loadProtocols(): Promise<void> {
  return asked ??= get<unknown>('/api/providers/protocols').then(answer => {
    const rows = parseProtocols(answer);
    if (rows.some(row => row.id === 'openai')) { table = rows; for (const listener of listeners) listener(); }
  }).catch(() => { asked = null; });
}
export function useProtocols(enabled = true): readonly ProtocolInfo[] {
  useEffect(() => { if (enabled) void loadProtocols(); }, [enabled]);
  return useSyncExternalStore(subscribe, current, current);
}
/** What is known of one. A profile without a name is from before there were several; one nobody knows is shown by its id. */
export function protocolInfo(id: string | null | undefined): ProtocolInfo {
  const wanted = id || 'openai', known = (row: ProtocolInfo) => row.id === wanted;
  return table.find(known) ?? BUILT_IN.find(known) ?? { ...BUILT_IN[0]!, id: wanted, name: same(wanted), services: [], effort: false, compatible: false, lists: false };
}
/** Where a new form begins, whichever rows have arrived. */
export const FIRST_OF: Record<ModelKind, string> = { chat: 'openai', decision: 'systemone', transcription: 'openai-audio' };

type Place = { baseUrl: string; model: string };
const suggested = (protocol: ProtocolInfo, model: string): boolean => protocol.services.some(item => !!item.model && item.model === model.trim());
/** Another protocol: an address or a model that came from the old one's services goes with it, what was typed stays. */
export function placeAfterMove(from: ProtocolInfo, to: ProtocolInfo, { baseUrl, model }: Place): Place {
  const address = baseUrl.trim(), typed = suggested(from, model) ? '' : model, there = to.services.find(item => item.baseUrl === address);
  if (address && (there || !from.services.some(item => item.baseUrl === address))) return { baseUrl, model: typed || there?.model || '' };
  const only = to.services.length === 1 ? to.services[0] : undefined;
  return { baseUrl: only?.baseUrl ?? '', model: typed || only?.model || '' };
}
/** A service picked from the list brings its model, unless one was typed. */
export const placeOf = (protocol: ProtocolInfo, service: KnownService, model: string): Place => ({ baseUrl: service.baseUrl, model: model.trim() && !suggested(protocol, model) ? model : service.model ?? '' });
/** Those of some kinds, each kind with its heading's text. */
export const byKind = (rows: readonly ProtocolInfo[], kinds: readonly ModelKind[] = KINDS): { kind: ModelKind; rows: ProtocolInfo[] }[] =>
  kinds.map(kind => ({ kind, rows: rows.filter(row => row.kind === kind) })).filter(group => group.rows.length > 0);
