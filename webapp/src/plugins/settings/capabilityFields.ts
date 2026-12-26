/** What the resource dialog shows and sends for one field: text for the form, the stored value for the service. */
import type { CapabilityFieldSpec, CapabilityItem, CapabilityKind } from '../../xuenessCapabilities';

export const shownFields = (specs: readonly CapabilityFieldSpec[], fields: Record<string, unknown>): CapabilityFieldSpec[] =>
  specs.filter(spec => !spec.when || spec.when.in.includes(String(fields[spec.when.key] ?? '')));

/** One argument per line. A pasted JSON list, as in many instructions, is understood too. */
export function linesOf(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    try { const list: unknown = JSON.parse(trimmed); if (Array.isArray(list) && list.every(item => typeof item === 'string')) return list; } catch { /* it is an argument that starts with a bracket */ }
  }
  return text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}
/** `NAME=value`, one per line; null when a line is no such pair. */
export function pairsOf(text: string): Record<string, string> | null {
  const pairs: Record<string, string> = {};
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/u.exec(line);
    if (!match) return null;
    pairs[match[1]!] = match[2]!.replace(/^(["'])(.*)\1$/u, '$2');
  }
  return pairs;
}

const NETWORK = new Set(['http', 'streamable-http', 'sse']);
/** The stored value as the form shows it. */
export function fieldDraft(kind: CapabilityKind, spec: CapabilityFieldSpec, raw: unknown, initial: CapabilityItem | null): unknown {
  if (spec.kind === 'boolean') return raw === undefined || raw === null ? spec.key === 'enabled' && !initial && kind !== 'plugins' : raw === true;
  if (spec.kind === 'lines') return Array.isArray(raw) ? raw.filter(item => typeof item === 'string').join('\n') : '';
  if (spec.kind === 'pairs') return raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw).map(([name, value]) => `${name}=${String(value)}`).join('\n') : '';
  if (spec.kind === 'json') return raw == null ? '' : JSON.stringify(raw, null, 2);
  if (kind === 'mcp' && spec.key === 'transport') return raw === 'sse' ? 'sse' : NETWORK.has(String(raw)) || raw == null && typeof (initial?.extra?.url) === 'string' ? 'http' : 'stdio';
  if (kind === 'plugins' && spec.key === 'apiVersion' && typeof raw === 'number') return String(raw);
  if (typeof raw === 'string') return raw;
  return spec.kind === 'select' && !initial ? spec.options?.[0]?.value ?? '' : '';
}

/** What is wrong with a field, or null. */
export function fieldProblem(spec: CapabilityFieldSpec, value: unknown): 'json' | 'pairs' | null {
  const text = String(value ?? '');
  if (spec.kind === 'pairs') return pairsOf(text) === null ? 'pairs' : null;
  if (spec.kind !== 'json' || !text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (spec.key === 'capabilities') return Array.isArray(parsed) && parsed.every(item => typeof item === 'string') ? null : 'json';
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.values(parsed).every(item => typeof item === 'string') ? null : 'json';
  } catch { return 'json'; }
}

/** The fields to send: everything that was filled in for a new resource, what changed for an old one. */
export function fieldsToSend(specs: readonly CapabilityFieldSpec[], fields: Record<string, unknown>, before: Record<string, unknown> | null, id: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const spec of shownFields(specs, fields)) {
    const value = fields[spec.key], text = String(value ?? '');
    if (spec.kind === 'boolean') { payload[spec.key] = value === true; continue; } // an untouched box is still a statement
    if (before ? value === before[spec.key] : !text.trim() && !spec.required && spec.key !== 'name') continue;
    if (spec.kind === 'lines') payload[spec.key] = linesOf(text);
    else if (spec.kind === 'pairs') payload[spec.key] = pairsOf(text) ?? {};
    else if (spec.kind === 'json') payload[spec.key] = text.trim() ? JSON.parse(text) : spec.key === 'capabilities' ? [] : {};
    else payload[spec.key] = !before && spec.key === 'name' && !text.trim() ? id : value;
  }
  return payload;
}
