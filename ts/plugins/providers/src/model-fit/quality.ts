/**
 * How good a model file is: the base model's capability times the share a quantisation keeps.
 *
 * capability: one number per base model on a third-party scale (data/quality.json `scale`), read
 * from the site (anchor), bridged from benchmarks two models share (median ratio) or, for models the
 * site lists only on its newer Progress Index, interpolated between the models that have both.
 * retention: measured by the file's publisher when a table exists, else estimated from bits per
 * weight. Every value says which of the two it is and where it came from.
 */
import data from "./data/quality.json" with { type: "json" };

export interface QualitySource { id: string; title: string; url: string }
export type CapabilityBasis = "third_party" | "derived" | "interpolated";
export type RetentionBasis = "measured" | "vendor_estimate" | "estimate" | "unknown";

export interface Capability {
  model: string;
  label: string;
  value: number;
  basis: CapabilityBasis;
  setting: string | null;
  /** Models the bridge went through, this one first, the anchor last. */
  chain: string[];
  sources: QualitySource[];
}

export interface Retention {
  /** Share of the full-precision average kept, 0..1; null when nothing is known. */
  value: number | null;
  basis: RetentionBasis;
  /** The measured or vendor row that matched. */
  variant: string | null;
  label: string | null;
  /** Per-domain shares when measured (general, tools, coding_agent, task). */
  domains: Record<string, number> | null;
  /** The vendor's own closeness figures when it published no task scores. */
  evidence: Record<string, number> | null;
  bpw: number | null;
  sources: QualitySource[];
}

export interface QualityEstimate {
  model: string | null;
  capability: Capability | null;
  retention: Retention;
  /** capability × retention, on the capability scale; null when either is unknown. */
  score: number | null;
}

/** What is known about one file: free text to match (repo, file names, label), size facts. */
export interface QualityInput {
  text: string;
  bpw: number | null;
  paramsTotal?: number | null;
  moe?: boolean | null;
  /** Natively trained low-bit weights (BitNet and the like): the post-training curve does not apply. */
  nativeLowBit?: boolean;
}

type SourceRef = string | string[];
interface ModelRow { id: string; label: string; paramsB: number; activeB: number; moe: boolean; match: string[]; progress?: number; anchor?: { value: number; setting?: string; source: string }; bridge?: { to: string; source: SourceRef; pairs: Array<[string, number, number]> } }
interface VariantRow { model: string; id: string; label: string; match: string[]; bpw: number; bytes: number; source: string; domains?: Record<string, [number, number]>; evidence?: Record<string, number> }

const SOURCES = data.sources as Record<string, { title: string; url: string }>;
const MODELS = data.models as unknown as ModelRow[];
const MEASURED = data.measured as unknown as VariantRow[];
const VENDOR = data.vendorEstimates as unknown as VariantRow[];
const CURVE = data.curve as unknown as { refParamsB: number; sizeExponent: number; moeLossFactor: number; points: Array<[number, number]> };

export const QUALITY_SCALE: { id: string; label: string; url: string } = data.scale;
export const QUALITY_CHECKED_AT: string = data.checkedAt;

const source = (id: string): QualitySource => ({ id, ...(SOURCES[id] ?? { title: id, url: "" }) });
const sourcesOf = (ref: SourceRef): QualitySource[] => (Array.isArray(ref) ? ref : [ref]).map(source);
const hits = (patterns: string[], text: string): boolean => patterns.some((p) => new RegExp(p, "i").test(text));
const round = (n: number, d = 3): number => Math.round(n * 10 ** d) / 10 ** d;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The base model a file belongs to, by the first table row whose pattern matches. */
export function findModel(text: string): string | null {
  return MODELS.find((m) => hits(m.match, text))?.id ?? null;
}

export function modelInfo(id: string): { id: string; label: string; paramsB: number; activeB: number; moe: boolean } | null {
  const m = MODELS.find((x) => x.id === id);
  return m ? { id: m.id, label: m.label, paramsB: m.paramsB, activeB: m.activeB, moe: m.moe } : null;
}

const capCache = new Map<string, Capability | null>();

export function capabilityOf(id: string, seen: string[] = []): Capability | null {
  if (capCache.has(id)) return capCache.get(id)!;
  const m = MODELS.find((x) => x.id === id);
  let out: Capability | null = null;
  if (m?.anchor) {
    out = { model: m.id, label: m.label, value: m.anchor.value, basis: "third_party", setting: m.anchor.setting ?? null, chain: [m.id], sources: [source(m.anchor.source)] };
  } else if (m?.bridge && !seen.includes(id)) {
    const to = capabilityOf(m.bridge.to, [...seen, id]);
    if (to) {
      const ratio = median(m.bridge.pairs.map(([, mine, theirs]) => mine / theirs));
      out = { model: m.id, label: m.label, value: round(to.value * ratio, 2), basis: "derived", setting: null, chain: [m.id, ...to.chain], sources: [...sourcesOf(m.bridge.source), ...to.sources] };
    }
  } else if (m?.progress !== undefined) {
    out = { model: m.id, label: m.label, value: round(fromProgress(m.progress), 2), basis: "interpolated", setting: null, chain: [m.id], sources: [source(data.progressScale.source), source("aa")] };
  }
  capCache.set(id, out);
  return out;
}

let progressPoints: Array<[number, number]> | null = null;

/**
 * ESTIMATE: a Progress Index value on the capability scale, linear between the models that have both
 * numbers. Below the lowest of them the line through the four lowest points continues, never under 1.
 */
export function fromProgress(value: number): number {
  progressPoints ??= MODELS.filter((x) => x.progress !== undefined && (x.anchor || x.bridge))
    .map((x): [number, number] => [x.progress!, capabilityOf(x.id)?.value ?? 0]).filter(([, y]) => y > 0).sort((a, b) => a[0] - b[0]);
  const pts = progressPoints, last = pts[pts.length - 1]!, first = pts[0]!;
  if (value >= last[0]) return last[1];
  if (value <= first[0]) {
    const far = pts[Math.min(3, pts.length - 1)]!;
    return Math.max(1, first[1] - (first[0] - value) * ((far[1] - first[1]) / (far[0] - first[0])));
  }
  const i = pts.findIndex(([x]) => x >= value), [x1, y1] = pts[i - 1]!, [x2, y2] = pts[i]!;
  return y1 + ((y2 - y1) * (value - x1)) / (x2 - x1);
}

/** ESTIMATE: retention of ordinary post-training quantisation at `bpw` (see data/quality.json `curve`). */
export function curveRetention(bpw: number, paramsTotal: number | null = null, moe = false): number {
  const pts = CURVE.points;
  let base: number;
  if (bpw <= pts[0]![0]) base = pts[0]![1];
  else if (bpw >= pts[pts.length - 1]![0]) base = 1;
  else {
    const i = pts.findIndex(([b]) => b >= bpw), [b1, r1] = pts[i - 1]!, [b2, r2] = pts[i]!;
    base = r1 + ((r2 - r1) * (bpw - b1)) / (b2 - b1);
  }
  const paramsB = paramsTotal ? paramsTotal / 1e9 : CURVE.refParamsB;
  const size = Math.pow(CURVE.refParamsB / Math.max(0.5, paramsB), CURVE.sizeExponent);
  const loss = (1 - base) * size * (moe ? CURVE.moeLossFactor : 1);
  return round(Math.max(0, Math.min(1, 1 - loss)));
}

function measuredRetention(row: VariantRow): Retention {
  const domains: Record<string, number> = {};
  for (const [k, [q, full]] of Object.entries(row.domains ?? {})) domains[k] = round(Math.min(1, q / full));
  const vals = Object.values(domains);
  return { value: vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length) : null, basis: "measured", variant: row.id, label: row.label, domains, evidence: null, bpw: row.bpw, sources: [source(row.source)] };
}

export function retentionOf(input: QualityInput, model: string | null = findModel(input.text)): Retention {
  const rows = (list: VariantRow[]) => list.find((r) => (!model || r.model === model) && hits(r.match, input.text));
  const measured = rows(MEASURED);
  if (measured) return measuredRetention(measured);
  const info = model ? modelInfo(model) : null;
  const params = input.paramsTotal ?? (info ? info.paramsB * 1e9 : null), moe = input.moe ?? info?.moe ?? false;
  const vendor = rows(VENDOR);
  if (vendor) return { value: curveRetention(vendor.bpw, params, moe), basis: "vendor_estimate", variant: vendor.id, label: vendor.label, domains: null, evidence: vendor.evidence ?? null, bpw: vendor.bpw, sources: [source(vendor.source)] };
  if (input.bpw === null || input.nativeLowBit) return { value: null, basis: "unknown", variant: null, label: null, domains: null, evidence: null, bpw: input.bpw, sources: [] };
  return { value: curveRetention(input.bpw, params, moe), basis: "estimate", variant: null, label: null, domains: null, evidence: null, bpw: round(input.bpw, 2), sources: [] };
}

export function estimateQuality(input: QualityInput): QualityEstimate {
  const model = findModel(input.text);
  const capability = model ? capabilityOf(model) : null;
  const retention = retentionOf(input, model);
  const score = capability && retention.value !== null ? round(capability.value * retention.value, 2) : null;
  return { model, capability, retention, score };
}

/** Agentic coding kept clearly less than the average: worth a warning next to the score. */
export function codingDrop(r: Retention): number | null {
  const c = r.domains?.coding_agent;
  return c !== undefined && r.value !== null && r.value - c >= 0.05 ? round(1 - c) : null;
}

export type CandidatePlacement = "resident" | "hybrid" | "offload" | "drive";
const PLACEMENT_FACTOR: Record<CandidatePlacement, number> = { resident: 1, hybrid: 0.97, offload: 0.9, drive: 0.8 };
const PLACEMENT_ORDER = Object.keys(PLACEMENT_FACTOR) as CandidatePlacement[];

export interface RankInput {
  id: string;
  quality: QualityEstimate;
  placement: CandidatePlacement;
  /** Share of the weights read from system RAM per token (hybrid placements); 0.3 when unknown. */
  spillShare?: number | null;
  verified: boolean;
  downloadBytes: number;
  ctx: number;
}

/** ESTIMATE: how much a placement slows a model down, as a discount on its quality score. */
export function placementFactor(placement: CandidatePlacement, spillShare: number | null = null): number {
  if (placement !== "hybrid") return PLACEMENT_FACTOR[placement];
  const share = Math.max(0, Math.min(1, spillShare ?? 0.3));
  return round(1 - 0.1 * share);
}

/**
 * ESTIMATE: how much a short context limits agent work. 256K and longer count in full; every halving
 * costs 2 %, down to 90 % (32K is 94 %).
 */
export function contextFactor(ctx: number): number {
  return round(Math.max(0.9, Math.min(1, 1 + 0.02 * Math.log2(Math.max(1, ctx) / 262_144))));
}

/**
 * Order candidates that all fit one machine: quality score discounted by where the weights live and
 * by a short context. Within 3 % of each other a verified run, then a faster placement, then the
 * higher score, then a smaller download wins.
 */
export function rankCandidates<T extends RankInput>(list: T[]): Array<T & { rankScore: number }> {
  const scored = list.map((c) => ({ ...c, rankScore: round((c.quality.score ?? 0) * placementFactor(c.placement, c.spillShare ?? null) * contextFactor(c.ctx), 2) }));
  return scored.sort((a, b) => {
    const top = Math.max(a.rankScore, b.rankScore, 1e-9);
    if (Math.abs(a.rankScore - b.rankScore) / top > 0.03) return b.rankScore - a.rankScore;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    if (a.placement !== b.placement) return PLACEMENT_ORDER.indexOf(a.placement) - PLACEMENT_ORDER.indexOf(b.placement);
    if (a.rankScore !== b.rankScore) return b.rankScore - a.rankScore;
    return a.downloadBytes - b.downloadBytes;
  });
}
