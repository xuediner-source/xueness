export type SelectiveLogic = "and_any" | "not_all" | "not_any" | "and_all";
export type BookPosition = "before" | "after" | "at_depth";
export type BookRole = "system" | "user" | "assistant";

export interface BookEntry {
  keys: string[];
  secondary: string[];
  content: string;
  constant: boolean;
  enabled: boolean;
  order: number;
  comment: string;
  selectiveLogic?: SelectiveLogic;
  position?: BookPosition;
  depth?: number;
  role?: BookRole;
  scanDepth?: number;
  ignoreBudget?: boolean;
  probability?: number;
  caseSensitive?: boolean | null;
  matchWholeWords?: boolean | null;
  preventRecursion?: boolean;
}

export interface WorldBook {
  id: string;
  name: string;
  description: string;
  entries: BookEntry[];
  importedAt: string;
  fileName: string;
  updatedAt?: string;
}

export interface Character {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  exampleMessages: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  creator: string;
  creatorNotes: string;
  tags: string[];
  spec: string;
  book: BookEntry[];
  importedAt: string;
  fileName: string;
  avatar?: string;
  favorite?: boolean;
  updatedAt?: string;
}

export const SECTION_IDS = [
  "main",
  "persona",
  "description",
  "personality",
  "scenario",
  "worldBefore",
  "examples",
  "worldAfter",
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export const REASONING_EFFORT_IDS = ["none", "minimal", "low", "medium", "high"] as const;
export type RoleplayReasoningEffort = (typeof REASONING_EFFORT_IDS)[number];

export interface PresetSampling {
  temperature?: number | null;
  topP?: number | null;
  maxOutputTokens?: number | null;
  reasoningEffort?: RoleplayReasoningEffort | null;
}

export interface PromptSection {
  id: SectionId;
  enabled: boolean;
}

export interface WorldInfoSettings {
  scanDepth: number;
  budgetChars: number;
  recursive: boolean;
  maxRecursion: number;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  includeCharacterBook: boolean;
}

export interface Preset {
  id: string;
  name: string;
  builtin?: boolean;
  mainPrompt: string;
  sections: PromptSection[];
  preferCardSystemPrompt: boolean;
  postHistory: string;
  preferCardPostHistory: boolean;
  authorNote: { text: string; depth: number };
  worldInfo: WorldInfoSettings;
  sampling?: PresetSampling;
  greetingInHistory: boolean;
  noTools: boolean;
  sceneState: boolean;
  suggestions: boolean;
  continuity: boolean;
  structuredThinking?: boolean;
  epistemicFog?: boolean;
  updatedAt: string;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  avatar?: string;
  characterIds?: string[];
}

export interface TavernSettings {
  activePresetId: string;
  activePersonaId: string | null;
  globalWorldbooks: string[];
  defaultModelId?: string;
  theme?: ThemeMode;
}

export type ThemeMode = "system" | "dark" | "light";

export interface Playthrough {
  id: string;
  title: string;
  characterId: string;
  greeting: number;
  presetId: string;
  personaId: string | null;
  worldbooks: string[];
  createdAt: string;
  lastUsedAt: string;
  modelId?: string;
  reasoningEffort?: RoleplayReasoningEffort | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  createdAt: string;
  elapsedMs?: number;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cached_tokens?: number;
    reasoning_tokens?: number;
  } | null;
  tavernMeta?: TavernMeta;
}

export interface TavernMeta {
  inferredUserName: string;
  droppedEntries: number;
  droppedNames: string[];
  activatedCount: number;
  atDepthCount: number;
  activatedNames: string[];
  historyMode: string;
  promptChars: number;
}

export const MEMORY_KINDS = ["event", "relation", "promise", "item", "fact"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_MODES = ["auto", "manual", "off"] as const;
export type MemoryMode = (typeof MEMORY_MODES)[number];

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  text: string;
  turn: number;
  source: "auto" | "user";
}

export interface StoryMemory {
  id: string;
  title: string;
  mode: MemoryMode;
  interval: number;
  entries: MemoryEntry[];
  turnHashes: string[];
  coveredTurns: number;
  updatedAt: string | null;
  lastError: string | null;
  failures: number;
}

export interface GatewayModelInfo {
  id: string;
  owned_by?: string;
}

export interface GatewayConfig {
  mode: "auto" | "lan" | "tailscale";
  lanUrl: string;
  tailscaleUrl: string;
  accessKey: string;
  defaultModel: string;
  cachedModels: GatewayModelInfo[];
  lastCheckedAt?: string;
}

export interface SeedBundlePayload {
  ok: boolean;
  generatedAt?: string;
  counts?: {
    characters: number;
    worldbooks: number;
    presets: number;
    personas: number;
  };
  characters: unknown[];
  worldbooks: unknown[];
  presets: unknown[];
  personas: unknown[];
}

export interface PlaythroughMessagesRecord {
  playthroughId: string;
  messages: ChatMessage[];
}

export interface LocalBackupBundle {
  format: "xueness-tavern-android-backup-v1";
  exportedAt: string;
  characters: Character[];
  worldbooks: WorldBook[];
  presets: Preset[];
  personas: Persona[];
  playthroughs: Playthrough[];
  conversations: PlaythroughMessagesRecord[];
  memories: StoryMemory[];
  settings: TavernSettings;
}
