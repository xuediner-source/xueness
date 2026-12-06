/**
 * SillyTavern / DZMM import & export builders for Mobile Tavern:
 * character cards (PNG / JSON), worldbooks (JSON), presets (JSON), personas (JSON),
 * and story transcripts (Markdown novel, SillyTavern JSONL, Xueness Portable JSON).
 */
import { loadOlderConversationPage, mergeTimelineRowsByIdentity, type TimelineRow } from "../../../xuenessWorkbench";
import { loadOptionalFrontend } from "../../extensions/optionalFrontend";
import { projectSnapshotTimelineRows } from "../../sessions/paneConversation";
import { parseRoleplayReply } from "../../sessions/roleplayReply";
import { requestGet, sessionPath } from "../../sessions/sessionHttp";
import type { ConversationPresentation } from "../../sessions/conversationTypes";
import { loadMobileSnapshot } from "./mobileApi";
import { saveMobileFile } from "./mobileDownload";
import type { PortableSessionPayload, TavernBookEntry, TavernCharacter, TavernPersona, TavernPreset, TavernSectionId } from "./mobileTavernApi";

export type TranscriptMessage = { role: "user" | "assistant"; content: string };
export type StoryExportFormat = "md" | "jsonl" | "portable";
export type TranscriptExportData = {
  title: string; characterName: string; userName: string;
  opening?: string | null; messages: TranscriptMessage[]; createdAt?: string;
};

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

function decodeBase64Utf8(raw: string): string {
  const binary = atob(raw.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function fallbackPngCardJson(bytes: Uint8Array): string | null {
  if (bytes.length < 33 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let foundV2: string | null = null;
  for (let offset = 8; offset + 12 <= bytes.length;) {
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
    ctx.drawImage(bitmap, (size - width) / 2, 0, width, bitmap.height * scale);
    bitmap.close();
    for (const [type, quality] of [["image/webp", 0.82], ["image/jpeg", 0.8], ["image/jpeg", 0.6]] as const) {
      const url = canvas.toDataURL(type, quality);
      if (url.startsWith(`data:${type}`) && url.length <= 64 * 1024) return url;
    }
  } catch { /* avatar optional */ }
  return undefined;
}

export async function readCharacterCardFile(file: File): Promise<{ card: string; avatar?: string }> {
  if (file.type !== "image/png" && !/\.png$/i.test(file.name)) return { card: await file.text() };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let card: string | null = null;
  try {
    const mod = await loadOptionalFrontend("tavern");
    if (typeof mod.cardJsonFromPng === "function") card = await (mod.cardJsonFromPng as (data: Uint8Array) => Promise<string | null>)(bytes);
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
    probability: entry.probability ?? 100, useProbability: entry.probability !== undefined,
    ...(entry.caseSensitive != null ? { case_sensitive: entry.caseSensitive } : {}),
    ...(entry.matchWholeWords != null ? { match_whole_words: entry.matchWholeWords } : {}),
    prevent_recursion: entry.preventRecursion === true,
  };
}

export function buildCharacterJson(character: TavernCharacter): string {
  const data = {
    name: character.name, description: character.description, personality: character.personality, scenario: character.scenario,
    first_mes: character.firstMessage, mes_example: character.exampleMessages, creator_notes: character.creatorNotes,
    system_prompt: character.systemPrompt, post_history_instructions: character.postHistoryInstructions,
    alternate_greetings: character.alternateGreetings, tags: character.tags, creator: character.creator, character_version: "", extensions: {},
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

export async function buildCharacterPng(character: TavernCharacter): Promise<Blob> {
  const size = 400;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  if (character.avatar) {
    const img = new Image();
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("picture unreadable")); img.src = character.avatar!; });
    ctx.drawImage(img, 0, 0, size, size);
  } else {
    let hash = 0;
    for (const ch of character.name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
    ctx.fillStyle = `hsl(${hash % 360} 32% 82%)`; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = `hsl(${hash % 360} 30% 28%)`; ctx.font = "600 180px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(Array.from(character.name.trim())[0]?.toUpperCase() ?? "?", size / 2, size / 2 + 8);
  }
  const drawn = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error("png failed"))), "image/png"));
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
  out.set(png.subarray(0, end)); out.set(chunk, end); out.set(png.subarray(end), end + chunk.length);
  return new Blob([out], { type: "image/png" });
}

export function buildWorldbookJson(book: { name: string; description: string; entries: TavernBookEntry[] }): string {
  const entries: Record<string, unknown> = {};
  book.entries.forEach((entry, uid) => {
    entries[uid] = {
      uid, key: entry.keys, keysecondary: entry.secondary, comment: entry.comment, content: entry.content,
      constant: entry.constant, selective: entry.secondary.length > 0, selectiveLogic: LOGIC_INDEX[entry.selectiveLogic ?? "and_any"], order: entry.order,
      position: entry.position === "at_depth" ? 4 : entry.position === "after" ? 1 : 0,
      ...(entry.position === "at_depth" ? { depth: entry.depth ?? 4, role: entry.role === "user" ? 1 : entry.role === "assistant" ? 2 : 0 } : {}),
      ...(entry.scanDepth != null ? { scanDepth: entry.scanDepth } : {}),
      ...(entry.ignoreBudget === true ? { ignoreBudget: true } : {}),
      disable: !entry.enabled, probability: entry.probability ?? 100, useProbability: entry.probability !== undefined,
      caseSensitive: entry.caseSensitive ?? null, matchWholeWords: entry.matchWholeWords ?? null, preventRecursion: entry.preventRecursion === true,
    };
  });
  return JSON.stringify({ name: book.name, description: book.description, entries }, null, 2);
}

export function buildPresetJson(preset: TavernPreset): string {
  const prompts: Record<string, unknown>[] = [];
  const order: { identifier: string; enabled: boolean }[] = [];
  for (const section of preset.sections) {
    const meta = SECTION_TO_ST[section.id];
    if (!meta) continue;
    prompts.push({ identifier: meta.identifier, name: meta.name, role: "system", system_prompt: true, ...(meta.marker ? { marker: true } : {}), content: section.id === "main" ? preset.mainPrompt : "", enabled: section.enabled });
    order.push({ identifier: meta.identifier, enabled: section.enabled });
  }
  prompts.push({ identifier: "chatHistory", name: "Chat History", marker: true, role: "system", content: "", enabled: true });
  order.push({ identifier: "chatHistory", enabled: true });
  if (preset.postHistory.trim()) {
    prompts.push({ identifier: "jailbreak", name: "Post-History Instructions", role: "system", system_prompt: true, content: preset.postHistory, enabled: true });
    order.push({ identifier: "jailbreak", enabled: true });
  }
  const doc: Record<string, unknown> = {
    name: preset.name, prompts, prompt_order: [{ character_id: 100001, order }],
    ...(preset.sampling?.temperature != null ? { temperature: preset.sampling.temperature } : {}),
    ...(preset.sampling?.topP != null ? { top_p: preset.sampling.topP } : {}),
    ...(preset.sampling?.maxOutputTokens != null ? { openai_max_tokens: preset.sampling.maxOutputTokens } : {}),
    ...(preset.sampling?.reasoningEffort ? { reasoning_effort: preset.sampling.reasoningEffort } : {}),
  };
  return JSON.stringify(doc, null, 2);
}

export function buildPersonaJson(persona: TavernPersona): string {
  return JSON.stringify({
    name: persona.name, description: persona.description,
    ...(persona.avatar ? { avatar: persona.avatar } : {}),
    ...(persona.characterIds?.length ? { characterIds: persona.characterIds } : {}),
  }, null, 2);
}

export function parsePersonaImportJson(json: string): Omit<TavernPersona, "id" | "updatedAt">[] {
  let raw: unknown;
  try { raw = JSON.parse(json.replace(/^\uFEFF/, "")); }
  catch { throw Object.assign(new Error("invalid_json"), { code: "invalid_json" }); }
  const out: Omit<TavernPersona, "id" | "updatedAt">[] = [];
  const pushOne = (item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) return;
    const description = typeof rec.description === "string" ? rec.description : "";
    const avatar = typeof rec.avatar === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(rec.avatar) ? rec.avatar : undefined;
    const characterIds = Array.isArray(rec.characterIds) ? rec.characterIds.filter((x): x is string => typeof x === "string") : undefined;
    out.push({ name, description, ...(avatar ? { avatar } : {}), ...(characterIds?.length ? { characterIds } : {}) });
  };
  if (Array.isArray(raw)) raw.forEach(pushOne);
  else if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    if (rec.persona && typeof rec.persona === "object") pushOne(rec.persona);
    else if (typeof rec.name === "string") pushOne(rec);
    else if (rec.personas && typeof rec.personas === "object" && !Array.isArray(rec.personas)) {
      const descs = (rec.persona_descriptions && typeof rec.persona_descriptions === "object" ? rec.persona_descriptions : {}) as Record<string, { description?: unknown }>;
      for (const [key, nameVal] of Object.entries(rec.personas as Record<string, unknown>)) {
        if (typeof nameVal !== "string" || !nameVal.trim()) continue;
        out.push({ name: nameVal.trim(), description: typeof descs[key]?.description === "string" ? String(descs[key]!.description) : "" });
      }
    }
  }
  if (!out.length) throw Object.assign(new Error("invalid_persona"), { code: "invalid_persona" });
  return out;
}

export function buildTranscriptMarkdown(data: TranscriptExportData, opts?: { stripMeta?: boolean }): string {
  const charName = data.characterName.trim() || "Character";
  const userName = data.userName.trim() || "User";
  const stripMeta = opts?.stripMeta === true;
  const blocks: string[] = [`# ${data.title.trim() || charName}`];
  if (data.opening?.trim()) blocks.push(`**${charName}**\n\n${data.opening.trim()}`);
  for (const msg of data.messages) {
    const raw = msg.content.trim();
    if (!raw) continue;
    const text = msg.role === "assistant" && stripMeta ? parseRoleplayReply(raw, { statusPanel: true, suggestions: true }).body.trim() || raw : raw;
    blocks.push(`**${msg.role === "user" ? userName : charName}**\n\n${text}`);
  }
  return `${blocks.join("\n\n---\n\n")}\n`;
}

export function buildTranscriptJsonl(data: TranscriptExportData): string {
  const charName = data.characterName.trim() || "Character";
  const userName = data.userName.trim() || "User";
  const stamp = data.createdAt ?? new Date().toISOString();
  const lines = [JSON.stringify({ user_name: userName, character_name: charName, create_date: stamp })];
  if (data.opening?.trim()) lines.push(JSON.stringify({ name: charName, is_user: false, is_system: false, send_date: stamp, mes: data.opening.trim() }));
  for (const msg of data.messages) {
    if (!msg.content.trim()) continue;
    lines.push(JSON.stringify({ name: msg.role === "user" ? userName : charName, is_user: msg.role === "user", is_system: false, mes: msg.content }));
  }
  return `${lines.join("\n")}\n`;
}

async function loadMessagesViaSnapshotPagination(sessionId: string, signal?: AbortSignal): Promise<{ title: string; presentation: ConversationPresentation | null; messages: TranscriptMessage[] }> {
  const snapshot = await loadMobileSnapshot(sessionId, signal);
  let merged: TimelineRow[] = projectSnapshotTimelineRows(snapshot, false);
  let cursor = snapshot.window?.start ?? 0;
  let hasOlder = Boolean(snapshot.window?.hasOlder);
  const revision = snapshot.window?.messageRevision ?? "";
  for (let pages = 0; hasOlder && cursor > 0 && revision && pages < 50; pages += 1) {
    const older = await loadOlderConversationPage(sessionId, cursor, revision, signal);
    if (!older.ok || !older.value.window) break;
    merged = mergeTimelineRowsByIdentity(projectSnapshotTimelineRows(older.value, false), merged);
    if (older.value.window.start >= cursor) break;
    cursor = older.value.window.start;
    hasOlder = older.value.window.hasOlder;
  }
  const messages: TranscriptMessage[] = [];
  for (const row of merged) {
    if (row.kind !== "user" && row.kind !== "assistant") continue;
    const content = (row.displayText ?? row.text).trim();
    if (content) messages.push({ role: row.kind, content });
  }
  return { title: snapshot.session.title || snapshot.session.task || "story", presentation: snapshot.session.presentation ?? null, messages };
}

export async function exportStoryTranscript(opts: {
  sessionId: string; format: StoryExportFormat; stripMeta?: boolean;
  title?: string; presentation?: ConversationPresentation | null; signal?: AbortSignal;
}): Promise<string> {
  const { sessionId, format, stripMeta = false, signal } = opts;
  if (format === "portable") {
    const payload = await requestGet<{ portableSession: PortableSessionPayload }>(sessionPath(sessionId, "/export"), signal);
    const fileName = `${opts.title || payload.portableSession.title || "story"}.json`;
    await saveMobileFile(fileName, JSON.stringify(payload.portableSession, null, 2), "application/json");
    return fileName;
  }
  let presentation = opts.presentation ?? null;
  let title = opts.title ?? "";
  let messages: TranscriptMessage[] = [];
  try {
    const [exported, snap] = await Promise.all([
      requestGet<{ portableSession: PortableSessionPayload }>(sessionPath(sessionId, "/export"), signal),
      presentation ? Promise.resolve(null) : loadMobileSnapshot(sessionId, signal).catch(() => null),
    ]);
    messages = exported.portableSession.messages;
    title = title || exported.portableSession.title || snap?.session.title || "story";
    presentation = presentation ?? snap?.session.presentation ?? null;
  } catch {
    const full = await loadMessagesViaSnapshotPagination(sessionId, signal);
    messages = full.messages; title = title || full.title; presentation = presentation ?? full.presentation;
  }
  const data: TranscriptExportData = {
    title: title || presentation?.assistant.name || "story",
    characterName: presentation?.assistant.name || title || "Character",
    userName: presentation?.user?.name || "User",
    opening: presentation?.opening?.text ?? null,
    messages,
  };
  const fileName = format === "md" ? `${data.title}.md` : `${data.title}.jsonl`;
  await saveMobileFile(fileName, format === "md" ? buildTranscriptMarkdown(data, { stripMeta }) : buildTranscriptJsonl(data), format === "md" ? "text/markdown" : "application/x-ndjson");
  return fileName;
}
