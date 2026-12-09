/**
 * The engine catalog, family table and verified runs: data files resolved into typed profiles.
 */
import engineData from "./data/engines.json" with { type: "json" };
import familyData from "./data/families.json" with { type: "json" };
import verifiedData from "./data/verified.json" with { type: "json" };
import type { EngineProfile, Overhead } from "./types.ts";

type RawEngine = Omit<EngineProfile, "kvTypes" | "overhead"> & { kv: string; overhead: string };

const overheads = engineData.overheads as Record<string, Overhead>;
const kvSets = engineData.kvSets as Record<string, EngineProfile["kvTypes"]>;

export const ENGINES: EngineProfile[] = (engineData.engines as unknown as RawEngine[]).map(({ kv, overhead, ...rest }) => {
  const table = overheads[overhead], kvTypes = kvSets[kv];
  if (!table || !kvTypes) throw new Error(`engine ${rest.id}: unknown overhead or KV set`);
  return { ...rest, kvTypes, overhead: table };
});

export const CATALOG_CHECKED_AT: string = engineData.checkedAt;

export function engineById(id: string): EngineProfile | undefined { return ENGINES.find((e) => e.id === id); }

interface FamilyRow { arch: string; label: string; engines: string[]; source: string }
const FAMILIES = familyData.rows as FamilyRow[];

/** Does a family-scoped engine read this architecture? */
export function familyReads(engine: string, arch: string | null): boolean {
  return !!arch && FAMILIES.some((f) => f.arch === arch && f.engines.includes(engine));
}

export function familyLabel(arch: string | null): string | null {
  return FAMILIES.find((f) => f.arch === arch)?.label ?? null;
}

/** Specialist engines that list this family, in the table's order. */
export function specialistsFor(arch: string | null): string[] {
  return FAMILIES.find((f) => f.arch === arch)?.engines ?? [];
}

interface VerifiedEntry { engine: string; sha256: string; evidence: string }
const VERIFIED = (verifiedData.entries as VerifiedEntry[]);

export function isVerified(engine: string, sha256s: Array<string | null | undefined>): boolean {
  return sha256s.some((sha) => !!sha && VERIFIED.some((v) => v.engine === engine && v.sha256 === sha));
}
