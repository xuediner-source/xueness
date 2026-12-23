import { useSyncExternalStore } from 'react';
export type Locale = 'zh' | 'en';
export type TranslationCatalog = Readonly<Record<string, string>>;
export type TranslationInstaller = (target: Record<string, string>) => void;
export type TranslationPayload =
  | TranslationCatalog
  | TranslationInstaller
  | { default: TranslationCatalog | TranslationInstaller }
  | { installEnglish: TranslationInstaller };
export type TranslationLoader = () => Promise<TranslationPayload>;

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
let locale: Locale = 'zh';
try { if (typeof localStorage !== 'undefined' && localStorage.getItem('xueness.language') === 'en') locale = 'en'; } catch { /* Private browsing. */ }
export const messages: Record<string, string> = {};
const registeredEnglish: Record<string, string> = {};
let hasRegisteredEnglish = false;
const localeLoaders = new Map<string, TranslationLoader>();
const loadedSlices = new Set<string>();
const inflightSlices = new Map<string, Promise<void>>();
let englishLoaded = false;
let englishLoad: Promise<void> | undefined;
let requestedLocale = locale;
let translationVersion = 0;
/** Arrives with the English texts: puts what stands behind a one in the singular. */
let fitCounts: ((template: string, values: readonly unknown[]) => string) | undefined;

function notifyListeners(): void {
  listeners.forEach(fn => fn());
}

function collectPayload(payload: TranslationPayload): TranslationCatalog {
  if (typeof payload === 'function') {
    const scratch: Record<string, string> = {};
    payload(scratch);
    return scratch;
  }
  if (typeof payload === 'object' && payload !== null) {
    const candidate = payload as { default?: unknown; installEnglish?: unknown };
    if (typeof candidate.installEnglish === 'function') {
      const scratch: Record<string, string> = {};
      (candidate.installEnglish as TranslationInstaller)(scratch);
      return scratch;
    }
    if (typeof candidate.default === 'function') {
      const scratch: Record<string, string> = {};
      (candidate.default as TranslationInstaller)(scratch);
      return scratch;
    }
    if (typeof candidate.default === 'object' && candidate.default !== null) {
      return candidate.default as TranslationCatalog;
    }
  }
  return payload as TranslationCatalog;
}

function applyRegisteredEntries(entries: TranslationCatalog): boolean {
  let changed = false;
  for (const [key, value] of Object.entries(entries)) {
    hasRegisteredEnglish = true;
    registeredEnglish[key] = value;
    if (messages[key] !== value) {
      messages[key] = value;
      changed = true;
    }
  }
  return changed;
}

function loadRegisteredSlice(id: string, loader: TranslationLoader): Promise<void> {
  if (loadedSlices.has(id)) return Promise.resolve();
  const existing = inflightSlices.get(id);
  if (existing) return existing;
  const task = loader().then(payload => {
    loadedSlices.add(id);
    inflightSlices.delete(id);
    if (applyRegisteredEntries(collectPayload(payload)) && locale === 'en') {
      translationVersion += 1;
      notifyListeners();
    }
  }).catch(error => {
    inflightSlices.delete(id);
    throw error;
  });
  inflightSlices.set(id, task);
  return task;
}

/** Register incremental plugin translations without marking the base pack loaded. */
export function registerTranslations(entries: TranslationCatalog, targetLocale: Locale = 'en'): void {
  if (targetLocale !== 'en') return;
  if (applyRegisteredEntries(entries) && locale === 'en') {
    translationVersion += 1;
    notifyListeners();
  }
}

/** Register a lazy locale slice so plugins can keep translations out of the startup chunk. */
export function registerLocaleLoader(id: string, loader: TranslationLoader, targetLocale: Locale = 'en'): void {
  if (targetLocale !== 'en' || localeLoaders.has(id)) return;
  localeLoaders.set(id, loader);
  if (englishLoaded || requestedLocale === 'en') {
    void loadRegisteredSlice(id, loader).catch(console.error);
  }
}

export function installTranslations(install: TranslationInstaller): void {
  install(messages);
  if (hasRegisteredEnglish) Object.assign(messages, registeredEnglish);
  englishLoaded = true;
}

function loadBaseEnglish(): Promise<void> {
  if (englishLoaded) return Promise.resolve();
  return englishLoad ??= import('./i18n.en').then(({ installEnglish, fitCounts: fit }) => {
    fitCounts = fit;
    installTranslations(installEnglish);
  }).catch(error => { englishLoad = undefined; throw error; });
}

export function loadEnglish(): Promise<void> {
  const base = loadBaseEnglish();
  if (localeLoaders.size === 0) return base;
  const slices = [...localeLoaders.entries()]
    .filter(([id]) => !loadedSlices.has(id))
    .map(([id, loader]) => loadRegisteredSlice(id, loader));
  return slices.length === 0 ? base : Promise.all([base, ...slices]).then(() => undefined);
}

/** Keep the stored preference when a cached English chunk is temporarily unavailable. */
export async function loadStartupLocale(): Promise<void> {
  if (locale !== 'en') return;
  try { await loadEnglish(); }
  catch {
    locale = 'zh';
    document.documentElement.lang = 'zh-CN';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'English unavailable · Retry / 重试加载英文';
    retry.className = 'xn-language-retry';
    retry.onclick = () => location.reload();
    const remove = () => { if (locale === 'en' || requestedLocale === 'zh') { retry.remove(); listeners.delete(remove); } };
    listeners.add(remove);
    document.body.appendChild(retry);
  }
}

export function getLocale(): Locale { return locale; }
function getTranslationVersion(): number { return translationVersion; }
function applyLocale(value: Locale): void {
  locale = value;
  try { localStorage.setItem('xueness.language', value); } catch { /* In-memory preference still works. */ }
  if (typeof document !== 'undefined') document.documentElement.lang = value === 'zh' ? 'zh-CN' : 'en';
  notifyListeners();
}
export function setLocale(value: Locale): void {
  requestedLocale = value;
  if (value === 'en' && (!englishLoaded || loadedSlices.size < localeLoaders.size)) {
    void loadEnglish().then(() => { if (requestedLocale === 'en') applyLocale('en'); }).catch(console.error);
    return;
  }
  applyLocale(value);
}
export function useLocale(): Locale {
  useSyncExternalStore(subscribe, getTranslationVersion, () => 0);
  return useSyncExternalStore(subscribe, getLocale, () => 'zh' as Locale);
}
const DATE_PARTS = {
  full: { dateStyle: 'medium', timeStyle: 'short' },
  date: { dateStyle: 'medium' },
  time: { timeStyle: 'medium' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
/** A date in the interface language; the browser's own language may differ. Empty for an invalid date. */
export function dateText(value: number | string | Date, parts: keyof typeof DATE_PARTS = 'full'): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', DATE_PARTS[parts]).format(date);
}
export function t(text: string, context?: string): string {
  if (locale !== 'en') return text;
  const key = text.trim();
  return (context ? messages[`${context}\u0004${key}`] : undefined) ?? messages[key] ?? text;
}
export function tf(text: string, values: unknown[]): string {
  const template = locale === 'en' && fitCounts ? fitCounts(t(text), values) : t(text);
  return template.replace(/\{(\d+)\}/g, (placeholder, n) => Number(n) < values.length ? String(values[Number(n)]) : placeholder);
}
