/**
 * Geometry of the two figures of the local deployment page.
 *
 * Star chart: a Hertzsprung–Russell diagram of the models this computer can run. Up is better answers
 * (quality score), right is faster (cost per token, log scale), the size of a star is the memory it takes
 * and its filled part is what sits in video memory. The dashed "main sequence" joins the models no other
 * one beats at both.
 *
 * Potential well: one model in this computer's memory. The narrow deep part is the graphics card, the wide
 * part above it system RAM; the level is what the plan fills, so a longer context raises it.
 */
import type { DeployPick } from "./localDeployApi";

export const CHART = { width: 640, height: 380, left: 46, right: 22, top: 24, bottom: 42 } as const;
export const WELL = { width: 300, height: 268 } as const;

const round = (n: number): number => Math.round(n * 10) / 10;
export const memoryOf = (p: Pick<DeployPick, "plan">): number => p.plan.vramTotal + p.plan.ramTotal;
/** Share of the plan's memory that is on the card (or in the GPU part of unified memory). */
export const cardShare = (p: Pick<DeployPick, "plan">): number => { const all = memoryOf(p); return all > 0 ? p.plan.vramTotal / all : 0; };

export interface Star { id: string; x: number; y: number; r: number; share: number; tight: boolean; label: { x: number; y: number; anchor: "start" | "end" | "middle" }; /** No free place for the name: it shows only while the star is looked at. */ crowded: boolean }
export interface StarChart { stars: Star[]; sequence: string; yTicks: { y: number; value: number }[] }

/** Rough width of a label: CJK characters are as wide as the type size, Latin ones a little over half. */
export function textWidth(text: string, size = 12): number {
  let w = 0;
  for (const c of text) w += /[\u2e80-\uffff]/u.test(c) ? size : size * 0.56;
  return w;
}

type Box = { x0: number; y0: number; x1: number; y1: number };
const hit = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Models no other one beats at both quality and cost, best quality first; those that crowd the RAM are left out. */
export function mainSequence<T extends Pick<DeployPick, "cost" | "quality" | "plan">>(picks: readonly T[]): T[] {
  let cheapest = Infinity;
  return picks.filter((p) => !p.plan.tight).sort((a, b) => b.quality.score - a.quality.score || a.cost - b.cost).filter((p) => { if (p.cost >= cheapest) return false; cheapest = p.cost; return true; });
}

/** Stars in the order given; earlier ones get their label first. */
export function starChart(picks: readonly DeployPick[]): StarChart {
  if (!picks.length) return { stars: [], sequence: "", yTicks: [] };
  const costs = picks.map((p) => Math.log2(Math.max(1, p.cost))), scores = picks.map((p) => p.quality.score), mem = picks.map(memoryOf);
  // A single model, or several alike, still get a span to sit in.
  const mid = (xs: number[]) => (Math.min(...xs) + Math.max(...xs)) / 2;
  const cSpan = Math.max(1.6, (Math.max(...costs) - Math.min(...costs)) * 1.16), sSpan = Math.max(4, (Math.max(...scores) - Math.min(...scores)) * 1.3);
  const cMid = mid(costs), sMid = mid(scores), maxMem = Math.max(...mem, 1);
  const innerW = CHART.width - CHART.left - CHART.right, innerH = CHART.height - CHART.top - CHART.bottom;
  const X = (cost: number) => CHART.left + innerW * (0.5 - (cost - cMid) / cSpan * 0.86);
  const Y = (score: number) => CHART.top + innerH * (0.5 - (score - sMid) / sSpan);
  const placed = picks.map((p, i) => ({ p, x: round(X(costs[i]!)), y: round(Y(scores[i]!)), r: round(7 + 15 * Math.sqrt(mem[i]! / maxMem)) }));
  const taken: Box[] = placed.map((s) => ({ x0: s.x - s.r, y0: s.y - s.r, x1: s.x + s.r, y1: s.y + s.r }));
  const stars = placed.map((s, i): Star => {
    const w = textWidth(s.p.title) + 4, h = 15;
    const options: Array<Star["label"] & { box: Box }> = [
      { x: s.x + s.r + 6, y: s.y + 4, anchor: "start", box: { x0: s.x + s.r + 4, y0: s.y - 8, x1: s.x + s.r + 6 + w, y1: s.y - 8 + h } },
      { x: s.x - s.r - 6, y: s.y + 4, anchor: "end", box: { x0: s.x - s.r - 6 - w, y0: s.y - 8, x1: s.x - s.r - 4, y1: s.y - 8 + h } },
      { x: s.x, y: s.y - s.r - 6, anchor: "middle", box: { x0: s.x - w / 2, y0: s.y - s.r - 6 - h + 3, x1: s.x + w / 2, y1: s.y - s.r - 3 } },
      { x: s.x, y: s.y + s.r + 15, anchor: "middle", box: { x0: s.x - w / 2, y0: s.y + s.r + 3, x1: s.x + w / 2, y1: s.y + s.r + 3 + h } },
    ];
    const spot = options.find(({ box }) => box.x0 >= 4 && box.x1 <= CHART.width - 2 && box.y0 >= 2 && box.y1 <= CHART.height - CHART.bottom + 6 && !taken.some((t, j) => j !== i && hit(box, t)));
    if (spot) taken.push(spot.box);
    const at = spot ?? options[s.x + s.r + 6 + w < CHART.width ? 0 : 1]!;
    return { id: s.p.id, x: s.x, y: s.y, r: s.r, share: Math.min(1, Math.max(0, cardShare(s.p))), tight: s.p.plan.tight, label: { x: round(at.x), y: round(at.y), anchor: at.anchor }, crowded: !spot };
  });
  const at = new Map(stars.map((s) => [s.id, s]));
  const line = mainSequence(picks).map((p) => at.get(p.id)!);
  const step = sSpan > 16 ? 5 : sSpan > 7 ? 2 : 1, ticks: StarChart["yTicks"] = [];
  for (let v = Math.ceil((sMid - sSpan / 2) / step) * step; v <= sMid + sSpan / 2; v += step) ticks.push({ y: round(Y(v)), value: v });
  return { stars, sequence: line.length > 1 ? line.map((s, i) => `${i ? "L" : "M"}${s.x} ${s.y}`).join("") : "", yTicks: ticks };
}

/** The filled part of a star: a sector of `share`, clockwise from the top; a full disc from 99 %. */
export function sector(x: number, y: number, r: number, share: number): string {
  if (share <= 0.01) return "";
  if (share >= 0.99) return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  const a = share * 2 * Math.PI, ex = round(x + r * Math.sin(a)), ey = round(y - r * Math.cos(a));
  return `M${x} ${y}V${round(y - r)}A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${ex} ${ey}Z`;
}

export type WellPart = "weights" | "kv" | "compute" | "fixed";
export interface WellBand { part: WellPart; y: number; height: number; bytes: number }
export interface WellZone { place: "vram" | "ram"; x: number; width: number; top: number; bottom: number; capacity: number; used: number; over: boolean; bands: WellBand[]; surface: number; /** Baseline of the zone's name: inside the fill, or above it when the fill is thin. */ text: number }
export interface Well { zones: WellZone[]; walls: string }

const ORDER: WellPart[] = ["weights", "fixed", "compute", "kv"];

/** Capacities are the usable ones (after the system's share). A zone the computer does not have is left out. */
export function wellOf(plan: DeployPick["plan"], capacity: { vram: number; ram: number }): Well {
  const top = 22, floor = WELL.height - 14, room = floor - top;
  const has = { vram: capacity.vram > 0, ram: capacity.ram > 0 };
  // Heights follow the capacities, but neither part gets too small to read.
  const share = !has.ram ? 1 : !has.vram ? 0 : Math.min(0.68, Math.max(0.32, capacity.vram / (capacity.vram + capacity.ram)));
  const split = floor - room * share;
  const zone = (place: "vram" | "ram", x: number, width: number, zTop: number, zBottom: number): WellZone => {
    const parts = plan[place], cap = capacity[place], used = place === "vram" ? plan.vramTotal : plan.ramTotal;
    const scale = (zBottom - zTop) / Math.max(cap, 1);
    let y = zBottom;
    const bands = ORDER.flatMap((part): WellBand[] => {
      const bytes = parts[part], h = Math.min(y - zTop, bytes * scale);
      if (bytes <= 0 || h <= 0) return [];
      y -= h;
      return [{ part, y: round(y), height: round(h), bytes }];
    });
    return { place, x, width, top: round(zTop), bottom: round(zBottom), capacity: cap, used, over: used > cap * 1.001, bands, surface: round(y), text: round(zBottom - y > 26 ? zBottom - 9 : y - 9) };
  };
  const zones: WellZone[] = [];
  const inner = has.ram ? { x: 84, width: 132 } : { x: 44, width: 212 }, outer = { x: 24, width: 252 };
  if (has.vram) zones.push(zone("vram", inner.x, inner.width, split, floor));
  if (has.ram) zones.push(zone("ram", outer.x, outer.width, top, has.vram ? split : floor));
  const ix1 = inner.x + inner.width, ox1 = outer.x + outer.width, rim = 6;
  const walls = has.vram && has.ram ? `M4 ${rim}H${outer.x}V${round(split)}H${inner.x}V${floor}H${ix1}V${round(split)}H${ox1}V${rim}H${WELL.width - 4}`
    : has.vram ? `M4 ${rim}H${inner.x}V${floor}H${ix1}V${rim}H${WELL.width - 4}` : `M4 ${rim}H${outer.x}V${floor}H${ox1}V${rim}H${WELL.width - 4}`;
  return { zones, walls };
}

/** The surface of a zone as a standing wave; one more half wave for every doubling of the context. */
export function surfaceWave(zone: WellZone, ctx: number): string {
  const n = Math.max(1, Math.round(Math.log2(Math.max(8192, ctx) / 8192)) + 1), amp = Math.min(4, Math.max(0, (zone.surface - zone.top) / 2), Math.max(0, (zone.bottom - zone.surface) / 2));
  const steps = Math.max(24, n * 12), points: string[] = [];
  for (let i = 0; i <= steps; i += 1) points.push(`${i ? "L" : "M"}${round(zone.x + (zone.width * i) / steps)} ${round(zone.surface - amp * Math.sin((n * Math.PI * i) / steps))}`);
  return points.join("");
}
