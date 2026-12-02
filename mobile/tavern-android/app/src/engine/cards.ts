import { randomHex, sha256HexSync } from "./hash.ts";
import type { BookEntry, BookPosition, BookRole, Character, SelectiveLogic, WorldBook } from "./types.ts";

type Row = Record<string, unknown>;
export const MAX_CARD_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 64 * 1024;
const MAX_ENTRY_TEXT = 16 * 1024;
const MAX_ENTRIES = 500;
const MAX_GREETINGS = 32;
const MAX_KEYS = 32;

const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max = MAX_TEXT): string =>
  typeof value === "string" ? value.replace(/\r\n/g, "\n").replace(/\u0000/g, "").slice(0, max) : "";
const line = (value: unknown, max: number): string =>
  text(value, max).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
const LOGIC: readonly SelectiveLogic[] = ["and_any", "not_all", "not_any", "and_all"];
const ROLES: readonly BookRole[] = ["system", "user", "assistant"];
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const strings = (value: unknown, count: number, max: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .slice(0, count)
        .map((item) => line(item, max))
    : [];
const clampInt = (value: unknown, low: number, high: number): number | null => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(low, Math.min(high, Math.trunc(num))) : null;
};

export class CardError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function contentId(name: string, content: string): string {
  const slug =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "item";
  return `${slug}-${sha256HexSync(content).slice(0, 8)}`;
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function parseJson(source: unknown, what: string): Row {
  if (typeof source === "object" && source !== null && !Array.isArray(source)) {
    return source as Row;
  }
  if (typeof source !== "string" || utf8ByteLength(source) > MAX_CARD_BYTES) {
    throw new CardError("too_large", `${what} 必须是小于 ${Math.round(MAX_CARD_BYTES / 1024)} KB 的 JSON 文本`);
  }
  let value: unknown;
  try {
    value = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    throw new CardError("invalid_json", `${what} 不是有效的 JSON`);
  }
  if (!isObject(value)) throw new CardError("invalid_card", `${what} 必须是 JSON 对象`);
  return value;
}

function parseBookRole(rawRole: unknown): BookRole | undefined {
  if (typeof rawRole === "number" && Number.isInteger(rawRole) && rawRole >= 0 && rawRole <= 2) {
    return ROLES[rawRole];
  }
  if (typeof rawRole === "string" && (ROLES as readonly string[]).includes(rawRole)) {
    return rawRole as BookRole;
  }
  return undefined;
}

function entryOptions(item: Row): Partial<BookEntry> {
  const extra = isObject(item.extensions) ? item.extensions : {};
  const pick = (key: string): unknown => item[key] ?? extra[key];
  const out: Partial<BookEntry> = {};
  const logic = Number(pick("selectiveLogic"));
  if (Number.isInteger(logic) && logic >= 0 && logic <= 3) out.selectiveLogic = LOGIC[logic]!;

  const position = pick("position");
  if (position === 0 || position === "before_char" || position === "before") out.position = "before";
  else if (position === 4 || position === "at_depth") {
    out.position = "at_depth";
    out.depth = clampInt(pick("depth"), 0, 20) ?? 4;
    out.role = parseBookRole(pick("role")) ?? "system";
  } else if (typeof position === "number" || position === "after_char" || position === "after") {
    out.position = "after";
  }

  const scanDepth = clampInt(pick("scanDepth") ?? pick("scan_depth"), 1, 50);
  if (scanDepth !== null) out.scanDepth = scanDepth;
  if (pick("ignoreBudget") === true || pick("ignore_budget") === true) out.ignoreBudget = true;

  const probability = Number(pick("probability"));
  if (pick("useProbability") !== false && Number.isFinite(probability) && probability >= 0 && probability < 100) {
    out.probability = Math.round(probability);
  }
  const caseSensitive = flag(pick("caseSensitive") ?? pick("case_sensitive"));
  const whole = flag(pick("matchWholeWords") ?? pick("match_whole_words"));
  if (caseSensitive !== null) out.caseSensitive = caseSensitive;
  if (whole !== null) out.matchWholeWords = whole;
  if (pick("preventRecursion") === true || pick("prevent_recursion") === true) out.preventRecursion = true;
  return out;
}

export function bookEntries(value: unknown): BookEntry[] {
  const raw = isObject(value) ? Object.values(value) : Array.isArray(value) ? value : [];
  const entries: BookEntry[] = [];
  for (const item of raw) {
    if (!isObject(item) || entries.length >= MAX_ENTRIES) continue;
    const content = text(item.content, MAX_ENTRY_TEXT).trim();
    if (!content) continue;
    const order = Number(item.order ?? item.insertion_order ?? 100);
    entries.push({
      keys: strings(item.key ?? item.keys, MAX_KEYS, 120),
      secondary: strings(item.keysecondary ?? item.secondary_keys, MAX_KEYS, 120),
      content,
      constant: item.constant === true,
      enabled: item.disable === true ? false : item.enabled !== false,
      order: Number.isFinite(order) ? Math.max(-100000, Math.min(100000, Math.trunc(order))) : 100,
      comment: line(item.comment ?? item.name, 200),
      ...entryOptions(item),
    });
  }
  return entries;
}

export function editedEntries(value: unknown): BookEntry[] {
  const entries: BookEntry[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (!isObject(item) || entries.length >= MAX_ENTRIES) continue;
    const content = text(item.content, MAX_ENTRY_TEXT).trim();
    if (!content) continue;
    const order = Number(item.order);
    const probability = Number(item.probability);
    const pos: BookPosition = item.position === "at_depth" ? "at_depth" : item.position === "after" ? "after" : "before";
    const entry: BookEntry = {
      keys: strings(item.keys, MAX_KEYS, 120),
      secondary: strings(item.secondary, MAX_KEYS, 120),
      content,
      constant: item.constant === true,
      enabled: item.enabled !== false,
      order: Number.isFinite(order) ? Math.max(-100000, Math.min(100000, Math.trunc(order))) : 100,
      comment: line(item.comment, 200),
      position: pos,
    };
    if (pos === "at_depth") {
      entry.depth = clampInt(item.depth, 0, 20) ?? 4;
      entry.role = parseBookRole(item.role) ?? "system";
    }
    const scanDepth = clampInt(item.scanDepth, 1, 50);
    if (scanDepth !== null) entry.scanDepth = scanDepth;
    if (item.ignoreBudget === true) entry.ignoreBudget = true;
    if (LOGIC.includes(item.selectiveLogic as SelectiveLogic)) entry.selectiveLogic = item.selectiveLogic as SelectiveLogic;
    if (Number.isFinite(probability) && probability >= 0 && probability < 100) entry.probability = Math.round(probability);
    const caseSensitive = flag(item.caseSensitive);
    const whole = flag(item.matchWholeWords);
    if (caseSensitive !== null) entry.caseSensitive = caseSensitive;
    if (whole !== null) entry.matchWholeWords = whole;
    if (item.preventRecursion === true) entry.preventRecursion = true;
    entries.push(entry);
  }
  return entries;
}

export function avatarData(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 128 * 1024 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    ? value
    : undefined;
}

export function parseCharacter(source: unknown, fileName: unknown, now: string): Character {
  const document = parseJson(source, "角色卡");
  // Already in Xueness native format?
  if (typeof document.id === "string" && typeof document.firstMessage === "string" && Array.isArray(document.book)) {
    const name = line(document.name, 120);
    if (!name) throw new CardError("invalid_card", "角色卡缺少名称");
    return {
      id: document.id,
      name,
      description: text(document.description),
      personality: text(document.personality),
      scenario: text(document.scenario),
      firstMessage: text(document.firstMessage),
      alternateGreetings: Array.isArray(document.alternateGreetings)
        ? document.alternateGreetings.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, MAX_GREETINGS).map((x) => text(x))
        : [],
      exampleMessages: text(document.exampleMessages),
      systemPrompt: text(document.systemPrompt),
      postHistoryInstructions: text(document.postHistoryInstructions),
      creator: line(document.creator, 120),
      creatorNotes: text(document.creatorNotes, 4000),
      tags: strings(document.tags, 24, 40),
      spec: line(document.spec, 40) || "chara_card_v2",
      book: editedEntries(document.book),
      importedAt: typeof document.importedAt === "string" ? document.importedAt : now,
      fileName: line(document.fileName || fileName, 200),
      ...(avatarData(document.avatar) ? { avatar: avatarData(document.avatar) } : {}),
      ...(document.favorite === true ? { favorite: true } : {}),
      updatedAt: typeof document.updatedAt === "string" ? document.updatedAt : now,
    };
  }

  const own = isObject(document.data) ? document.data : document;
  const data = own === document ? document : { ...document, ...own };
  const name = line(data.name ?? data.char_name, 120);
  if (!name) throw new CardError("invalid_card", "角色卡缺少名称");
  const description = text(data.description ?? data.char_persona);
  const firstMessage = text(data.first_mes ?? data.char_greeting);
  if (!description.trim() && !firstMessage.trim() && !text(data.personality).trim()) {
    throw new CardError("invalid_card", "角色卡至少需要描述、性格或开场白之一");
  }
  const book = isObject(data.character_book) ? bookEntries(data.character_book.entries) : [];
  return {
    id: contentId(name, JSON.stringify(own)),
    name,
    description,
    personality: text(data.personality),
    scenario: text(data.scenario ?? data.world_scenario),
    firstMessage,
    alternateGreetings: Array.isArray(data.alternate_greetings)
      ? data.alternate_greetings.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, MAX_GREETINGS).map((item) => text(item))
      : [],
    exampleMessages: text(data.mes_example ?? data.example_dialogue),
    systemPrompt: text(data.system_prompt),
    postHistoryInstructions: text(data.post_history_instructions),
    creator: line(data.creator, 120),
    creatorNotes: text(data.creator_notes ?? data.creatorcomment, 4000),
    tags: strings(data.tags, 24, 40),
    spec: line(document.spec, 40) || "chara_card_v1",
    book,
    importedAt: now,
    fileName: line(fileName, 200),
    updatedAt: now,
  };
}

export function parseWorldBook(source: unknown, fileName: unknown, now: string): WorldBook {
  const document = parseJson(source, "世界书");
  if (typeof document.id === "string" && Array.isArray(document.entries)) {
    const entries = editedEntries(document.entries);
    if (!entries.length) throw new CardError("invalid_book", "该世界书没有可用条目");
    const file = line(document.fileName || fileName, 200);
    const name = line(document.name, 120) || "未命名世界书";
    return {
      id: document.id,
      name,
      description: text(document.description, 2000),
      entries,
      importedAt: typeof document.importedAt === "string" ? document.importedAt : now,
      fileName: file,
      updatedAt: typeof document.updatedAt === "string" ? document.updatedAt : now,
    };
  }
  const entries = bookEntries(document.entries);
  if (!entries.length) throw new CardError("invalid_book", "该世界书没有可用条目");
  const file = line(fileName, 200);
  const name = line(document.name, 120) || file.replace(/^.*[\\/]/, "").replace(/\.json$/i, "") || "未命名世界书";
  return {
    id: contentId(name, JSON.stringify(document.entries)),
    name,
    description: text(document.description, 2000),
    entries,
    importedAt: now,
    fileName: file,
    updatedAt: now,
  };
}

const CHARACTER_TEXT = ["description", "personality", "scenario", "firstMessage", "exampleMessages", "systemPrompt", "postHistoryInstructions"] as const;

export function editedCharacter(input: unknown, now: string, existing?: Character): Character {
  const raw = isObject(input) ? input : {};
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(raw, key);
  const base: Character = existing ?? {
    id: "",
    name: "",
    description: "",
    personality: "",
    scenario: "",
    firstMessage: "",
    alternateGreetings: [],
    exampleMessages: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    creator: "",
    creatorNotes: "",
    tags: [],
    spec: "chara_card_v2",
    book: [],
    importedAt: now,
    fileName: "",
  };
  const next: Character = { ...base, updatedAt: now };
  if (has("name")) next.name = line(raw.name, 120);
  if (!next.name) throw new CardError("invalid_card", "角色需要名称");
  for (const key of CHARACTER_TEXT) if (has(key)) next[key] = text(raw[key]);
  if (has("alternateGreetings")) {
    next.alternateGreetings = Array.isArray(raw.alternateGreetings)
      ? raw.alternateGreetings.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, MAX_GREETINGS).map((item) => text(item))
      : [];
  }
  if (has("creator")) next.creator = line(raw.creator, 120);
  if (has("creatorNotes")) next.creatorNotes = text(raw.creatorNotes, 4000);
  if (has("tags")) next.tags = [...new Set(strings(raw.tags, 24, 40))];
  if (has("book")) next.book = editedEntries(raw.book);
  if (has("favorite")) next.favorite = raw.favorite === true;
  if (has("avatar")) {
    const picture = avatarData(raw.avatar);
    if (picture) next.avatar = picture;
    else delete next.avatar;
  }
  if (!existing) next.id = contentId(next.name, `${now}\u0000${randomHex(8)}`);
  return next;
}

export function editedWorldBook(input: unknown, now: string, existing?: WorldBook): WorldBook {
  const raw = isObject(input) ? input : {};
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(raw, key);
  const next: WorldBook = existing
    ? { ...existing, updatedAt: now }
    : { id: "", name: "", description: "", entries: [], importedAt: now, fileName: "", updatedAt: now };
  if (has("name") || !existing) next.name = line(raw.name, 120);
  if (!next.name) throw new CardError("invalid_book", "世界书需要名称");
  if (has("description")) next.description = text(raw.description, 2000);
  if (has("entries")) next.entries = editedEntries(raw.entries);
  if (!existing) next.id = contentId(next.name, `${now}\u0000${randomHex(8)}`);
  return next;
}

function decodeBase64ToUtf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

async function pngBufferToAvatarDataUrl(buffer: ArrayBuffer): Promise<string | undefined> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") return undefined;
  try {
    const blob = new Blob([buffer], { type: "image/png" });
    const bitmap = await createImageBitmap(blob);
    const maxDim = 256;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return undefined;
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const webp = canvas.toDataURL("image/webp", 0.82);
    if (webp.length <= 64 * 1024 && /^data:image\/webp;base64,/.test(webp)) return webp;
    const jpeg = canvas.toDataURL("image/jpeg", 0.8);
    if (jpeg.length <= 64 * 1024 && /^data:image\/jpeg;base64,/.test(jpeg)) return jpeg;
  } catch {
    return undefined;
  }
  return undefined;
}

export async function extractCardFromPng(buffer: ArrayBuffer): Promise<{ cardJson: string; avatarDataUrl?: string }> {
  const bytes = new Uint8Array(buffer);
  const magic = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 32 || magic.some((b, i) => bytes[i] !== b)) {
    throw new CardError("invalid_png", "文件不是合法的 PNG 图片");
  }
  const view = new DataView(buffer);
  let offset = 8;
  let ccv3Json: string | null = null;
  let charaJson: string | null = null;
  const ascii = new TextDecoder("latin1");

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = ascii.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (type === "tEXt") {
      const chunkData = bytes.subarray(dataStart, dataEnd);
      const sep = chunkData.indexOf(0);
      if (sep > 0) {
        const keyword = ascii.decode(chunkData.subarray(0, sep)).trim().toLowerCase();
        if (keyword === "ccv3" || keyword === "chara") {
          const valB64 = ascii.decode(chunkData.subarray(sep + 1));
          const decoded = decodeBase64ToUtf8(valB64);
          if (keyword === "ccv3") ccv3Json = decoded;
          else charaJson = decoded;
        }
      }
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  const cardJson = ccv3Json || charaJson;
  if (!cardJson) {
    throw new CardError("no_card_metadata", "PNG 图片中未找到 chara / ccv3 角色卡数据");
  }
  const avatarDataUrl = await pngBufferToAvatarDataUrl(buffer);
  return { cardJson, avatarDataUrl };
}
