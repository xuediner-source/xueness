/**
 * Starter picks (`providers.local_deploy`): which models a machine should run, straight from its
 * hardware, with no network request. The flow is Plinth's (`plinth-hub/src/catalog.rs` `starters`,
 * `plinth-desktop` roles; Apache-2.0): only architectures the released llama.cpp loads, every
 * quantisation planned, the best one kept per model, then a few offered with different roles.
 * Order is Xueness's: quality.ts instead of parameter count, and a context long enough for an agent.
 */
import { archTraits, LLAMA_CPP_TAG } from "./arch.ts";
import { candidatesOf, MIN_CONTEXT, speedAt, strength, toPick, type Candidate, type Ranked, type StarterPick, type StarterRole } from "./starter-plan.ts";
import { rankCandidates } from "./quality.ts";
import { profileQuality } from "./recommend.ts";
import { profilesOf, type StarterCatalog } from "./starter-catalog.ts";
import type { Hardware, Note } from "./types.ts";

const GOOD_CONTEXT = 32_768;

/** `slow`: a file fits, but every one would answer too slowly to use. */
export interface MissedModel { model: string; title: string; repo: string; needBytes: number; why: "memory" | "slow" }

export interface StarterResult {
  hardware: Hardware;
  catalog: { generatedAt: string; refreshedAt: string | null; models: number; files: number; llamaCpp: string };
  /** recommended / faster / stronger, in that order; fewer when the machine has no such choice. */
  picks: StarterPick[];
  more: StarterPick[];
  /** Models none of whose files are usable here with 16K context, by their smallest file. */
  outOfReach: MissedModel[];
  /** Models whose architecture no released llama.cpp loads yet. */
  waiting: Array<MissedModel & { arch: string }>;
  notes: Note[];
}

/** The best file of each model, best model first. */
export function bestPerModel(list: Candidate[]): Ranked[] {
  const seen = new Set<string>();
  return rankCandidates(list).filter((c) => { const key = c.quality.model ?? c.entry.repo; if (seen.has(key)) return false; seen.add(key); return true; });
}

export interface Chosen { recommended: Ranked | null; faster: Ranked | null; stronger: Ranked | null }

/**
 * recommended: the best that answers at a usable speed with 32K, relaxed step by step when nothing does.
 * faster: everything on the card when the first pick is not, else at most half its cost per token; at least
 *   60 % of its quality. stronger: at least 3 % better, however slow short of reading from the drive.
 */
export function pickStarters(all: Candidate[]): Chosen {
  const usable = all.filter((c) => c.plan.speed !== "very_slow");
  const steps: Array<(c: Candidate) => boolean> = [
    (c) => speedAt(c) <= 1 && !c.plan.tight && c.ctx >= GOOD_CONTEXT,
    (c) => speedAt(c) <= 1 && !c.plan.tight,
    (c) => speedAt(c) <= 1,
    () => true,
  ];
  let recommended: Ranked | null = null;
  for (const ok of steps) { recommended = bestPerModel(usable.filter(ok))[0] ?? null; if (recommended) break; }
  if (!recommended) return { recommended: null, faster: null, stronger: null };
  const main = recommended;
  const other = usable.filter((c) => c.quality.model !== main.quality.model && !c.plan.tight);
  const worth = other.filter((c) => c.quality.score! >= main.quality.score! * 0.6 && c.ctx >= Math.min(main.ctx, GOOD_CONTEXT));
  const onCard = speedAt(main) > 0 ? worth.filter((c) => speedAt(c) === 0) : [];
  const faster = bestPerModel(onCard.length ? onCard : worth.filter((c) => speedAt(c) <= speedAt(main) && c.cost <= main.cost / 2))[0] ?? null;
  const strong = bestPerModel(other.filter((c) => c.quality.model !== faster?.quality.model && strength(c) > strength(main) * 1.03));
  return { recommended, faster, stronger: strong.sort((a, b) => strength(b) - strength(a))[0] ?? null };
}

export function starters(catalog: StarterCatalog, hw: Hardware, moreCount = 9): StarterResult {
  const all: Candidate[] = [], reach = new Set<string>();
  const missed = new Map<string, MissedModel>(), waiting = new Map<string, MissedModel & { arch: string }>();
  for (const entry of catalog.entries) {
    const smallest = profilesOf(entry).find((p) => profileQuality(p, { kind: "hf", repo: entry.repo }).score !== null);
    const q = smallest ? profileQuality(smallest, { kind: "hf", repo: entry.repo }) : null;
    if (!smallest || !q?.model || !q.capability) continue;
    const row: MissedModel = { model: q.model, title: q.capability.label, repo: entry.repo, needBytes: smallest.weights.total, why: "memory" };
    if (!archTraits(entry.arch).known) { waiting.set(q.model, { ...row, arch: entry.arch ?? "?" }); continue; }
    const planned = candidatesOf(entry, hw), mine = planned.filter((c) => c.plan.speed !== "very_slow");
    if (planned.length) row.why = "slow";
    all.push(...mine);
    if (mine.length) reach.add(q.model);
    else if (row.needBytes < (missed.get(q.model)?.needBytes ?? Infinity)) missed.set(q.model, row);
  }
  const { recommended, faster, stronger } = pickStarters(all);
  const chosen: Array<[Ranked, StarterRole]> = [];
  if (recommended) chosen.push([recommended, "recommended"]);
  if (faster) chosen.push([faster, "faster"]);
  if (stronger) chosen.push([stronger, "stronger"]);
  const used = new Set(chosen.map(([c]) => c.quality.model));
  const more = bestPerModel(all.filter((c) => !used.has(c.quality.model))).slice(0, moreCount);
  const notes: Note[] = [];
  if (!recommended) notes.push({ code: "starters_none", params: { ctx: MIN_CONTEXT / 1024 } });
  else if (!hw.gpus.some((g) => !g.integrated) && !hw.unifiedMemory) notes.push({ code: "starters_no_card" });
  const outOfReach = [...missed.values()].filter((m) => !reach.has(m.model)).sort((a, b) => a.needBytes - b.needBytes);
  return {
    hardware: hw,
    catalog: { generatedAt: catalog.generatedAt, refreshedAt: catalog.refreshedAt ?? null, models: reach.size + outOfReach.length + waiting.size, files: catalog.entries.reduce((a, e) => a + e.variants.length, 0), llamaCpp: LLAMA_CPP_TAG },
    picks: chosen.map(([c, role]) => toPick(c, role, hw)), more: more.map((c) => toPick(c, "more", hw)), outOfReach, waiting: [...waiting.values()], notes,
  };
}
