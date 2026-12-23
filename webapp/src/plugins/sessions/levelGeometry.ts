/**
 * Geometry of the reasoning control: an atom's energy levels.
 *
 * The levels a model supports are bound states in a Coulomb well. A level line is
 * as wide as the well is at that energy (V = −1/r), so higher levels sit closer to
 * the ionisation limit and reach further out. Above the limit the electron is free:
 * that is persistent mode (n = ∞), where work goes on instead of settling.
 * "Default" is no level at all — the service decides, so the state is still open.
 */
export const LEVELS_WIDTH = 280;
/** The well occupies the left of the chart; names stand to its right. */
export const WELL_WIDTH = 196;
export const WELL_CENTER = WELL_WIDTH / 2;
const PAD = 17, CONTINUUM = 44, NARROWEST = 21;

export interface LevelRow {
  /** Provider level, "" for the service default, or PERSISTENT_STOP. */
  value: string;
  y: number;
  /** Half the width of the well at this energy. */
  half: number;
  /** Principal quantum number; 0 for the default, Infinity above the limit. */
  n: number;
}
export interface LevelChart { rows: LevelRow[]; height: number; /** y of the ionisation limit, or null without a continuum. */ limit: number | null; /** The two walls of the well. */ walls: [string, string] }

export const PERSISTENT_STOP = "∞";

const round = (value: number): number => Math.round(value * 10) / 10;
/** Distance between neighbouring levels: wide at the bottom, closer towards the limit, never too small to hit. */
const gap = (index: number): number => Math.max(24, 34 - index * 3);

/** Rows run from the default (bottom) to the highest level, then persistent mode when offered. */
export function levelChart(levels: readonly string[], persistent: boolean): LevelChart {
  const bound = ["", ...levels], rise = bound.map((_, index) => bound.slice(1, index + 1).reduce((sum, _value, at) => sum + gap(at), 0));
  // The highest level still ends on the walls, so it keeps this share of the depth below the limit.
  const top = rise[rise.length - 1]!, limitGap = Math.max(18, Math.round(top * 0.29));
  const above = persistent ? CONTINUUM : 16 - limitGap;
  const height = round(above + limitGap + top + PAD), limit = above, bottom = height - PAD, depth = bottom - limit;
  const reach = WELL_CENTER - 4;
  const halfAt = (y: number): number => Math.min(reach, NARROWEST / Math.max(0.001, (y - limit) / depth));
  const rows: LevelRow[] = bound.map((value, index) => { const y = round(bottom - rise[index]!); return { value, y, half: round(halfAt(y)), n: index }; });
  if (persistent) rows.push({ value: PERSISTENT_STOP, y: round(CONTINUUM / 2 + 1), half: reach, n: Infinity });
  const points: [number, number][] = [];
  for (let step = 0; step <= 28; step += 1) {
    // From just under the lowest level up to where the well leaves the chart.
    const from = NARROWEST * 0.93, half = from + (reach + 4 - from) * (step / 28) ** 1.35;
    points.push([half, Math.min(height - 2, limit + (NARROWEST / half) * depth)]);
  }
  const wall = (side: 1 | -1): string => points.map(([half, y], index) => `${index ? "L" : "M"}${round(WELL_CENTER + side * half)} ${round(y)}`).join("");
  return { rows, height, limit: persistent ? limit : null, walls: [wall(-1), wall(1)] };
}

/** The row nearest to a height in the chart. */
export function nearestRow(rows: readonly LevelRow[], y: number): number {
  let best = 0;
  rows.forEach((row, index) => { if (Math.abs(row.y - y) < Math.abs(rows[best]!.y - y)) best = index; });
  return best;
}

/** Standing wave of level n: n half waves between the walls, zero at both ends. */
export function standingWave(row: LevelRow, amplitude = 9): string {
  if (!Number.isFinite(row.n) || row.n < 1) return "";
  const steps = Math.max(24, row.n * 14), points: string[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const at = step / steps;
    points.push(`${step ? "L" : "M"}${round(WELL_CENTER - row.half + 2 * row.half * at)} ${round(row.y - amplitude * Math.sin(row.n * Math.PI * at))}`);
  }
  return points.join("");
}

export const FREE_WAVE_LENGTH = 28;
/** Travelling wave above the limit, one wavelength longer on the left so that it can move without a seam. */
export function travellingWave(y: number, amplitude = 6): string {
  const points: string[] = [];
  for (let x = -FREE_WAVE_LENGTH; x <= WELL_WIDTH + FREE_WAVE_LENGTH; x += 2) points.push(`${points.length ? "L" : "M"}${x} ${round(y - amplitude * Math.sin((2 * Math.PI * x) / FREE_WAVE_LENGTH))}`);
  return points.join("");
}

/** The photon of a jump between two levels: a short wave train that arrives at the arrow. */
export function photonPath(y: number): string {
  const points: string[] = [];
  for (let x = 0; x <= 44; x += 2) points.push(`${points.length ? "L" : "M"}${x + 14} ${round(y - 4 * Math.sin((2 * Math.PI * x) / 11) * Math.sin((Math.PI * x) / 44))}`);
  return points.join("");
}
