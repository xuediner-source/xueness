/**
 * What a plugin does, as the figure its own page is built on: Magpie's prism, Colab's energy levels, the model
 * monitor's two spectra, the Tavern's clouds, ComfyUI's noise settling into a picture, Geodesic's light bent by a mass, Ensemble's copies of one system in phase space. Any other plugin gets an electron cloud of its own, from its id.
 */
import React, { useMemo } from "react";
import type { MarketplaceItem } from "../../xuenessApi";
import { cloudPath, ORBITALS, orbitalFor, seedOf } from "../sessions/orbitalCloud";

const LINES = ["#ff6a4d", "#ffb347", "#d8e85c", "#4fe39a", "#46c8ff", "#8b7bff"];

function Prism(): React.JSX.Element {
  return <>
    <path d="M0 74 L166 62" stroke="#eef1f7" strokeWidth="2" />
    {LINES.map((color, index) => <g key={color} stroke={color}>
      <path d={`M166 62 L${205 + index * 3} ${52 + index * 4} L400 ${12 + index * 19}`} strokeWidth="6" opacity=".18" /><path d={`M166 62 L${205 + index * 3} ${52 + index * 4} L400 ${12 + index * 19}`} strokeWidth="1.5" />
    </g>)}
    <path d="M148 94 L190 22 L232 94 Z" fill="rgb(255 255 255 / .05)" stroke="rgb(255 255 255 / .5)" strokeWidth="1.3" />
  </>;
}
function Levels(): React.JSX.Element {
  const levels = [26, 26, 46, 72, 98];
  return <>
    <path d="M24 108 H376" stroke="rgb(255 255 255 / .18)" />
    {levels.map((height, index) => { const x = 58 + index * 71, y = 108 - height, color = LINES[index]!; return <g key={index}>
      {[0.35, 0.58, 0.8].map((part) => <path key={part} d={`M${x - 8} ${108 - height * part} h16`} stroke="#98a1b3" opacity=".7" />)}
      <path d={`M${x - 25} ${y} h50`} stroke={color} strokeWidth={index === 3 ? 3 : 2} /></g>; })}
    <path d="M271 108 V42" stroke="#eef1f7" strokeWidth="1.4" strokeDasharray="3 4" /><circle cx="271" cy="36" r="5" fill="#eef1f7" stroke="none" />
  </>;
}
function Spectra(): React.JSX.Element {
  const same = [[52, 5], [88, 5], [150, 4], [214, 3], [318, 1]] as const;
  return <>
    <rect x="16" y="20" width="368" height="38" rx="3" fill="#161a22" stroke="none" /><rect x="16" y="62" width="368" height="38" rx="3" fill="#161a22" stroke="none" />
    {same.map(([x, color]) => <path key={x} d={`M${x} 20 V58 M${x} 62 V100`} stroke={LINES[color]} strokeWidth="1.6" opacity=".45" />)}
    <path d="M262 20 V58" stroke={LINES[2]} strokeWidth="3" /><path d="M286 62 V100" stroke={LINES[0]} strokeWidth="3" /><path d="M344 62 V100" stroke={LINES[1]} strokeWidth="2.4" />
  </>;
}
function Clouds(): React.JSX.Element {
  const clouds = useMemo(() => [[84, 0, "#ff9ec2"], [200, 1, "#b9a4ff"], [316, 5, "#8fe0c0"]].map(([x, orbital, color]) => ({ x: x as number, color: color as string, path: cloudPath(ORBITALS[orbital as number]!, `tavern${x}`, 62, 330, 0.5) })), []);
  return <>{clouds.map((cloud) => <path key={cloud.x} d={cloud.path} transform={`translate(${cloud.x} 60)`} stroke={cloud.color} strokeWidth="1.35" opacity=".9" />)}</>;
}
/** Diffusion run backwards: scattered on the left, in place on the right. */
function Settling(): React.JSX.Element {
  const dots = useMemo(() => {
    const rows: { x: number; y: number; size: number; light: number }[] = [];
    for (let index = 0; index < 340; index += 1) {
      const part = index / 340, turn = index * 2.399963, noise = (1 - part) ** 1.6, wander = (salt: number): number => ((seedOf(`settle${index}${salt}`) % 1000) / 500 - 1) * noise;
      const ring = 34 + 14 * Math.sin(turn * 3), x = 40 + part * 300, y = 60;
      rows.push({ x: x + Math.cos(turn) * ring * (0.35 + part * 0.75) + wander(1) * 46, y: y + Math.sin(turn) * ring * (0.35 + part * 0.75) + wander(2) * 62, size: 0.8 + part * 0.9, light: 0.3 + part * 0.7 });
    }
    return rows;
  }, []);
  return <>
    <path d="M24 -14 C120 -12 150 96 376 104" stroke="rgb(255 255 255 / .2)" strokeDasharray="3 5" />
    {dots.map((dot, index) => <circle key={index} cx={dot.x.toFixed(1)} cy={dot.y.toFixed(1)} r={dot.size.toFixed(2)} fill={dot.light > 0.86 ? "#46c8ff" : "#eef1f7"} opacity={dot.light.toFixed(2)} stroke="none" />)}
  </>;
}
/** Light bent by a mass: u'' + u = 3Mu², the straightest way there is in curved space. */
function Bent(): React.JSX.Element {
  const rays = useMemo(() => [6.2, 7.4, 8.8, 10.6, 12.8, 15.4].map(b => {
    const step = 0.012, reach = 40, points: string[] = [];
    let phi = Math.asin(b / reach), u = 1 / reach, v = Math.cos(phi) / b;
    for (let i = 0; i < 900 && u > 0.012 && u < 0.45; i += 1) {
      if (i % 5 === 0) points.push(`${points.length ? 'L' : 'M'}${(200 - Math.cos(phi) / u * 9).toFixed(1)} ${(112 - Math.sin(phi) / u * 9).toFixed(1)}`);
      v += (3 * u * u - u) * step; u += v * step; phi += step;
    }
    return points.join('');
  }), []);
  return <>
    {[2.6, 4.4, 7, 11].map(r => <circle key={r} cx="200" cy="112" r={r * 9} stroke="#eef1f7" opacity={0.4 / r + 0.04} />)}
    {rays.map((d, index) => <path key={index} d={d} stroke={index === 1 ? "#46c8ff" : "#8fb7ff"} strokeWidth={index === 1 ? 2 : 1.1} opacity={index === 1 ? 1 : 0.34} />)}
    <circle cx="200" cy="112" r="18" fill="#10131a" stroke="#ffb347" strokeWidth="1.4" /><circle cx="262" cy="55" r="4.5" fill="#eef1f7" stroke="none" />
  </>;
}
/** Many copies of one system in a double well: its energy lines, and where the copies are at one moment. */
function Copies(): React.JSX.Element {
  const { lines, dots } = useMemo(() => {
    const height = (q: number): number => (q * q - 1) ** 2, x = (q: number): number => 200 + q * 88, y = (p: number): number => 60 - p * 25;
    const lines = [0.35, 0.72, 1, 1.5, 2.3].map(energy => {
      const upper: [number, number][] = [];
      for (let q = -1.9; q <= 1.9; q += 0.02) { const rest = energy - height(q); if (rest >= 0) upper.push([x(q), Math.sqrt(2 * rest)]); }
      return [1, -1].map(side => upper.map(([at, p], index) => `${index && at - upper[index - 1]![0] < 3 ? 'L' : 'M'}${at.toFixed(1)} ${y(side * p).toFixed(1)}`).join('')).join('');
    });
    let seed = 7; const random = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, dots: [number, number][] = [];
    while (dots.length < 150) { const q = random() * 3.8 - 1.9, p = random() * 4.4 - 2.2; if (random() < Math.exp(-(p * p / 2 + height(q)) / 0.42)) dots.push([x(q), y(p)]); }
    return { lines, dots };
  }, []);
  return <>{lines.map((d, index) => <path key={index} d={d} stroke="#eef1f7" opacity={index === 2 ? 0.5 : 0.16} />)}{dots.map(([cx, cy], index) => <circle key={index} cx={cx} cy={cy} r="1.7" fill={index % 3 ? "#ffc93c" : "#ff9238"} stroke="none" opacity=".9" />)}</>;
}
function OwnCloud({ id }: { id: string }): React.JSX.Element {
  const seed = seedOf(id), path = useMemo(() => cloudPath(orbitalFor(id), id, 96, 620, (seed % 100) / 32), [id, seed]);
  return <path d={path} transform="translate(200 60)" stroke={LINES[seed % LINES.length]} strokeWidth="1.35" opacity=".85" />;
}

export function PluginPoster({ item }: { item: MarketplaceItem }): React.JSX.Element {
  const kind = typeof item.manifest.builtin === "string" ? item.manifest.builtin : "";
  return <svg className="xn-marketplace__poster" viewBox="0 -32 400 184" preserveAspectRatio="xMidYMid slice" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {kind === "magpie" ? <Prism /> : kind === "colab" ? <Levels /> : kind === "model_monitor" ? <Spectra /> : kind === "tavern" ? <Clouds /> : kind === "comfyui" ? <Settling /> : kind === "geodesic" ? <Bent /> : kind === "ensemble" ? <Copies /> : <OwnCloud id={item.id} />}
  </svg>;
}
