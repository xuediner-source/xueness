import { newId } from "./hash.ts";
import {
  REASONING_EFFORT_IDS,
  SECTION_IDS,
  type Persona,
  type Preset,
  type PresetSampling,
  type PromptSection,
  type RoleplayReasoningEffort,
  type SectionId,
  type TavernSettings,
  type ThemeMode,
  type WorldInfoSettings,
} from "./types.ts";

type Row = Record<string, unknown>;
const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\r\n/g, "\n").replace(/\u0000/g, "").slice(0, max) : "";
const line = (value: unknown, max: number): string =>
  text(value, max).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
const int = (value: unknown, low: number, high: number, fallback: number): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(low, Math.min(high, Math.round(number))) : fallback;
};
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

export const DEFAULT_MAIN_PROMPT =
  "Write {{char}}'s next reply in a fictional roleplay between {{char}} and {{user}}. Stay in character. Render the immediate world reaction to {{user}}'s explicitly stated actions, while never inventing unprompted new decisions, lines or thoughts for {{user}}. Be vivid and specific, keep replies a natural length, and move the story forward.";

export const DEFAULT_WORLD_INFO: WorldInfoSettings = {
  scanDepth: 3,
  budgetChars: 16000,
  recursive: true,
  maxRecursion: 2,
  caseSensitive: false,
  matchWholeWords: false,
  includeCharacterBook: true,
};

export function defaultPreset(now = new Date(0).toISOString()): Preset {
  return {
    id: "default",
    name: "默认",
    builtin: true,
    mainPrompt: DEFAULT_MAIN_PROMPT,
    sections: SECTION_IDS.map((id) => ({ id, enabled: true })),
    preferCardSystemPrompt: true,
    postHistory: "",
    preferCardPostHistory: true,
    authorNote: { text: "", depth: 4 },
    worldInfo: { ...DEFAULT_WORLD_INFO },
    greetingInHistory: true,
    noTools: true,
    sceneState: true,
    suggestions: true,
    continuity: true,
    structuredThinking: true,
    epistemicFog: true,
    updatedAt: now,
  };
}

export function normalizeSampling(value: unknown): PresetSampling | undefined {
  if (!isObject(value)) return undefined;
  const out: PresetSampling = {};
  if (typeof value.temperature === "number" && Number.isFinite(value.temperature) && value.temperature >= 0 && value.temperature <= 2) {
    out.temperature = Math.round(value.temperature * 100) / 100;
  }
  if (typeof value.topP === "number" && Number.isFinite(value.topP) && value.topP > 0 && value.topP <= 1) {
    out.topP = Math.round(value.topP * 100) / 100;
  }
  if (typeof value.maxOutputTokens === "number" && Number.isFinite(value.maxOutputTokens) && value.maxOutputTokens >= 128 && value.maxOutputTokens <= 32768) {
    out.maxOutputTokens = Math.round(value.maxOutputTokens);
  }
  if (typeof value.reasoningEffort === "string" && (REASONING_EFFORT_IDS as readonly string[]).includes(value.reasoningEffort)) {
    out.reasoningEffort = value.reasoningEffort as RoleplayReasoningEffort;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizePreset(value: unknown, now: string, id?: string): Preset {
  const raw = isObject(value) ? value : {};
  const base = defaultPreset(now);
  const seen = new Set<SectionId>();
  const sections: PromptSection[] = [];
  for (const item of Array.isArray(raw.sections) ? raw.sections : []) {
    if (!isObject(item) || !SECTION_IDS.includes(item.id as SectionId) || seen.has(item.id as SectionId)) continue;
    seen.add(item.id as SectionId);
    sections.push({ id: item.id as SectionId, enabled: item.enabled !== false });
  }
  for (const section of base.sections) if (!seen.has(section.id)) sections.push(section);
  const world = isObject(raw.worldInfo) ? raw.worldInfo : {};
  const note = isObject(raw.authorNote) ? raw.authorNote : {};
  const sampling = normalizeSampling(raw.sampling);
  return {
    id: id ?? (typeof raw.id === "string" && /^p_[0-9a-f]{12}$/.test(raw.id) ? raw.id : newId("p")),
    name: line(raw.name, 60) || "未命名预设",
    mainPrompt: text(raw.mainPrompt, 20_000),
    sections,
    preferCardSystemPrompt: bool(raw.preferCardSystemPrompt, true),
    postHistory: text(raw.postHistory, 8000),
    preferCardPostHistory: bool(raw.preferCardPostHistory, true),
    authorNote: { text: text(note.text, 4000), depth: int(note.depth, 0, 20, 4) },
    worldInfo: {
      scanDepth: int(world.scanDepth, 1, 50, DEFAULT_WORLD_INFO.scanDepth),
      budgetChars: int(world.budgetChars, 500, 40_000, DEFAULT_WORLD_INFO.budgetChars),
      recursive: bool(world.recursive, DEFAULT_WORLD_INFO.recursive),
      maxRecursion: int(world.maxRecursion, 1, 5, DEFAULT_WORLD_INFO.maxRecursion),
      caseSensitive: bool(world.caseSensitive, false),
      matchWholeWords: bool(world.matchWholeWords, false),
      includeCharacterBook: bool(world.includeCharacterBook, true),
    },
    ...(sampling ? { sampling } : {}),
    greetingInHistory: bool(raw.greetingInHistory, true),
    noTools: bool(raw.noTools, true),
    sceneState: bool(raw.sceneState, true),
    suggestions: bool(raw.suggestions, true),
    continuity: bool(raw.continuity, true),
    structuredThinking: bool(raw.structuredThinking, true),
    epistemicFog: bool(raw.epistemicFog, true),
    updatedAt: now,
  };
}

const IDENTIFIERS: Readonly<Record<string, SectionId>> = {
  main: "main",
  personaDescription: "persona",
  charDescription: "description",
  charPersonality: "personality",
  scenario: "scenario",
  worldInfoBefore: "worldBefore",
  dialogueExamples: "examples",
  worldInfoAfter: "worldAfter",
};

export function importSillyTavernPreset(source: unknown, name: unknown, now: string): { preset: Preset; ignored: string[] } {
  let document: unknown;
  if (typeof source === "object" && source !== null) {
    document = source;
  } else {
    if (typeof source !== "string" || source.length > 1024 * 1024) throw new Error("预设必须是 1 MB 以内的 JSON 文本");
    try {
      document = JSON.parse(source.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("预设 JSON 格式无效");
    }
  }
  if (!isObject(document) || !Array.isArray(document.prompts)) {
    throw new Error("这不是 SillyTavern 对话补全预设（缺少 prompts 字段）");
  }
  const prompts = new Map<string, Row>();
  for (const item of document.prompts) if (isObject(item) && typeof item.identifier === "string") prompts.set(item.identifier, item);
  const orders = Array.isArray(document.prompt_order) ? document.prompt_order.filter(isObject) : [];
  const chosen = orders.find((item) => item.character_id === 100001) ?? orders[orders.length - 1];
  const order: { identifier: string; enabled: boolean }[] = (
    Array.isArray(chosen?.order) ? chosen.order : [...prompts.keys()].map((identifier) => ({ identifier, enabled: true }))
  )
    .filter(isObject)
    .filter((item: Row) => typeof item.identifier === "string")
    .map((item: Row) => ({ identifier: item.identifier as string, enabled: item.enabled !== false }));

  const sections: PromptSection[] = [];
  const before: string[] = [];
  const after: string[] = [];
  let afterHistory = false;
  let main = "";
  for (const { identifier, enabled } of order) {
    if (identifier === "chatHistory") {
      afterHistory = true;
      continue;
    }
    const prompt = prompts.get(identifier);
    const content = text(prompt?.content, 20_000).trim();
    const section = IDENTIFIERS[identifier];
    if (section) {
      sections.push({ id: section, enabled });
      if (section === "main" && content) main = content;
      continue;
    }
    if (!enabled || !content) continue;
    if (identifier === "jailbreak" || afterHistory) after.push(content);
    else before.push(content);
  }
  if (Array.isArray(chosen?.order)) {
    for (const id of SECTION_IDS) if (!sections.some((section) => section.id === id)) sections.push({ id, enabled: false });
  }
  const sampling = normalizeSampling({
    temperature: document.temperature,
    topP: document.top_p,
    maxOutputTokens: document.openai_max_tokens,
    reasoningEffort: document.reasoning_effort,
  });
  const ignored = [
    ...("temperature" in document && sampling?.temperature === undefined ? ["temperature"] : []),
    ...("top_p" in document && sampling?.topP === undefined ? ["top_p"] : []),
    ...["top_k", "frequency_penalty", "presence_penalty", "repetition_penalty", "openai_max_context"].filter((key) => key in document),
    ...("openai_max_tokens" in document && sampling?.maxOutputTokens === undefined ? ["openai_max_tokens"] : []),
  ];
  const preset = normalizePreset(
    {
      name: line(name, 60) || line(document.name, 60) || "导入的预设",
      mainPrompt: [main, ...before].filter(Boolean).join("\n\n") || DEFAULT_MAIN_PROMPT,
      sections,
      postHistory: after.join("\n\n"),
      preferCardSystemPrompt: true,
      preferCardPostHistory: true,
      sampling,
    },
    now
  );
  return { preset, ignored };
}

export function importAnyPresetJson(source: string, fileName: string, now: string): { preset: Preset; ignored: string[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("预设文件不是合法的 JSON");
  }
  if (!isObject(doc)) throw new Error("预设文件必须是 JSON 对象");
  if (Array.isArray(doc.prompts)) {
    const fallbackName = fileName.replace(/^.*[\\/]/, "").replace(/\.json$/i, "");
    return importSillyTavernPreset(doc, doc.name || fallbackName, now);
  }
  const existingId = typeof doc.id === "string" && doc.id !== "default" && /^p_[0-9a-f]{12}$/.test(doc.id) ? doc.id : undefined;
  return { preset: normalizePreset(doc, now, existingId), ignored: [] };
}

export function normalizePersona(value: unknown, now: string): Persona {
  const raw = isObject(value) ? value : {};
  const name = line(raw.name, 60);
  if (!name) throw new Error("人设需要一个名称");
  const avatar =
    typeof raw.avatar === "string" && raw.avatar.length <= 128 * 1024 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw.avatar)
      ? raw.avatar
      : undefined;
  const characterIds = Array.isArray(raw.characterIds)
    ? [...new Set(raw.characterIds.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(item)))].slice(0, 64)
    : [];
  return {
    id: typeof raw.id === "string" && /^u_[0-9a-f]{12}$/.test(raw.id) ? raw.id : newId("u"),
    name,
    description: text(raw.description, 8000),
    updatedAt: now,
    ...(avatar ? { avatar } : {}),
    ...(characterIds.length ? { characterIds } : {}),
  };
}

export function normalizeSettings(value: unknown, current: Partial<TavernSettings> = {}): TavernSettings {
  const raw = { ...current, ...(isObject(value) ? value : {}) };
  const ids = (list: unknown): string[] =>
    Array.isArray(list)
      ? [...new Set(list.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(item)))].slice(0, 32)
      : [];
  const defaultModelId =
    typeof raw.defaultModelId === "string" && /^[A-Za-z0-9._/-]{1,96}$/.test(raw.defaultModelId) ? raw.defaultModelId : undefined;
  const theme: ThemeMode = raw.theme === "dark" || raw.theme === "light" ? raw.theme : "system";
  return {
    activePresetId:
      typeof raw.activePresetId === "string" && /^(?:default|p_[0-9a-f]{12})$/.test(raw.activePresetId) ? raw.activePresetId : "default",
    activePersonaId: typeof raw.activePersonaId === "string" && /^u_[0-9a-f]{12}$/.test(raw.activePersonaId) ? raw.activePersonaId : null,
    globalWorldbooks: ids(raw.globalWorldbooks),
    ...(defaultModelId ? { defaultModelId } : {}),
    theme,
  };
}
