import { createHash } from 'node:crypto';
import { isDict } from '@xueness/contracts';
import { estimateTextTokens } from './upstream-estimate.ts';
import type { Category, ContextItem, RequestRecord, Row } from './types.ts';

export const CATEGORIES: Category[] = ['system', 'tools', 'user', 'injected', 'assistant', 'reasoning', 'tool'];
export const REQUEST_LIMIT = 160;
type StoredItem = Omit<ContextItem, 'text'>;
const INJECTED_INPUT_KINDS = new Set(['background_notice', 'guide', 'host_guidance', 'goal_continuation']);
const lastCaptured = new WeakMap<Row, { step: number; items: StoredItem[] }>();

export function isInjectedMessage(message: Row): boolean {
  if (message._injected === true) return true;
  if (typeof message._meta_source === 'string' && message._meta_source.length > 0) return true;
  if (typeof message._input_kind === 'string' && INJECTED_INPUT_KINDS.has(message._input_kind)) return true;
  if (typeof message._context_source === 'string' && message._context_source.length > 0) return true;
  return false;
}
export function composition(): Record<Category, number> { return Object.fromEntries(CATEGORIES.map(key => [key, 0])) as Record<Category, number>; }
function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(isDict).map(block => typeof block.text === 'string' ? block.text : `[${String(block.type ?? 'attachment')}]`).join('\n');
}
export function contextItems(messages: readonly unknown[], tools: readonly unknown[] = []): ContextItem[] {
  const rows: ContextItem[] = [];
  const add = (category: Category, label: string, text: string) => {
    if (!text) return;
    const id = createHash('sha256').update(category).update('\0').update(text).digest('hex');
    rows.push({ id, category, label, tokens: estimateTextTokens(text), characters: text.length, text: text.slice(0, 12000), truncated: text.length > 12000 });
  };
  for (const [index, message] of messages.entries()) {
    if (!isDict(message)) continue;
    const role = String(message.role), injected = isInjectedMessage(message);
    const category: Category = role === 'system' ? 'system' : role === 'tool' ? 'tool' : role === 'assistant' ? 'assistant' : injected ? 'injected' : 'user';
    add(category, `${index + 1} · ${role}`, textContent(message.content));
    if (typeof message.reasoning_content === 'string') add('reasoning', `${index + 1} · reasoning`, message.reasoning_content);
    if (Array.isArray(message.tool_calls)) for (const call of message.tool_calls.filter(isDict)) {
      const fn = isDict(call.function) ? call.function : {};
      add('assistant', String(fn.name ?? 'tool call'), String(fn.arguments ?? ''));
    }
  }
  for (const tool of tools.filter(isDict)) {
    const fn = isDict(tool.function) ? tool.function : tool;
    add('tools', String(fn.name ?? 'tool schema'), JSON.stringify(tool));
  }
  return rows;
}
export function summarizeItems(items: readonly ContextItem[]) {
  const values = composition(); for (const item of items) values[item.category] += item.tokens;
  return { composition: values, estimatedTokens: Object.values(values).reduce((sum, n) => sum + n, 0) };
}
function sameStoredItem(a: StoredItem, b: StoredItem): boolean {
  return a.id === b.id && a.category === b.category && a.label === b.label
    && a.tokens === b.tokens && a.characters === b.characters && a.truncated === b.truncated;
}
function encodeStoredRecord(base: { step: number; items: StoredItem[] } | null, meta: Omit<RequestRecord, 'items'>, items: StoredItem[]): Row {
  if (base && base.items.length > 0) {
    let prefix = 0;
    const maxPrefix = Math.min(base.items.length, items.length);
    while (prefix < maxPrefix && sameStoredItem(base.items[prefix]!, items[prefix]!)) prefix++;
    let suffix = 0;
    const maxSuffix = Math.min(base.items.length - prefix, items.length - prefix);
    while (suffix < maxSuffix && sameStoredItem(base.items[base.items.length - 1 - suffix]!, items[items.length - 1 - suffix]!)) suffix++;
    const added = items.slice(prefix, items.length - suffix);
    if (prefix + suffix > 0 && added.length < items.length) {
      return { ...meta, delta: { baseStep: base.step, prefix, suffix, added } };
    }
  }
  return { ...meta, items };
}
export function hydrateCaptures(raw: unknown): RequestRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: RequestRecord[] = [];
  const byStep = new Map<number, StoredItem[]>();
  for (const entry of raw) {
    if (!isDict(entry)) continue;
    const step = Number(entry.step ?? 0);
    let items: StoredItem[] = [];
    if (Array.isArray(entry.items)) {
      items = entry.items.filter(isDict) as unknown as StoredItem[];
    } else if (isDict(entry.delta)) {
      const base = byStep.get(Number(entry.delta.baseStep)) ?? out.at(-1)?.items ?? [];
      const prefix = Math.max(0, Math.min(base.length, Number(entry.delta.prefix ?? 0)));
      const suffix = Math.max(0, Math.min(base.length - prefix, Number(entry.delta.suffix ?? 0)));
      const added = Array.isArray(entry.delta.added) ? entry.delta.added.filter(isDict) as unknown as StoredItem[] : [];
      items = [...base.slice(0, prefix), ...added, ...(suffix > 0 ? base.slice(base.length - suffix) : [])];
    }
    byStep.set(step, items);
    const { delta: _delta, ...rest } = entry;
    out.push({ ...(rest as unknown as RequestRecord), step, items });
  }
  return out;
}
export function captureRequest(session: Row, messages: readonly unknown[], tools: readonly unknown[], model: string): void {
  const fullItems = contextItems(messages, tools);
  const items: StoredItem[] = fullItems.map(({ text: _text, ...item }) => item);
  const step = Number(session.steps ?? 0) + 1;
  const meta = { step, at: new Date().toISOString(), model, ...summarizeItems(fullItems) };
  const rawEarlier = Array.isArray(session.context_lens_requests) ? session.context_lens_requests.filter(isDict) : [];
  const sameStepIndex = rawEarlier.findIndex(item => item.step === step);
  let earlier = rawEarlier;
  let base: { step: number; items: StoredItem[] } | null = null;
  if (sameStepIndex >= 0 && sameStepIndex < rawEarlier.length - 1) {
    const hydrated = hydrateCaptures(rawEarlier).filter(item => item.step !== step);
    earlier = [];
    let prev: { step: number; items: StoredItem[] } | null = null;
    for (const entry of hydrated) {
      const { items: entryItems, ...entryMeta } = entry;
      earlier.push(encodeStoredRecord(prev, entryMeta, entryItems));
      prev = { step: entry.step, items: entryItems };
    }
    base = prev;
  } else {
    if (sameStepIndex === rawEarlier.length - 1) earlier = rawEarlier.slice(0, -1);
    const prevRecord = earlier.at(-1);
    if (prevRecord) {
      const prevStep = Number(prevRecord.step ?? 0);
      const cached = lastCaptured.get(session);
      if (cached && cached.step === prevStep) base = cached;
      else if (Array.isArray(prevRecord.items)) base = { step: prevStep, items: prevRecord.items.filter(isDict) as unknown as StoredItem[] };
      else {
        const last = hydrateCaptures(earlier).at(-1);
        if (last) base = { step: last.step, items: last.items };
      }
    }
  }
  const next = [...earlier, encodeStoredRecord(base, meta, items)];
  if (next.length > REQUEST_LIMIT) {
    const trimmed = next.slice(-REQUEST_LIMIT);
    if (!Array.isArray(trimmed[0]?.items)) {
      const hydrated = hydrateCaptures(next).slice(-REQUEST_LIMIT);
      if (hydrated[0]) {
        const { delta: _delta, ...headRest } = trimmed[0]!;
        trimmed[0] = { ...headRest, items: hydrated[0].items };
      }
    }
    session.context_lens_requests = trimmed;
  } else {
    session.context_lens_requests = next;
  }
  lastCaptured.set(session, { step, items });
}
