import { parseCharacter, parseWorldBook } from "./cards.ts";
import { normalizeMemory } from "./memory.ts";
import { defaultPreset, normalizePersona, normalizePreset, normalizeSettings } from "./presets.ts";
import type {
  Character,
  ChatMessage,
  GatewayConfig,
  LocalBackupBundle,
  Persona,
  Playthrough,
  PlaythroughMessagesRecord,
  Preset,
  SeedBundlePayload,
  StoryMemory,
  TavernSettings,
  WorldBook,
} from "./types.ts";

const DB_NAME = "xueness_tavern_local_v1";
const DB_VERSION = 1;
const STORES = ["characters", "worldbooks", "presets", "personas", "playthroughs", "conversations", "memories", "meta"] as const;

export const DEFAULT_GATEWAY_CONFIG: GatewayConfig = {
  mode: "auto",
  lanUrl: "http://192.168.0.100:18425",
  tailscaleUrl: "",
  accessKey: "",
  defaultModel: "",
  cachedModels: [],
};

export interface LibraryState {
  characters: Character[];
  worldbooks: WorldBook[];
  presets: Preset[];
  personas: Persona[];
  playthroughs: Playthrough[];
  conversations: Record<string, ChatMessage[]>;
  memories: Record<string, StoryMemory>;
  settings: TavernSettings;
  gateway: GatewayConfig;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const keyPath =
            name === "conversations" ? "playthroughId" : "id";
          db.createObjectStore(name, { keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB 打开失败"));
  });
  return dbPromise;
}

async function getAllFromStore<T>(storeName: (typeof STORES)[number]): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function putInStore(storeName: (typeof STORES)[number], value: unknown): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteFromStore(storeName: (typeof STORES)[number], key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadLibraryState(): Promise<LibraryState> {
  const [characters, worldbooks, rawPresets, personas, playthroughs, rawConvos, rawMems, metaRows] = await Promise.all([
    getAllFromStore<Character>("characters"),
    getAllFromStore<WorldBook>("worldbooks"),
    getAllFromStore<Preset>("presets"),
    getAllFromStore<Persona>("personas"),
    getAllFromStore<Playthrough>("playthroughs"),
    getAllFromStore<PlaythroughMessagesRecord>("conversations"),
    getAllFromStore<StoryMemory>("memories"),
    getAllFromStore<{ id: string; value: unknown }>("meta"),
  ]);

  const metaMap = new Map(metaRows.map((r) => [r.id, r.value]));
  const settings = normalizeSettings(metaMap.get("settings") || {});
  const rawGw = (metaMap.get("gateway") as Partial<GatewayConfig> | undefined) || {};
  const gateway: GatewayConfig = {
    mode: rawGw.mode === "lan" || rawGw.mode === "tailscale" ? rawGw.mode : "auto",
    lanUrl: typeof rawGw.lanUrl === "string" ? rawGw.lanUrl : DEFAULT_GATEWAY_CONFIG.lanUrl,
    tailscaleUrl: typeof rawGw.tailscaleUrl === "string" ? rawGw.tailscaleUrl : "",
    accessKey: typeof rawGw.accessKey === "string" ? rawGw.accessKey : "",
    defaultModel: typeof rawGw.defaultModel === "string" ? rawGw.defaultModel : "",
    cachedModels: Array.isArray(rawGw.cachedModels) ? rawGw.cachedModels : [],
    ...(typeof rawGw.lastCheckedAt === "string" ? { lastCheckedAt: rawGw.lastCheckedAt } : {}),
  };

  const conversations: Record<string, ChatMessage[]> = {};
  for (const row of rawConvos) {
    conversations[row.playthroughId] = Array.isArray(row.messages) ? row.messages : [];
  }
  const memories: Record<string, StoryMemory> = {};
  for (const m of rawMems) {
    memories[m.id] = normalizeMemory(m, m.id);
  }

  return {
    characters: characters.sort((a, b) => (b.updatedAt || b.importedAt).localeCompare(a.updatedAt || a.importedAt)),
    worldbooks: worldbooks.sort((a, b) => (b.updatedAt || b.importedAt).localeCompare(a.updatedAt || a.importedAt)),
    presets: [defaultPreset(), ...rawPresets.filter((p) => p.id !== "default")],
    personas,
    playthroughs: playthroughs.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)),
    conversations,
    memories,
    settings,
    gateway,
  };
}

export const dbPutCharacter = (item: Character) => putInStore("characters", item);
export const dbDeleteCharacter = (id: string) => deleteFromStore("characters", id);
export const dbPutWorldBook = (item: WorldBook) => putInStore("worldbooks", item);
export const dbDeleteWorldBook = (id: string) => deleteFromStore("worldbooks", id);
export const dbPutPreset = (item: Preset) => (item.id === "default" ? Promise.resolve() : putInStore("presets", item));
export const dbDeletePreset = (id: string) => (id === "default" ? Promise.resolve() : deleteFromStore("presets", id));
export const dbPutPersona = (item: Persona) => putInStore("personas", item);
export const dbDeletePersona = (id: string) => deleteFromStore("personas", id);
export const dbPutPlaythrough = (item: Playthrough) => putInStore("playthroughs", item);
export const dbDeletePlaythrough = async (id: string) => {
  await Promise.all([
    deleteFromStore("playthroughs", id),
    deleteFromStore("conversations", id),
    deleteFromStore("memories", id),
  ]);
};
export const dbPutMessages = (playthroughId: string, messages: ChatMessage[]) =>
  putInStore("conversations", { playthroughId, messages });
export const dbPutMemory = (memory: StoryMemory) => putInStore("memories", memory);
export const dbSaveSettings = (settings: TavernSettings) => putInStore("meta", { id: "settings", value: settings });
export const dbSaveGateway = (gateway: GatewayConfig) => putInStore("meta", { id: "gateway", value: gateway });

export async function importSeedBundleToLocal(bundle: SeedBundlePayload): Promise<{
  characters: number;
  worldbooks: number;
  presets: number;
  personas: number;
}> {
  const now = new Date().toISOString();
  let cCount = 0;
  let wCount = 0;
  let pCount = 0;
  let uCount = 0;

  for (const raw of bundle.characters || []) {
    try {
      const char = parseCharacter(raw, "pc-seed.json", now);
      await dbPutCharacter(char);
      cCount += 1;
    } catch { /* skip invalid */ }
  }
  for (const raw of bundle.worldbooks || []) {
    try {
      const wb = parseWorldBook(raw, "pc-seed-wb.json", now);
      await dbPutWorldBook(wb);
      wCount += 1;
    } catch { /* skip invalid */ }
  }
  for (const raw of bundle.presets || []) {
    try {
      const r = raw as Record<string, unknown>;
      if (r?.id === "default") continue;
      const preset = normalizePreset(r, now, typeof r?.id === "string" ? r.id : undefined);
      await dbPutPreset(preset);
      pCount += 1;
    } catch { /* skip invalid */ }
  }
  for (const raw of bundle.personas || []) {
    try {
      const persona = normalizePersona(raw, now);
      await dbPutPersona(persona);
      uCount += 1;
    } catch { /* skip invalid */ }
  }

  return { characters: cCount, worldbooks: wCount, presets: pCount, personas: uCount };
}

export async function exportLocalBackup(): Promise<LocalBackupBundle> {
  const state = await loadLibraryState();
  return {
    format: "xueness-tavern-android-backup-v1",
    exportedAt: new Date().toISOString(),
    characters: state.characters,
    worldbooks: state.worldbooks,
    presets: state.presets.filter((p) => !p.builtin && p.id !== "default"),
    personas: state.personas,
    playthroughs: state.playthroughs,
    conversations: Object.entries(state.conversations).map(([playthroughId, messages]) => ({ playthroughId, messages })),
    memories: Object.values(state.memories),
    settings: state.settings,
  };
}

export async function importLocalBackup(bundle: LocalBackupBundle): Promise<void> {
  if (!bundle || bundle.format !== "xueness-tavern-android-backup-v1") {
    throw new Error("备份文件格式不正确");
  }
  for (const c of bundle.characters || []) await dbPutCharacter(c);
  for (const w of bundle.worldbooks || []) await dbPutWorldBook(w);
  for (const p of bundle.presets || []) await dbPutPreset(p);
  for (const u of bundle.personas || []) await dbPutPersona(u);
  for (const pt of bundle.playthroughs || []) await dbPutPlaythrough(pt);
  for (const cv of bundle.conversations || []) await dbPutMessages(cv.playthroughId, cv.messages);
  for (const m of bundle.memories || []) await dbPutMemory(m);
  if (bundle.settings) await dbSaveSettings(normalizeSettings(bundle.settings));
}
