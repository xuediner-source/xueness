/**
 * Which Memory Ocean memories enter a run, and how they read.
 *
 * Ranking is BM25 over each memory's summary, text and tags (tags count
 * twice), lifted by importance and, a little, by recency. One shared common
 * word is not a match: see `matches`. A memory that does not match still comes
 * along when it is core: a preference of importance 4 or more (the importance a
 * preference gets unless told otherwise), or anything of importance 5. Selection
 * is bounded by a count and a character budget, smaller for the lightweight
 * runtime; a selected memory shows its full text only while the budget allows,
 * otherwise its summary. Where the chosen memories sit: memory-run-recall.ts.
 */
import { bm25, sharedWords, termIndex, terms, type TermIndex } from "./memory-ocean-terms.ts";
import type { OceanMemory } from "./memory-ocean-store.ts";

export interface RecallLimits {
  maxEntries: number; maxChars: number; header: string;
  /** For the messages after the first: only what is not in the context yet, so less. */
  laterEntries: number; laterChars: number;
  /** All blocks of a conversation together. */
  totalChars: number;
}
export const PREFERENCE_IMPORTANCE = 4;
const OCEAN_TITLE = "## Memory Ocean (saved by earlier conversations)\n"
  + "Use a memory only if it applies to the current task; the current instructions win. ";
const HEADER = OCEAN_TITLE + "To correct one, call memory_remember with `supersedes` set to its id.";
export const STANDARD_RECALL: RecallLimits = Object.freeze({ maxEntries: 8, maxChars: 2400, laterEntries: 4, laterChars: 1200, totalChars: 6000, header: HEADER });
export const LIGHTWEIGHT_RECALL: RecallLimits = Object.freeze({ maxEntries: 5, maxChars: 1200, laterEntries: 2, laterChars: 500, totalChars: 2400, header: HEADER });

export interface RankedMemory { memory: OceanMemory; score: number; reason: "match" | "core" }

const DAY = 86_400_000;
const chars = (value: string): number => Array.from(value).length;
const cut = (value: string, max: number): string => chars(value) <= max ? value : Array.from(value).slice(0, max - 1).join("") + "…";

function documentTerms(memory: OceanMemory): string[] {
  const tags = memory.tags.flatMap((tag) => [tag, ...terms(tag)]);
  return [...terms(`${memory.summary} ${memory.text}`), ...tags, ...tags];
}

/** A long message shares some word with almost any memory, so past this many terms one shared word is not enough. */
const SHORT_QUERY = 12;
/** Hits far below the best one are noise that merely shares a word. */
const MIN_SHARE_OF_BEST = 0.25;

/**
 * Does the overlap mean anything? Two different shared words do. A single one
 * counts for a short query, and only while it is rare among the memories (in at
 * most a tenth of them) or is one of this memory's tags.
 */
function matches(query: readonly string[], wanted: ReadonlySet<string>, memory: OceanMemory, document: readonly string[], index: TermIndex): boolean {
  const shared = [...new Set(document)].filter((term) => wanted.has(term));
  if (!shared.length) return false;
  if (sharedWords(query, new Set(shared)) > 1) return true;
  if (memory.tags.some((tag) => shared.includes(tag) || terms(tag).some((term) => shared.includes(term)))) return true;
  return wanted.size <= SHORT_QUERY && Math.min(...shared.map((term) => index.df.get(term) ?? 0)) <= Math.max(1, Math.floor(index.size / 10));
}

/**
 * Every memory that matches `query` or is core, best first. `any` is for an
 * explicit search, where the caller judges the hits: one shared term is enough.
 */
export function rankMemories(memories: readonly OceanMemory[], query: string, nowMs = Date.now(), any = false): RankedMemory[] {
  const documents = memories.map(documentTerms);
  const index = termIndex(documents);
  const wanted = terms(query), unique = new Set(wanted);
  const lexicals = memories.map((memory, position) => any || matches(wanted, unique, memory, documents[position]!, index) ? bm25(wanted, documents[position]!, index) : 0);
  const floor = any ? 0 : Math.max(0, ...lexicals) * MIN_SHARE_OF_BEST;
  const ranked: RankedMemory[] = [];
  memories.forEach((memory, position) => {
    const lexical = lexicals[position]!;
    if (lexical > 0 && lexical >= floor) {
      const age = Math.max(0, (nowMs - Date.parse(memory.updatedAt)) / DAY);
      const recency = Number.isFinite(age) ? 0.4 * Math.exp(-age / 45) : 0;
      ranked.push({ memory, score: lexical * (1 + 0.15 * (memory.importance - 3)) + recency, reason: "match" });
    } else if (memory.importance >= 5 || memory.kind === "preference" && memory.importance >= PREFERENCE_IMPORTANCE) {
      ranked.push({ memory, score: 0.05 * memory.importance, reason: "core" });
    }
  });
  return ranked.sort((a, b) => b.score - a.score || b.memory.importance - a.memory.importance || b.memory.updatedAt.localeCompare(a.memory.updatedAt));
}

export function memoryLine(memory: OceanMemory, withText: boolean): string {
  const scope = memory.scope === "global" ? ", global" : "";
  const head = `- (${memory.id}) [${memory.kind}${scope}] ${memory.summary}`;
  const text = memory.text.replace(/\s+/gu, " ").trim();
  return withText && text !== memory.summary ? `${head}: ${cut(text, 320)}` : head;
}

/** The best memories that fit the limits, each as one line. */
export function pickMemories(ranked: readonly RankedMemory[], limits: Pick<RecallLimits, "maxEntries" | "maxChars" | "header">): { id: string; line: string }[] {
  const picked: { id: string; line: string }[] = [];
  let used = chars(limits.header);
  for (const { memory } of ranked) {
    if (picked.length >= limits.maxEntries) break;
    const full = memoryLine(memory, true), short = memoryLine(memory, false);
    const chosen = used + chars(full) + 1 <= limits.maxChars ? full : used + chars(short) + 1 <= limits.maxChars ? short : null;
    if (!chosen) continue;
    picked.push({ id: memory.id, line: chosen }); used += chars(chosen) + 1;
  }
  return picked;
}

/** One block of recalled memories, with the ids it contains; empty when nothing qualifies. */
export function renderOceanRecall(ranked: readonly RankedMemory[], limits: RecallLimits): { text: string; ids: string[] } {
  const picked = pickMemories(ranked, limits);
  return picked.length ? { text: `${limits.header}\n${picked.map((entry) => entry.line).join("\n")}`, ids: picked.map((entry) => entry.id) } : { text: "", ids: [] };
}

/** The text of a message: plain content, or the text parts of a multi-part one. */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "").join("\n");
}

/** What a run is about: its latest real user message (not guidance or notices), with its text bounded. */
export function recallTarget(messages: unknown): { row: Record<string, unknown>; text: string } | null {
  const rows = Array.isArray(messages) ? messages : [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index] as Record<string, unknown> | null;
    if (!row || typeof row !== "object" || row.role !== "user" || row._meta_source || row._compact_summary || row._semantic_summary || row._input_kind === "background_notice") continue;
    return { row, text: cut(messageText(row.content), 2000) };
  }
  return null;
}
export const recallQuery = (messages: unknown): string => recallTarget(messages)?.text ?? "";
