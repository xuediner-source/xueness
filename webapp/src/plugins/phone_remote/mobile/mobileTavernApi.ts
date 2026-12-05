/**
 * Mobile Tavern API client & SillyTavern-compatible import/export builders (character cards PNG/JSON,
 * worldbooks JSON, and presets JSON). All requests target the desktop's `/api/tavern` plugin endpoints.
 */
import { requestGet, requestPost } from "../../sessions/sessionHttp";
import { loadOptionalFrontend } from "../../extensions/optionalFrontend";

export type TavernSectionId =
  | "main" | "persona" | "description" | "personality" | "scenario" | "worldBefore" | "examples" | "worldAfter";

export type TavernCharacterRow = {
  id: string; name: string; creator: string; tags: string[]; spec: string; description: string;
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

export type TavernPreset = {
  id: string; name: string; builtin?: boolean; mainPrompt: string;
  sections: { id: TavernSectionId; enabled: boolean }[];
  preferCardSystemPrompt: boolean; postHistory: string; preferCardPostHistory: boolean;
  authorNote: { text: string; depth: number };
  worldInfo: {
    scanDepth: number; budgetChars: number; recursive: boolean; maxRecursion: number;
    caseSensitive: boolean; matchWholeWords: boolean; includeCharacterBook: boolean;
  };
  sampling?: {
    temperature?: number | null; topP?: number | null; maxOutputTokens?: number | null;
    reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | null;
  };
  greetingInHistory: boolean; noTools: boolean; sceneState: boolean; suggestions: boolean; continuity: boolean;
  structuredThinking?: boolean; epistemicFog?: boolean; updatedAt: string;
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
  personas: { id: string; name: string; description: string; avatar?: string }[];
  settings: { activePresetId: string; activePresetIds?: string[]; activePersonaId: string | null; globalWorldbooks: string[]; defaultModelId?: string };
  playthroughs: TavernPlaythrough[];
};

export type TavernFailure = { ok: false; error: { code: string; message: string } };
export type TavernChanged = { ok: true; itemId?: string; ignored?: string[] } & TavernLibrary;

const API = "/api/tavern";
const LOGIC_INDEX = { and_any: 0, not_all: 1, not_any: 2, and_all: 3 } as const;
const SECTION_TO_ST: Record<TavernSectionId, { identifier: string; name: string; marker?: boolean }> = {
  main: { identifier: "main", name: "Main Prompt" },
  persona: { identifier: "personaDescription", name: "Persona Description", marker: true },
  description: { identifier: "charDescription", name: "Char Description", marker: true },
  personality: { identifier: "charPersonality", name: "Char Personality", marker: true },
  scenario: { identifier: "scenario", name: "Scenario", marker: true },
  worldBefore: { identifier: "worldInfoBefore", name: "World Info (before)", marker: true },
  examples: { identifier: "dialogueExamples", name: "Chat Examples", marker: true },
  worldAfter: { identifier: "worldInfoAfter", name: "World Info (after)", marker: true },
};

export const isTavernFailure = (value: unknown): value is TavernFailure =>
  Boolean(value && typeof value === "object" && (value as TavernFailure).ok === false);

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

function decodeBase64Utf8(raw: string): string {
  const binary = atob(raw.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

/** Fallback PNG `tEXt` chunk parser (`ccv3` / `chara`) if optional-tavern bundle hasn't exported `cardJsonFromPng`. */
function fallbackPngCardJson(bytes: Uint8Array): string | null {
  if (bytes.length < 33 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let foundV2: string | null = null;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    if (offset + 12 + len > bytes.length) break;
    if (type === "tEXt") {
      const chunk = bytes.subarray(offset + 8, offset + 8 + len);
      const sep = chunk.indexOf(0);
      if (sep > 0) {
        const key = new TextDecoder("latin1").decode(chunk.subarray(0, sep)).toLowerCase();
        if (key === "ccv3" || key === "chara") {
          const decoded = decodeBase64Utf8(new TextDecoder("latin1").decode(chunk.subarray(sep + 1)));
          if (key === "ccv3") return decoded;
          foundV2 = decoded;
        }
      }
    }
    if (type === "IEND") break;
    offset += 12 + len;
  }
  return foundV2;
}

async function buildAvatarDataUrl(file: Blob): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = 192;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) { bitmap.close(); return undefined; }
    const scale = Math.max(size / bitmap.width, size / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    ctx.drawImage(bitmap, (size - width) / 2, 0, width, height);
    bitmap.close();
    for (const [type, quality] of [["image/webp", 0.82], ["image/jpeg", 0.8], ["image/jpeg", 0.6]] as const) {
      const url = canvas.toDataURL(type, quality);
      if (url.startsWith(`data:${type}`) && url.length <= 64 * 1024) return url;
    }
  } catch { /* avatar optional */ }
  return undefined;
}

/** Read a `.json` or `.png` SillyTavern character card (using Tavern's full PNG chunk reader when available). */
export async function readCharacterCardFile(file: File): Promise<{ card: string; avatar?: string }> {
  if (file.type !== "image/png" && !/\.png$/i.test(file.name)) return { card: await file.text() };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let card: string | null = null;
  try {
    const mod = await loadOptionalFrontend("tavern");
    if (typeof mod.cardJsonFromPng === "function") {
      card = await (mod.cardJsonFromPng as (data: Uint8Array) => Promise<string | null>)(bytes);
    }
  } catch { /* fallback below */ }
  if (card === null) card = fallbackPngCardJson(bytes);
  if (card === null) throw Object.assign(new Error("no_card_in_png"), { code: "no_card_in_png" });
  return { card, avatar: await buildAvatarDataUrl(file) };
}

function entryExtensions(entry: TavernBookEntry): Record<string, unknown> {
  return {
    selectiveLogic: LOGIC_INDEX[entry.selectiveLogic ?? "and_any"],
    position: entry.position === "at_depth" ? 4 : entry.position === "after" ? 1 : 0,
    ...(entry.position === "at_depth" ? { depth: entry.depth ?? 4, role: entry.role === "user" ? 1 : entry.role === "assistant" ? 2 : 0 } : {}),
    ...(entry.scanDepth != null ? { scanDepth: entry.scanDepth } : {}),
    ...(entry.ignoreBudget === true ? { ignoreBudget: true } : {}),
    probability: entry.probability ?? 100,
    useProbability: entry.probability !== undefined,
    ...(entry.caseSensitive != null ? { case_sensitive: entry.caseSensitive } : {}),
    ...(entry.matchWholeWords != null ? { match_whole_words: entry.matchWholeWords } : {}),
    prevent_recursion: entry.preventRecursion === true,
  };
}

/** Build a SillyTavern V2 (`chara_card_v2`) character card JSON string. */
export function buildCharacterJson(character: TavernCharacter): string {
  const data = {
    name: character.name, description: character.description, personality: character.personality, scenario: character.scenario,
    first_mes: character.firstMessage, mes_example: character.exampleMessages, creator_notes: character.creatorNotes,
    system_prompt: character.systemPrompt, post_history_instructions: character.postHistoryInstructions,
    alternate_greetings: character.alternateGreetings, tags: character.tags, creator: character.creator,
    character_version: "", extensions: {},
    ...(character.book.length ? {
      character_book: {
        name: character.name,
        entries: character.book.map((entry, id) => ({
          id, keys: entry.keys, secondary_keys: entry.secondary, content: entry.content, enabled: entry.enabled,
          constant: entry.constant, insertion_order: entry.order, comment: entry.comment, selective: entry.secondary.length > 0,
          position: entry.position === "at_depth" ? "at_depth" : entry.position === "after" ? "after_char" : "before_char",
          ...(entry.position === "at_depth" ? { depth: entry.depth ?? 4, role: entry.role ?? "system" } : {}),
          extensions: entryExtensions(entry),
        })),
      },
    } : {}),
  };
  return JSON.stringify({ spec: "chara_card_v2", spec_version: "2.0", data }, null, 2);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a SillyTavern-compatible PNG character card with the V2 JSON embedded in a `chara` tEXt chunk. */
export async function buildCharacterPng(character: TavernCharacter): Promise<Blob> {
  const size = 400;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  if (character.avatar) {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("picture unreadable"));
      img.src = character.avatar!;
    });
    ctx.drawImage(img, 0, 0, size, size);
  } else {
    let hash = 0;
    for (const ch of character.name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
    ctx.fillStyle = `hsl(${hash % 360} 32% 82%)`;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = `hsl(${hash % 360} 30% 28%)`;
    ctx.font = "600 180px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(Array.from(character.name.trim())[0]?.toUpperCase() ?? "?", size / 2, size / 2 + 8);
  }
  const drawn = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("png failed"))), "image/png"));
  const png = new Uint8Array(await drawn.arrayBuffer());
  const utf8 = new TextEncoder().encode(buildCharacterJson(character));
  let binary = "";
  for (let i = 0; i < utf8.length; i += 0x8000) binary += String.fromCharCode(...utf8.subarray(i, i + 0x8000));
  const payload = new TextEncoder().encode(`chara\u0000${btoa(binary)}`);
  const chunk = new Uint8Array(12 + payload.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length);
  chunk.set(new TextEncoder().encode("tEXt"), 4);
  chunk.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(chunk.subarray(4, 8 + payload.length)));
  const end = png.length - 12;
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, end));
  out.set(chunk, end);
  out.set(png.subarray(end), end + chunk.length);
  return new Blob([out], { type: "image/png" });
}

/** Build a SillyTavern World Info JSON string for a worldbook. */
export function buildWorldbookJson(book: { name: string; description: string; entries: TavernBookEntry[] }): string {
  const entries: Record<string, unknown> = {};
  book.entries.forEach((entry, uid) => {
    entries[uid] = {
      uid, key: entry.keys, keysecondary: entry.secondary, comment: entry.comment, content: entry.content,
      constant: entry.constant, selective: entry.secondary.length > 0,
      selectiveLogic: LOGIC_INDEX[entry.selectiveLogic ?? "and_any"], order: entry.order,
      position: entry.position === "at_depth" ? 4 : entry.position === "after" ? 1 : 0,
      ...(entry.position === "at_depth" ? { depth: entry.depth ?? 4, role: entry.role === "user" ? 1 : entry.role === "assistant" ? 2 : 0 } : {}),
      ...(entry.scanDepth != null ? { scanDepth: entry.scanDepth } : {}),
      ...(entry.ignoreBudget === true ? { ignoreBudget: true } : {}),
      disable: !entry.enabled, probability: entry.probability ?? 100, useProbability: entry.probability !== undefined,
      caseSensitive: entry.caseSensitive ?? null, matchWholeWords: entry.matchWholeWords ?? null,
      preventRecursion: entry.preventRecursion === true,
    };
  });
  return JSON.stringify({ name: book.name, description: book.description, entries }, null, 2);
}

/** Build a SillyTavern Chat-Completion Preset JSON string (100% round-trip compatible with Xueness & SillyTavern). */
export function buildPresetJson(preset: TavernPreset): string {
  const prompts: Record<string, unknown>[] = [];
  const order: { identifier: string; enabled: boolean }[] = [];
  for (const section of preset.sections) {
    const meta = SECTION_TO_ST[section.id];
    if (!meta) continue;
    prompts.push({
      identifier: meta.identifier,
      name: meta.name,
      role: "system",
      system_prompt: true,
      ...(meta.marker ? { marker: true } : {}),
      content: section.id === "main" ? preset.mainPrompt : "",
      enabled: section.enabled,
    });
    order.push({ identifier: meta.identifier, enabled: section.enabled });
  }
  prompts.push({ identifier: "chatHistory", name: "Chat History", marker: true, role: "system", content: "", enabled: true });
  order.push({ identifier: "chatHistory", enabled: true });
  if (preset.postHistory.trim()) {
    prompts.push({ identifier: "jailbreak", name: "Post-History Instructions", role: "system", system_prompt: true, content: preset.postHistory, enabled: true });
    order.push({ identifier: "jailbreak", enabled: true });
  }
  const doc: Record<string, unknown> = {
    name: preset.name,
    prompts,
    prompt_order: [{ character_id: 100001, order }],
    ...(preset.sampling?.temperature != null ? { temperature: preset.sampling.temperature } : {}),
    ...(preset.sampling?.topP != null ? { top_p: preset.sampling.topP } : {}),
    ...(preset.sampling?.maxOutputTokens != null ? { openai_max_tokens: preset.sampling.maxOutputTokens } : {}),
    ...(preset.sampling?.reasoningEffort ? { reasoning_effort: preset.sampling.reasoningEffort } : {}),
  };
  return JSON.stringify(doc, null, 2);
}
