/**
 * Mobile Tavern API client, session branching/model/export wrappers, and localStorage prefs.
 * All requests target the desktop's `/api/tavern` and `/api/sessions` plugin endpoints.
 */
import { createSessionCommandId } from "../../sessions/commandReceipt";
import { requestGet, requestMutation, requestPost, sessionPath } from "../../sessions/sessionHttp";
import type { ForkBoundaryList, ForkSessionResponse, WorkbenchSession } from "../../sessions/workbenchTypes";

export {
  buildCharacterJson,
  buildCharacterPng,
  buildPersonaJson,
  buildPresetJson,
  buildTranscriptJsonl,
  buildTranscriptMarkdown,
  buildWorldbookJson,
  exportStoryTranscript,
  parsePersonaImportJson,
  readCharacterCardFile,
  type StoryExportFormat,
  type TranscriptExportData,
  type TranscriptMessage,
} from "./mobileTavernExport";
import { parsePersonaImportJson } from "./mobileTavernExport";

export type TavernSectionId =
  | "main" | "persona" | "description" | "personality" | "scenario" | "worldBefore" | "examples" | "worldAfter";

export type TavernCharacterRow = {
  id: string; name: string; creator: string; tags: string[]; spec: string; description: string;
  scenario?: string; greetings?: string[]; bookEntries?: number;
  avatar: string | null; playthroughs: number; importedAt: string; favorite?: boolean;
  updatedAt?: string; lastPlayedAt?: string | null;
};

export type TavernBookEntry = {
  keys: string[]; secondary: string[]; content: string; constant: boolean; enabled: boolean; order: number; comment: string;
  selectiveLogic?: "and_any" | "not_all" | "not_any" | "and_all";
  position?: "before" | "after" | "at_depth";
  depth?: number; role?: "system" | "user" | "assistant"; scanDepth?: number; ignoreBudget?: boolean;
  probability?: number; caseSensitive?: boolean | null; matchWholeWords?: boolean | null; preventRecursion?: boolean;
};

export type TavernCharacter = {
  id: string; name: string; description: string; personality: string; scenario: string; firstMessage: string;
  alternateGreetings: string[]; exampleMessages: string; systemPrompt: string; postHistoryInstructions: string;
  creator: string; creatorNotes: string; tags: string[]; spec: string; book: TavernBookEntry[]; avatar?: string;
};

export type TavernBookRow = {
  id: string; name: string; description: string; entries: number; constant: number; disabled: number; fileName: string;
};

export type TavernWorldBook = { id: string; name: string; description: string; entries: TavernBookEntry[] };

export type TavernReasoningEffort = "none" | "minimal" | "low" | "medium" | "high";

export type TavernPresetSampling = {
  temperature?: number | null;
  topP?: number | null;
  maxOutputTokens?: number | null;
  reasoningEffort?: TavernReasoningEffort | null;
};

export type TavernPreset = {
  id: string; name: string; builtin?: boolean; mainPrompt: string;
  sections: { id: TavernSectionId; enabled: boolean }[];
  preferCardSystemPrompt: boolean; postHistory: string; preferCardPostHistory: boolean;
  authorNote: { text: string; depth: number };
  worldInfo: {
    scanDepth: number; budgetChars: number; recursive: boolean; maxRecursion: number;
    caseSensitive: boolean; matchWholeWords: boolean; includeCharacterBook: boolean;
  };
  sampling?: TavernPresetSampling;
  greetingInHistory: boolean; noTools: boolean; sceneState: boolean; suggestions: boolean; continuity: boolean;
  structuredThinking?: boolean; epistemicFog?: boolean; updatedAt: string;
};

export type TavernPersona = {
  id: string; name: string; description: string; updatedAt?: string; avatar?: string; characterIds?: string[];
};

export type TavernPlaythrough = {
  id: string; title: string; characterId: string; greeting: number; presetId: string; presetIds?: string[];
  personaId: string | null; worldbooks: string[]; sessionId: string | null;
  createdAt: string; lastUsedAt: string; modelId?: string;
};

export type TavernLibrary = {
  characters: TavernCharacterRow[];
  worldbooks: TavernBookRow[];
  presets: TavernPreset[];
  personas: TavernPersona[];
  settings: { activePresetId: string; activePresetIds?: string[]; activePersonaId: string | null; globalWorldbooks: string[]; defaultModelId?: string };
  playthroughs: TavernPlaythrough[];
};

export type TavernFailure = { ok: false; error: { code: string; message: string } };
export type TavernChanged = { ok: true; itemId?: string; ignored?: string[]; playthrough?: TavernPlaythrough } & TavernLibrary;

export type TavernMemoryKind = "event" | "relation" | "promise" | "item" | "fact";
export type TavernMemoryMode = "auto" | "manual" | "off";
export type TavernMemoryEntry = { id: string; kind: TavernMemoryKind; text: string; turn: number; source: "auto" | "user" };
export type TavernStoryMemory = {
  id: string; mode: TavernMemoryMode; interval: number; entries: TavernMemoryEntry[];
  coveredTurns: number; updatedAt: string | null; lastError: string | null;
};

export type TavernPromptPreview = {
  ok: true; system: string; sections: { id: string; title: string; text: string }[];
  greeting: string; postHistory: string; reminder?: string; systemChars: number;
  authorNote: { text: string; depth: number } | null; droppedEntries: number;
  activated: { name: string; source: string; reason: string; key: string; position: string }[];
};

export type SessionModelInfo = {
  id: string;
  model_selection: { provider_id?: string | null; model?: string | null; reasoning_effort?: string | null };
  levels: string[];
  runtime_profile: string | null;
  default?: { providerId?: string; model?: string; reasoningEffort?: string | null } | null;
};

export type SessionLineageRow = {
  commandId: string;
  intent: "fork" | "edit_retry" | "rewind";
  parentId: string;
  time: string;
  childSessionId?: string;
  boundaryTurn?: number;
};

export type PortableSessionPayload = {
  format: "xueness-session-portable";
  version: 1;
  task: string;
  title: string;
  messages: { role: "user" | "assistant"; content: string }[];
};

export type TavernReaderPrefs = {
  fontSize: 13 | 15 | 17 | 19;
  lineHeight: 1.5 | 1.75 | 1.95;
  backdropOpacity: 0 | 0.25 | 0.5 | 0.75;
  backdropBlur: boolean;
  showReasoning: boolean;
};

const API = "/api/tavern";
const READER_STORAGE = "xn-phone-tavern-reader";
const PHRASES_STORAGE = "xn-phone-tavern-quick-phrases";
const MAX_AVATAR_CACHE = 48;
const avatarCache = new Map<string, Promise<string | null>>();

export const DEFAULT_READER_PREFS: TavernReaderPrefs = {
  fontSize: 15,
  lineHeight: 1.75,
  backdropOpacity: 0.25,
  backdropBlur: true,
  showReasoning: false,
};

export const DEFAULT_QUICK_PHRASES: readonly string[] = [
  "*微微点头*",
  "*沉默片刻*",
  "（推进时间）",
];

export const isTavernFailure = (value: unknown): value is TavernFailure =>
  Boolean(value && typeof value === "object" && (value as TavernFailure).ok === false);

/** Fetch a Tavern avatar data URL with a bounded LRU cache; never caches failures. */
export function loadTavernAvatar(url: string | null | undefined): Promise<string | null> {
  if (!url) return Promise.resolve(null);
  const existing = avatarCache.get(url);
  if (existing) {
    avatarCache.delete(url);
    avatarCache.set(url, existing);
    return existing;
  }
  const request = fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(res => (res.ok ? res.json() as Promise<{ avatar?: unknown }> : null))
    .then(body => (typeof body?.avatar === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(body.avatar) ? body.avatar : null))
    .catch(() => null)
    .then(value => {
      if (value === null && avatarCache.get(url) === request) avatarCache.delete(url);
      return value;
    });
  avatarCache.set(url, request);
  while (avatarCache.size > MAX_AVATAR_CACHE) {
    const oldest = avatarCache.keys().next().value;
    if (oldest === undefined) break;
    avatarCache.delete(oldest);
  }
  return request;
}

export const loadTavernLibrary = (signal?: AbortSignal): Promise<TavernLibrary> =>
  requestGet<TavernLibrary>(API, signal);

export const loadTavernCharacter = (id: string, signal?: AbortSignal): Promise<{ ok: true; item: TavernCharacter } | TavernFailure> =>
  requestGet<{ ok: true; item: TavernCharacter } | TavernFailure>(`${API}/characters/${encodeURIComponent(id)}`, signal);

export const loadTavernWorldbook = (id: string, signal?: AbortSignal): Promise<{ ok: true; item: TavernWorldBook } | TavernFailure> =>
  requestGet<{ ok: true; item: TavernWorldBook } | TavernFailure>(`${API}/worldbooks/${encodeURIComponent(id)}`, signal);

export const importTavernCharacter = (card: string, fileName: string, avatar?: string): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/characters`, { card, fileName, ...(avatar ? { avatar } : {}) });

export const importTavernWorldbook = (book: string, fileName: string): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/worldbooks`, { book, fileName });

/** Import either a SillyTavern chat-completion preset (`prompts` array) or a native Xueness Tavern preset JSON. */
export async function importTavernPresetFile(json: string, name: string): Promise<TavernChanged | TavernFailure> {
  try {
    const parsed = JSON.parse(json.replace(/^\uFEFF/, "")) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !Array.isArray(parsed.prompts) && typeof parsed.mainPrompt === "string") {
      return requestPost<TavernChanged | TavernFailure>(`${API}/presets`, {
        preset: { ...parsed, id: undefined, builtin: undefined, name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : name },
      });
    }
  } catch { /* fall through so the server returns its structured invalid_json error */ }
  return requestPost<TavernChanged | TavernFailure>(`${API}/presets/import`, { json, name });
}

export const loadTavernMemory = (sid: string, signal?: AbortSignal): Promise<{ ok: true; memory: TavernStoryMemory } | TavernFailure> =>
  requestGet<{ ok: true; memory: TavernStoryMemory } | TavernFailure>(`${API}/memory/${encodeURIComponent(sid)}`, signal);

export const saveTavernMemory = (
  sid: string,
  patch: { mode?: TavernMemoryMode; interval?: number; entries?: (Omit<TavernMemoryEntry, "id"> & { id?: string })[]; rebuild?: boolean },
): Promise<{ ok: true; memory: TavernStoryMemory } | TavernFailure> =>
  requestPost<{ ok: true; memory: TavernStoryMemory } | TavernFailure>(`${API}/memory/${encodeURIComponent(sid)}`, patch);

export const updateTavernPlaythrough = (
  ptId: string,
  patch: { title?: string; presetId?: string; presetIds?: string[]; personaId?: string | null; worldbooks?: string[]; greeting?: number; modelId?: string | null },
): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/playthroughs/${encodeURIComponent(ptId)}`, patch);

export const startTavernPlaythrough = (input: {
  characterId: string; greeting: number; presetId?: string; presetIds?: string[];
  personaId: string | null; worldbooks: string[]; modelId?: string | null; title?: string;
}): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/playthroughs`, input);

export const removeTavernItem = (
  kind: "characters" | "worldbooks" | "presets" | "personas" | "playthroughs",
  id: string,
): Promise<TavernChanged | TavernFailure> =>
  requestMutation<TavernChanged | TavernFailure>("DELETE", `${API}/${kind}/${encodeURIComponent(id)}`, {});

export const saveTavernPreset = (preset: Partial<TavernPreset>): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/presets`, { preset });

export const saveTavernPersona = (persona: Partial<TavernPersona>): Promise<TavernChanged | TavernFailure> =>
  requestPost<TavernChanged | TavernFailure>(`${API}/personas`, { persona });

/** Parse a persona JSON file (native or SillyTavern backup) and save every persona into the library. */
export async function importTavernPersonaFile(json: string): Promise<{ ok: true; added: number; library: TavernChanged } | TavernFailure> {
  const drafts = parsePersonaImportJson(json);
  let last: TavernChanged | null = null;
  let added = 0;
  for (const draft of drafts) {
    const res = await saveTavernPersona(draft);
    if (isTavernFailure(res)) return res;
    last = res;
    added += 1;
  }
  return { ok: true, added, library: last! };
}

export const previewTavernPrompt = (input: {
  characterId: string; greeting: number; presetId?: string; presetIds?: string[];
  personaId: string | null; worldbooks: string[]; sample?: string;
}): Promise<TavernPromptPreview | TavernFailure> =>
  requestPost<TavernPromptPreview | TavernFailure>(`${API}/preview`, input);

export const loadSessionModel = (sid: string, signal?: AbortSignal): Promise<SessionModelInfo> =>
  requestGet<SessionModelInfo>(sessionPath(sid, "/model"), signal);

export const loadSessionForkBoundaries = (sid: string, signal?: AbortSignal): Promise<ForkBoundaryList> =>
  requestGet<ForkBoundaryList>(sessionPath(sid, "/fork-boundaries"), signal);

/** Fork a session at a closed boundary with a canonical `commandId` so LineageSidecar records the branch. */
export const forkTavernSession = (
  sid: string,
  boundary: string,
  revision: string,
  title?: string,
): Promise<ForkSessionResponse> => {
  const cleanTitle = title?.trim();
  return requestPost<ForkSessionResponse>(sessionPath(sid, "/fork"), {
    boundary,
    revision,
    commandId: createSessionCommandId(),
    ...(cleanTitle ? { title: cleanTitle } : {}),
  });
};

export const loadSessionLineage = (sid: string, signal?: AbortSignal): Promise<{ id: string; lineage: SessionLineageRow[] }> =>
  requestGet<{ id: string; lineage: SessionLineageRow[] }>(sessionPath(sid, "/lineage"), signal);

export const exportSessionPortable = (sid: string, signal?: AbortSignal): Promise<{ portableSession: PortableSessionPayload }> =>
  requestGet<{ portableSession: PortableSessionPayload }>(sessionPath(sid, "/export"), signal);

/** Resolve the Tavern playthrough owning a session, walking `forkParent` ancestors for nested forks. */
export async function resolvePlaythroughForSession(
  session: Pick<WorkbenchSession, "id" | "forkParent">,
  playthroughs: readonly TavernPlaythrough[],
  signal?: AbortSignal,
): Promise<TavernPlaythrough | null> {
  const bySession = new Map<string, TavernPlaythrough>();
  for (const pt of playthroughs) if (pt.sessionId) bySession.set(pt.sessionId, pt);
  const direct = bySession.get(session.id);
  if (direct) return direct;
  let parentId = session.forkParent?.sourceId ?? null;
  const visited = new Set<string>([session.id]);
  let hops = 0;
  while (parentId && !visited.has(parentId) && hops < 8) {
    const matched = bySession.get(parentId);
    if (matched) return matched;
    visited.add(parentId);
    hops += 1;
    try {
      const parent = await requestGet<{ forkParent?: { sourceId?: string } | null }>(sessionPath(parentId), signal);
      parentId = parent?.forkParent?.sourceId ?? null;
    } catch { break; }
  }
  return null;
}

export function readTavernReaderPrefs(): TavernReaderPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(READER_STORAGE) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_READER_PREFS };
    const r = raw as Record<string, unknown>;
    const fontSize = r.fontSize === 13 || r.fontSize === 15 || r.fontSize === 17 || r.fontSize === 19 ? r.fontSize : DEFAULT_READER_PREFS.fontSize;
    const lineHeight = r.lineHeight === 1.5 || r.lineHeight === 1.75 || r.lineHeight === 1.95 ? r.lineHeight : DEFAULT_READER_PREFS.lineHeight;
    const backdropOpacity = r.backdropOpacity === 0 || r.backdropOpacity === 0.25 || r.backdropOpacity === 0.5 || r.backdropOpacity === 0.75 ? r.backdropOpacity : DEFAULT_READER_PREFS.backdropOpacity;
    return {
      fontSize,
      lineHeight,
      backdropOpacity,
      backdropBlur: typeof r.backdropBlur === "boolean" ? r.backdropBlur : DEFAULT_READER_PREFS.backdropBlur,
      showReasoning: typeof r.showReasoning === "boolean" ? r.showReasoning : DEFAULT_READER_PREFS.showReasoning,
    };
  } catch {
    return { ...DEFAULT_READER_PREFS };
  }
}

export function saveTavernReaderPrefs(prefs: TavernReaderPrefs): void {
  try { localStorage.setItem(READER_STORAGE, JSON.stringify(prefs)); } catch { /* private mode */ }
}

export function readTavernQuickPhrases(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PHRASES_STORAGE) ?? "null");
    if (!Array.isArray(raw)) return [...DEFAULT_QUICK_PHRASES];
    return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 20);
  } catch {
    return [...DEFAULT_QUICK_PHRASES];
  }
}

export function saveTavernQuickPhrases(phrases: readonly string[]): void {
  try { localStorage.setItem(PHRASES_STORAGE, JSON.stringify(phrases.slice(0, 20))); } catch { /* private mode */ }
}
