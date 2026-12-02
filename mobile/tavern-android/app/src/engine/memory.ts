import { newId, sha256HexSync } from "./hash.ts";
import { MEMORY_KINDS, MEMORY_MODES, type MemoryEntry, type MemoryKind, type MemoryMode, type StoryMemory } from "./types.ts";

type Row = Record<string, unknown>;
export const DEFAULT_INTERVAL = 4;
export const MAX_MEMORY_ENTRIES = 80;
const MAX_AUTO = 40;
const MAX_TEXT = 240;
const MAX_TURNS_PER_JOB = 12;
const JOB_CHARS = 24_000;

const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const oneLine = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
const whole = (value: unknown): number => Math.max(0, Math.trunc(Number(value) || 0));
export const clampInterval = (value: unknown): number => Math.max(2, Math.min(20, Math.trunc(Number(value) || DEFAULT_INTERVAL)));

const LABELS: Readonly<Record<"zh" | "en", Record<MemoryKind, string>>> = {
  zh: { event: "事件", relation: "关系", promise: "约定", item: "物品", fact: "事实" },
  en: { event: "event", relation: "relationship", promise: "promise", item: "item", fact: "fact" },
};

export interface StoryTurn {
  turn: number;
  user: string;
  reply: string;
}

export interface MemoryJobPlan {
  prompt: { role: "system" | "user"; content: string }[];
  maxOutputTokens: number;
  reasoningEffort: "none";
  throughTurn: number;
  expectedBaseHashes: string[];
  newHashes: string[];
  chinese: boolean;
}

export function emptyMemory(id: string): StoryMemory {
  return {
    id,
    title: "story memory",
    mode: "auto",
    interval: DEFAULT_INTERVAL,
    entries: [],
    turnHashes: [],
    coveredTurns: 0,
    updatedAt: null,
    lastError: null,
    failures: 0,
  };
}

export function normalizeMemoryEntry(raw: unknown, fallback: "auto" | "user", maxTurn = Number.MAX_SAFE_INTEGER): MemoryEntry | null {
  if (!isObject(raw)) return null;
  const text = oneLine(raw.text, MAX_TEXT);
  if (!text) return null;
  const kind = (MEMORY_KINDS as readonly string[]).includes(String(raw.kind)) ? (raw.kind as MemoryKind) : "fact";
  const source = raw.source === "user" || raw.source === "auto" ? raw.source : fallback;
  const id = typeof raw.id === "string" && /^mem_[0-9a-f]{12}$/.test(raw.id) ? raw.id : newId("mem");
  return { id, kind, text, turn: Math.min(maxTurn, whole(raw.turn)), source };
}

export function normalizeMemory(raw: unknown, id: string): StoryMemory {
  const base = emptyMemory(id);
  if (!isObject(raw)) return base;
  const turnHashes = Array.isArray(raw.turnHashes)
    ? raw.turnHashes.filter((h): h is string => typeof h === "string" && /^[0-9a-f]{8}$/.test(h)).slice(0, 10_000)
    : [];
  return {
    ...base,
    turnHashes,
    coveredTurns: turnHashes.length,
    mode: (MEMORY_MODES as readonly string[]).includes(String(raw.mode)) ? (raw.mode as MemoryMode) : "auto",
    interval: clampInterval(raw.interval),
    entries: (Array.isArray(raw.entries) ? raw.entries : [])
      .map((entry) => normalizeMemoryEntry(entry, "user"))
      .filter((entry): entry is MemoryEntry => entry !== null)
      .slice(0, MAX_MEMORY_ENTRIES),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError.slice(0, 300) : null,
    failures: Math.min(99, whole(raw.failures)),
  };
}

export function storyTurns(messages: readonly { role: string; content: string }[]): StoryTurn[] {
  const turns: StoryTurn[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ turn: turns.length + 1, user: message.content, reply: "" });
    else if (message.role === "assistant" && turns.length) {
      const last = turns[turns.length - 1]!;
      last.reply = last.reply ? `${last.reply}\n\n${message.content}` : message.content;
    }
  }
  return turns;
}

const turnHash = (turn: StoryTurn): string => sha256HexSync(`${turn.user}\u0000${turn.reply}`).slice(0, 8);

export function memorySection(memory: StoryMemory, currentTurn: number, chinese: boolean): { title: string; text: string } | null {
  if (memory.mode === "off") return null;
  const kept = memory.entries.filter((entry) => entry.source === "user" || entry.turn < currentTurn).sort((a, b) => a.turn - b.turn);
  if (!kept.length) return null;
  const labels = LABELS[chinese ? "zh" : "en"];
  const lines = kept.map(
    (entry) => `- [${labels[entry.kind]}${entry.turn ? (chinese ? ` · 第${entry.turn}轮` : `, turn ${entry.turn}`) : ""}] ${entry.text}`
  );
  return chinese
    ? {
        title: "故事记忆",
        text: `这个故事到目前为止已经确立的事，按时间先后（与最近的对话不一致时，以最近的对话为准）：\n${lines.join("\n")}`,
      }
    : {
        title: "Story memory",
        text: `What this story has established so far, oldest first (where the recent chat differs, the recent chat wins):\n${lines.join("\n")}`,
      };
}

export const cleanStoryReplyForMemory = (text: string): string =>
  text
    .replace(/<StatusBlocks\b[^>]*>[\s\S]*?<\/StatusBlocks>/giu, "")
    .replace(/<details>\s*<summary>[^<]*(?:查看状态栏|查看异常状态栏|状态栏|Status panel)[\s\S]*?<\/details>/giu, "")
    .replace(/<Suggestions\b[^>]*>[\s\S]*?<\/Suggestions>/giu, "")
    .replace(/```(?:json)?[\s\S]*?"inventory"\s*:[\s\S]*?```/giu, "")
    .replace(/\n#{1,6}\s*(?:可选回复|Reply options|查看状态栏|异常状态监测|状态栏)[\s\S]*$/iu, "")
    .trim();

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export function parseMemoryReply(text: string, maxTurn: number): Omit<MemoryEntry, "id" | "source">[] | null {
  const body = text.replace(/<(think|thinking)\b[^>]*>[\s\S]*?<\/\1>/giu, "").replace(/```(?:json)?/giu, "").trim();
  let list: unknown[] | null = null;
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = body.indexOf(open);
    const end = body.lastIndexOf(close);
    if (start < 0 || end <= start) continue;
    try {
      const value: unknown = JSON.parse(body.slice(start, end + 1));
      list = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.entries) ? value.entries : null;
    } catch {
      /* try other delimiter */
    }
    if (list) break;
  }
  if (!list) return null;
  const seen = new Set<string>();
  const out: Omit<MemoryEntry, "id" | "source">[] = [];
  for (const raw of list) {
    const entry = normalizeMemoryEntry(raw, "auto", maxTurn);
    if (!entry || seen.has(entry.text)) continue;
    seen.add(entry.text);
    out.push({ kind: entry.kind, text: entry.text, turn: entry.turn });
    if (out.length >= MAX_AUTO) break;
  }
  return out;
}

const INSTRUCTIONS = `You keep the long-term memory of an ongoing roleplay story. You get the memory so far and the newest turns of the story. Reply with the complete, updated memory as JSON and nothing else.

Keep only what later scenes need: key events and decisions; how relationships stand and how they changed; promises, debts, secrets and plans; important items, armor/clothing condition and who holds them; cumulative injuries and other lasting changes; facts about people and places the story has established; where and when the story now is. Merge duplicates, rewrite an entry when it changed, and drop what no longer matters. Each entry is one short, concrete sentence that names who and what.

Format: {"entries":[{"kind":"event","text":"...","turn":3}]}
kind is one of event, relation, promise, item, fact. turn is the story turn the entry comes from. At most 30 entries, oldest first. Write the entries in the story's language.`;

export function planMemoryJob(
  currentMemory: StoryMemory,
  input: {
    character: string;
    user: string;
    chinese: boolean;
    opening: string;
    messages: readonly { role: string; content: string }[];
    force?: boolean;
  }
): { job: MemoryJobPlan | null; prunedMemory?: StoryMemory } {
  if (!input.force && currentMemory.mode !== "auto") {
    return { job: null };
  }
  const turns = storyTurns(input.messages);
  const completed = turns.length && !turns[turns.length - 1]!.reply.trim() ? turns.slice(0, -1) : turns;
  const hashes = completed.map(turnHash);
  let same = 0;
  while (same < currentMemory.turnHashes.length && same < hashes.length && currentMemory.turnHashes[same] === hashes[same]) {
    same += 1;
  }

  let workingMemory = currentMemory;
  let prunedMemory: StoryMemory | undefined;
  if (same < currentMemory.turnHashes.length) {
    const keep = (entry: MemoryEntry): boolean => entry.source === "user" || entry.turn <= same;
    workingMemory = {
      ...currentMemory,
      entries: currentMemory.entries.filter(keep),
      turnHashes: hashes.slice(0, same),
      coveredTurns: same,
      lastError: null,
      failures: 0,
    };
    prunedMemory = workingMemory;
  }

  if (!input.force && hashes.length - same < workingMemory.interval) {
    return { job: null, prunedMemory };
  }
  if (hashes.length <= same) {
    return { job: null, prunedMemory };
  }

  const batch: StoryTurn[] = [];
  let chars = 0;
  for (const turn of completed.slice(same)) {
    const cleanReply = cleanStoryReplyForMemory(turn.reply);
    const size = Math.min(turn.user.length, 800) + Math.min(cleanReply.length, 2400);
    if (batch.length && (batch.length >= MAX_TURNS_PER_JOB || chars + size > JOB_CHARS)) break;
    batch.push({ turn: turn.turn, user: turn.user, reply: cleanReply });
    chars += size;
  }
  const through = same + batch.length;
  const labels = LABELS.en;
  const known = workingMemory.entries.filter((entry) => entry.source === "user" || entry.turn <= same).sort((a, b) => a.turn - b.turn);
  const auto = known.filter((entry) => entry.source === "auto");
  const notes = known.filter((entry) => entry.source === "user");
  const lines = [`Story: ${input.character} and ${input.user} (the user plays ${input.user}).`];
  if (notes.length) {
    lines.push("", "Notes the user wrote (kept as they are; do not repeat them):", ...notes.map((entry) => `- ${entry.text}`));
  }
  lines.push(
    "",
    `Memory so far (through turn ${same}):`,
    ...(auto.length ? auto.map((entry) => `- [${labels[entry.kind]}, turn ${entry.turn}] ${entry.text}`) : ["(empty)"])
  );
  if (same === 0 && input.opening.trim()) {
    lines.push("", "Opening scene (turn 0):", cut(cleanStoryReplyForMemory(input.opening), 1500));
  }
  lines.push("", `New turns ${same + 1}-${through}:`);
  for (const turn of batch) {
    lines.push("", `[Turn ${turn.turn}]`, `${input.user}: ${cut(turn.user.trim(), 800)}`, `${input.character}: ${cut(turn.reply, 2400)}`);
  }
  const system = input.chinese ? `${INSTRUCTIONS}\n\n故事是中文的：每一条都用中文写，不超过 60 个字。` : INSTRUCTIONS;

  return {
    prunedMemory,
    job: {
      prompt: [
        { role: "system", content: system },
        { role: "user", content: lines.join("\n") },
      ],
      maxOutputTokens: 6000,
      reasoningEffort: "none",
      throughTurn: through,
      expectedBaseHashes: hashes.slice(0, same),
      newHashes: hashes.slice(0, through),
      chinese: input.chinese,
    },
  };
}

export function applyMemoryResult(latest: StoryMemory, plan: MemoryJobPlan, replyText: string | null, now = new Date().toISOString()): StoryMemory {
  if (latest.turnHashes.join() !== plan.expectedBaseHashes.join()) return latest;
  const parsed = replyText === null ? null : parseMemoryReply(replyText, plan.throughTurn);
  if (!parsed) {
    return {
      ...latest,
      failures: Math.min(99, latest.failures + 1),
      lastError: replyText === null ? "模型请求失败" : "记忆 JSON 解析失败",
    };
  }
  const userEntries = latest.entries.filter((entry) => entry.source === "user");
  const autoEntries: MemoryEntry[] = parsed.map((entry) => ({ ...entry, id: newId("mem"), source: "auto" }));
  return {
    ...latest,
    entries: [...autoEntries, ...userEntries].slice(0, MAX_MEMORY_ENTRIES),
    turnHashes: plan.newHashes,
    coveredTurns: plan.newHashes.length,
    updatedAt: now,
    lastError: null,
    failures: 0,
  };
}
