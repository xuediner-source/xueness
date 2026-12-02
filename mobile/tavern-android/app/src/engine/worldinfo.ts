import { sha256U32BESync } from "./hash.ts";
import type { BookEntry, WorldInfoSettings } from "./types.ts";

export interface SourcedEntry {
  entry: BookEntry;
  source: string;
  protectedSource?: boolean;
}

export interface Activated {
  entry: BookEntry;
  source: string;
  protectedSource?: boolean;
  reason: "constant" | "key" | "recursion";
  key: string;
}

export interface Activation {
  before: Activated[];
  after: Activated[];
  atDepth: Activated[];
  dropped: number;
  droppedNames: string[];
}

const MAX_REGEX_SOURCE = 300;
const HARD_PROTECTED_CAP = 24_000;
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function keyMatcher(key: string, caseSensitive: boolean, wholeWords: boolean): ((text: string) => boolean) | null {
  const trimmed = key.trim();
  if (!trimmed) return null;
  const pattern = /^\/(.+)\/([imsu]*)$/.exec(trimmed);
  if (pattern) {
    if (pattern[1]!.length > MAX_REGEX_SOURCE) return null;
    try {
      const regex = new RegExp(pattern[1]!, pattern[2]!.replace(/[gy]/g, ""));
      return (text) => regex.test(text);
    } catch {
      return null;
    }
  }
  const flags = caseSensitive ? "u" : "iu";
  if (wholeWords && /[\p{L}\p{N}_]/u.test(trimmed) && !/\s/.test(trimmed) && /^[\x00-\x7f]+$/.test(trimmed)) {
    const regex = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escapeRegex(trimmed)}(?:$|[^\\p{L}\\p{N}_])`, flags);
    return (text) => regex.test(text);
  }
  if (caseSensitive) return (text) => text.includes(trimmed);
  const lowered = trimmed.toLowerCase();
  return (text) => text.toLowerCase().includes(lowered);
}

function firstMatch(keys: readonly string[], text: string, caseSensitive: boolean, wholeWords: boolean): string | null {
  for (const key of keys) {
    const match = keyMatcher(key, caseSensitive, wholeWords);
    if (match?.(text)) return key;
  }
  return null;
}

function secondaryAllows(entry: BookEntry, text: string, caseSensitive: boolean, wholeWords: boolean): boolean {
  const keys = entry.secondary.filter((key) => key.trim());
  if (!keys.length) return true;
  const hits = keys.map((key) => keyMatcher(key, caseSensitive, wholeWords)?.(text) === true);
  switch (entry.selectiveLogic ?? "and_any") {
    case "and_all":
      return hits.every(Boolean);
    case "not_any":
      return !hits.some(Boolean);
    case "not_all":
      return !hits.every(Boolean);
    default:
      return hits.some(Boolean);
  }
}

function roll(seed: string, index: number): number {
  return sha256U32BESync(`${seed}\u0000${index}`) % 100;
}

function labelOf(entry: BookEntry): string {
  return entry.comment || entry.keys[0] || entry.content.slice(0, 40);
}

export function activateWorldInfo(
  entries: readonly SourcedEntry[],
  scanInput: string | readonly string[],
  settings: WorldInfoSettings,
  seed: string
): Activation {
  const baseMessages = typeof scanInput === "string" ? [scanInput] : scanInput;
  const active = new Map<number, Activated>();
  const passes = settings.recursive ? 1 + settings.maxRecursion : 1;
  const recursiveChunks: string[] = [];

  entries.forEach(({ entry, source, protectedSource }, index) => {
    if (entry.enabled && entry.constant && entry.content.trim()) {
      active.set(index, { entry, source, protectedSource, reason: "constant", key: "" });
    }
  });

  const textCache = new Map<number, string>();
  const scanTextFor = (entryScanDepth?: number): string => {
    const depth = entryScanDepth && entryScanDepth > 0 ? Math.min(entryScanDepth, baseMessages.length) : baseMessages.length;
    const cached = textCache.get(depth);
    if (cached !== undefined) return cached;
    const baseSlice = depth > 0 ? baseMessages.slice(-depth).join("\n") : "";
    const full = recursiveChunks.length ? `${baseSlice}\n${recursiveChunks.join("\n")}` : baseSlice;
    textCache.set(depth, full);
    return full;
  };

  for (let pass = 0; pass < passes; pass += 1) {
    textCache.clear();
    const found: number[] = [];
    entries.forEach(({ entry, source, protectedSource }, index) => {
      if (active.has(index) || !entry.enabled || !entry.content.trim()) return;
      const text = scanTextFor(entry.scanDepth);
      const caseSensitive = entry.caseSensitive ?? settings.caseSensitive;
      const whole = entry.matchWholeWords ?? settings.matchWholeWords;
      const key = firstMatch(entry.keys, text, caseSensitive, whole);
      if (key === null || !secondaryAllows(entry, text, caseSensitive, whole)) return;
      if ((entry.probability ?? 100) < 100 && roll(seed, index) >= entry.probability!) return;
      active.set(index, { entry, source, protectedSource, reason: pass === 0 ? "key" : "recursion", key });
      found.push(index);
    });
    if (!found.length || pass + 1 >= passes) break;
    const added = found
      .map((index) => entries[index]!.entry)
      .filter((entry) => !entry.preventRecursion)
      .map((entry) => entry.content);
    if (!added.length) break;
    recursiveChunks.push(...added);
  }

  const prioritySort = (a: Activated, b: Activated) =>
    Number(b.reason === "constant") - Number(a.reason === "constant") || b.entry.order - a.entry.order;

  const builtInItems = [...active.values()].filter((item) => item.protectedSource === true).sort(prioritySort);
  const bypassItems = [...active.values()].filter((item) => item.protectedSource !== true && item.entry.ignoreBudget === true).sort(prioritySort);
  const externalItems = [...active.values()].filter((item) => item.protectedSource !== true && item.entry.ignoreBudget !== true).sort(prioritySort);

  const kept: Activated[] = [];
  const droppedItems: Activated[] = [];

  let builtInUsed = 0;
  const builtInCap = Math.max(settings.budgetChars, HARD_PROTECTED_CAP);
  for (const item of builtInItems) {
    if (builtInUsed + item.entry.content.length > builtInCap) {
      droppedItems.push(item);
      continue;
    }
    kept.push(item);
    builtInUsed += item.entry.content.length;
  }

  let bypassUsed = 0;
  for (const item of bypassItems) {
    if (bypassUsed + item.entry.content.length > HARD_PROTECTED_CAP) {
      droppedItems.push(item);
      continue;
    }
    kept.push(item);
    bypassUsed += item.entry.content.length;
  }

  let externalUsed = 0;
  for (const item of externalItems) {
    if (externalUsed + item.entry.content.length > settings.budgetChars) {
      droppedItems.push(item);
      continue;
    }
    kept.push(item);
    externalUsed += item.entry.content.length;
  }

  kept.sort((a, b) => a.entry.order - b.entry.order);
  return {
    before: kept.filter((item) => (item.entry.position ?? "before") === "before"),
    after: kept.filter((item) => item.entry.position === "after"),
    atDepth: kept.filter((item) => item.entry.position === "at_depth"),
    dropped: droppedItems.length,
    droppedNames: droppedItems.map((item) => labelOf(item.entry)),
  };
}
