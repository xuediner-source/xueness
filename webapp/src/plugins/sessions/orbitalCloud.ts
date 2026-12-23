/**
 * Electron clouds of hydrogen's orbitals, as points: where the wave function is dense, more of them fall. A name or a
 * day picks the orbital and the points, so the same one always looks the same.
 */
export type Orbital = { label: string; sub: string; reach: number; density(x: number, z: number, r: number): number };

/** |ψ|² in a plane through the nucleus, in Bohr radii; the factor only brings the peaks to one size. */
export const ORBITALS: readonly Orbital[] = [
  { label: "2p", sub: "z", reach: 6.4, density: (_x, z, r) => z * z * Math.exp(-r) },
  { label: "3d", sub: "z²", reach: 15, density: (_x, z, r) => (3 * z * z - r * r) ** 2 * Math.exp(-r * 0.667) },
  { label: "3d", sub: "xz", reach: 13, density: (x, z, r) => (x * z) ** 2 * Math.exp(-r * 0.667) },
  { label: "3p", sub: "z", reach: 16, density: (_x, z, r) => (z * (6 - r)) ** 2 * Math.exp(-r * 0.667) },
  { label: "4f", sub: "z³", reach: 20, density: (_x, z, r) => (z * (5 * z * z - 3 * r * r)) ** 2 * Math.exp(-r * 0.5) },
  { label: "4f", sub: "x³", reach: 20, density: (x, z, r) => (x * (x * x - 3 * z * z)) ** 2 * Math.exp(-r * 0.5) },
  { label: "4d", sub: "xz", reach: 24, density: (x, z, r) => (x * z * (12 - r)) ** 2 * Math.exp(-r * 0.5) },
];

export function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 0x01000193); }
  return hash >>> 0;
}
/** Repeatable numbers in [0, 1). */
export function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export const orbitalFor = (text: string): Orbital => ORBITALS[seedOf(text) % ORBITALS.length]!;
/** Local calendar days, so the orbital changes at the user's midnight. */
export const dayKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

/** `count` points as one SVG path of dots, centred on (0, 0), the orbital filling a circle of `radius`; `flat` presses it into an ellipse. */
export function cloudPath(orbital: Orbital, seed: string, radius: number, count: number, turn = 0, flat = 1): string {
  const next = sequence(seedOf(seed)), cos = Math.cos(turn), sin = Math.sin(turn), scale = radius / orbital.reach, points: string[] = [];
  let peak = 0;
  for (let probe = 0; probe < 400; probe += 1) {
    const x = (next() * 2 - 1) * orbital.reach, z = (next() * 2 - 1) * orbital.reach;
    peak = Math.max(peak, orbital.density(x, z, Math.hypot(x, z)));
  }
  for (let tries = 0; points.length < count && tries < count * 60; tries += 1) {
    const x = (next() * 2 - 1) * orbital.reach, z = (next() * 2 - 1) * orbital.reach, r = Math.hypot(x, z);
    if (r > orbital.reach || next() * peak > orbital.density(x, z, r)) continue;
    points.push(`M${((x * cos - z * sin) * scale).toFixed(1)} ${((x * sin + z * cos) * scale * flat).toFixed(1)}h.01`);
  }
  return points.join("");
}
