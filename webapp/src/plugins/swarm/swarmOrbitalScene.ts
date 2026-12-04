/**
 * Xueness State Orbits canvas: three hairline orbital chambers (Active left,
 * Coordinator Core bottom-center with radial completion arc, Standby & Done right)
 * over the theme-matched observatory backdrop, deterministic quantum glyphs,
 * animated signal wave-packets, and hit-testing for hover/click interactions.
 */
import { along, bend, drawRing, drawSea, type Frame } from "../memory/oceanDraw";
import { core, currentMood, PALETTES, rgba, type Rgb } from "../memory/oceanPalette";
import type { MemberState } from "./swarmApi";
import { memberColorRgb, memberGlyph } from "./swarmGlyphs";
import type { GraphEdge, GraphMember } from "./swarmGraphScene";

export const ORBITAL_PACKET_SECONDS = 1.25;

export interface OrbitalPacket {
  from: string;
  to: string;
  born: number;
  seq: number;
  kind: string;
}

export interface OrbitalPlaced {
  name: string;
  role: GraphMember["role"] | "voice";
  state: MemberState | "voice";
  x: number;
  y: number;
  r: number;
  color: Rgb;
  glyph: string;
  chamber: "active" | "coordinator" | "standby" | "voice";
}

export interface OrbitalSceneInput {
  context: CanvasRenderingContext2D;
  width: number;
  height: number;
  ratio: number;
  time: number;
  delta: number;
  reduced: boolean;
  members: readonly GraphMember[];
  states: ReadonlyMap<string, MemberState>;
  positions: Map<string, { x: number; y: number }>;
  edges: ReadonlyMap<string, GraphEdge>;
  packets: readonly OrbitalPacket[];
  hoveredName?: string | null;
  labels: {
    activeChamber: string;
    coordinatorChamber: string;
    standbyChamber: string;
  };
}

interface Chambers {
  active: { cx: number; cy: number; r: number };
  coord: { cx: number; cy: number; r: number };
  standby: { cx: number; cy: number; r: number };
}

function getChambers(width: number, height: number): Chambers {
  const sideR = Math.max(58, Math.min(width * 0.20, height * 0.31));
  const coreR = Math.max(44, Math.min(width * 0.14, height * 0.20));
  return {
    active: { cx: width * 0.24, cy: height * 0.42, r: sideR },
    coord: { cx: width * 0.50, cy: height * 0.72, r: coreR },
    standby: { cx: width * 0.76, cy: height * 0.42, r: sideR },
  };
}

function distributeRing(
  cx: number,
  cy: number,
  radius: number,
  count: number,
  index: number,
  offset = -Math.PI / 2,
  centerIfSingle = false,
): { x: number; y: number } {
  if (count <= 1 && centerIfSingle) return { x: cx, y: cy };
  const angle = offset + (index / Math.max(1, count)) * Math.PI * 2;
  return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
}

export function computeOrbitalNodes(
  members: readonly GraphMember[],
  states: ReadonlyMap<string, MemberState>,
  positions: Map<string, { x: number; y: number }>,
  width: number,
  height: number,
  lerpFactor: number,
): { nodes: OrbitalPlaced[]; byName: Map<string, OrbitalPlaced>; chambers: Chambers; progress: number } {
  const mood = currentMood();
  const chambers = getChambers(width, height);
  const coord = members.find((m) => m.role === "coordinator");
  const others = members.filter((m) => m.role !== "coordinator");

  const activeGroup = others.filter((m) => (states.get(m.name) ?? "waiting") === "active");
  const doneGroup = others.filter((m) => states.get(m.name) === "done");
  const waitGroup = others.filter((m) => {
    const s = states.get(m.name) ?? "waiting";
    return s === "waiting";
  });
  const killedGroup = others.filter((m) => states.get(m.name) === "killed");
  const standbyGroups = Number(doneGroup.length > 0) + Number(waitGroup.length > 0) + Number(killedGroup.length > 0);

  const targets = new Map<string, { x: number; y: number; r: number; chamber: OrbitalPlaced["chamber"]; state: MemberState | "voice" }>();
  if (coord) {
    targets.set(coord.name, { x: chambers.coord.cx, y: chambers.coord.cy, r: 17, chamber: "coordinator", state: states.get(coord.name) ?? "waiting" });
  }
  activeGroup.forEach((m, i) => {
    const p = distributeRing(chambers.active.cx, chambers.active.cy, chambers.active.r * 0.52, activeGroup.length, i, -Math.PI / 2, true);
    targets.set(m.name, { ...p, r: 14, chamber: "active", state: "active" });
  });
  doneGroup.forEach((m, i) => {
    const p = distributeRing(chambers.standby.cx, chambers.standby.cy, chambers.standby.r * 0.34, doneGroup.length, i, Math.PI, standbyGroups === 1);
    targets.set(m.name, { ...p, r: 13, chamber: "standby", state: "done" });
  });
  waitGroup.forEach((m, i) => {
    const p = distributeRing(chambers.standby.cx, chambers.standby.cy, chambers.standby.r * 0.72, waitGroup.length, i, -Math.PI / 2, false);
    targets.set(m.name, { ...p, r: 13, chamber: "standby", state: "waiting" });
  });
  killedGroup.forEach((m, i) => {
    const p = distributeRing(chambers.standby.cx, chambers.standby.cy, chambers.standby.r * 0.95, killedGroup.length, i, Math.PI * 0.25, false);
    targets.set(m.name, { ...p, r: 12, chamber: "standby", state: "killed" });
  });

  const nodes: OrbitalPlaced[] = [];
  const byName = new Map<string, OrbitalPlaced>();
  for (const m of members) {
    const tgt = targets.get(m.name);
    if (!tgt) continue;
    const prev = positions.get(m.name);
    const x = prev ? prev.x + (tgt.x - prev.x) * lerpFactor : tgt.x;
    const y = prev ? prev.y + (tgt.y - prev.y) * lerpFactor : tgt.y;
    positions.set(m.name, { x, y });
    const placed: OrbitalPlaced = {
      name: m.name, role: m.role, state: tgt.state, x, y, r: tgt.r,
      color: memberColorRgb(m.name, m.role, mood), glyph: memberGlyph(m.name, m.role), chamber: tgt.chamber,
    };
    nodes.push(placed);
    byName.set(m.name, placed);
  }

  for (const [voice, vy] of [["user", height - 20], ["system", 22]] as const) {
    const node: OrbitalPlaced = {
      name: voice, role: "voice", state: "voice", x: width * 0.50, y: vy, r: 6,
      color: memberColorRgb(voice, "worker", mood), glyph: memberGlyph(voice), chamber: "voice",
    };
    byName.set(voice, node);
  }

  const nonKilled = others.filter((m) => states.get(m.name) !== "killed");
  const pool = nonKilled.length ? nonKilled : members;
  const progress = pool.length ? pool.filter((m) => states.get(m.name) === "done").length / pool.length : 0;
  return { nodes, byName, chambers, progress };
}

export function hitTestOrbits(nodes: readonly OrbitalPlaced[], x: number, y: number): OrbitalPlaced | null {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const n = nodes[i]!;
    if (Math.hypot(n.x - x, n.y - y) <= n.r + 8) return n;
  }
  return null;
}

export function drawOrbitalScene(input: OrbitalSceneInput): OrbitalPlaced[] {
  const { context, width, height, ratio, time, delta, reduced } = input;
  const palette = PALETTES[currentMood()];
  const frame: Frame = {
    context, width, height, ratio, time, delta, palette, reduced, low: false,
    camera: { x: 0, y: 0, zoom: 1 }, pointer: null, intro: 1,
  };
  drawSea(frame);

  const lerp = reduced ? 1 : Math.min(1, delta * 9);
  const { nodes, byName, chambers, progress } = computeOrbitalNodes(input.members, input.states, input.positions, width, height, lerp);

  // Subtle coordinate grid lines behind chambers.
  context.save();
  context.strokeStyle = rgba(palette.line, 0.08);
  context.lineWidth = 0.8;
  context.setLineDash([2, 6]);
  context.beginPath();
  context.moveTo(chambers.active.cx, chambers.active.cy);
  context.lineTo(chambers.coord.cx, chambers.coord.cy);
  context.lineTo(chambers.standby.cx, chambers.standby.cy);
  context.moveTo(chambers.active.cx, chambers.active.cy);
  context.lineTo(chambers.standby.cx, chambers.standby.cy);
  context.stroke();
  context.setLineDash([]);

  // Left Chamber: Active
  const activeCount = nodes.filter((n) => n.chamber === "active").length;
  context.strokeStyle = rgba(palette.caustic, 0.24);
  context.lineWidth = 1;
  context.beginPath();
  context.arc(chambers.active.cx, chambers.active.cy, chambers.active.r, 0, Math.PI * 2);
  context.stroke();
  context.save();
  context.translate(chambers.active.cx, chambers.active.cy);
  if (!reduced) context.rotate(time * 0.08);
  context.strokeStyle = rgba(palette.line, 0.22);
  context.setLineDash([3, 7]);
  context.beginPath();
  context.arc(0, 0, chambers.active.r + 9, 0, Math.PI * 2);
  context.stroke();
  context.restore();

  // Right Chamber: Standby & Done
  const standbyCount = nodes.filter((n) => n.chamber === "standby").length;
  context.strokeStyle = rgba(palette.line, 0.24);
  context.lineWidth = 1;
  context.beginPath();
  context.arc(chambers.standby.cx, chambers.standby.cy, chambers.standby.r, 0, Math.PI * 2);
  context.stroke();
  context.strokeStyle = rgba([82, 193, 147], 0.25);
  context.setLineDash([3, 4]);
  context.beginPath();
  context.arc(chambers.standby.cx, chambers.standby.cy, chambers.standby.r * 0.48, 0, Math.PI * 2);
  context.stroke();
  context.setLineDash([]);

  // Bottom-Center Coordinator Core with radial completion arc
  context.strokeStyle = rgba(palette.line, 0.24);
  context.beginPath();
  context.arc(chambers.coord.cx, chambers.coord.cy, chambers.coord.r, 0, Math.PI * 2);
  context.stroke();
  if (progress > 0) {
    context.strokeStyle = rgba([82, 193, 147], 0.85);
    context.lineWidth = 2.4;
    context.beginPath();
    context.arc(chambers.coord.cx, chambers.coord.cy, chambers.coord.r, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
    context.stroke();
  }

  // Chamber headers
  context.font = "600 11px system-ui, sans-serif";
  context.textAlign = "center";
  context.fillStyle = palette.ink;
  context.fillText(`${input.labels.activeChamber} (${activeCount})`, chambers.active.cx, chambers.active.cy - chambers.active.r - 18);
  context.fillText(`${input.labels.standbyChamber} (${standbyCount})`, chambers.standby.cx, chambers.standby.cy - chambers.standby.r - 18);
  context.fillText(`${input.labels.coordinatorChamber} · ${Math.round(progress * 100)}%`, chambers.coord.cx, chambers.coord.cy + chambers.coord.r + 18);

  // Subtle historical communication arcs
  const strongest = Math.max(1, ...[...input.edges.values()].map((e) => e.count));
  for (const edge of input.edges.values()) {
    const a = byName.get(edge.from), b = byName.get(edge.to);
    if (!a || !b || a === b) continue;
    const isRelated = input.hoveredName ? edge.from === input.hoveredName || edge.to === input.hoveredName : false;
    const c = bend(a.x, a.y, b.x, b.y, edge.from < edge.to ? 1 : -1);
    const weight = edge.count / strongest;
    context.strokeStyle = rgba(isRelated ? a.color : palette.line, isRelated ? 0.55 : 0.08 + 0.14 * weight);
    context.lineWidth = isRelated ? 1.6 : 0.7 + weight;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.quadraticCurveTo(c.x, c.y, b.x, b.y);
    context.stroke();
  }

  // Animated signal wave-packets
  for (const pkt of input.packets) {
    const a = byName.get(pkt.from), b = byName.get(pkt.to);
    if (!a || !b || a === b) continue;
    const t = reduced ? 1 : Math.min(1, Math.max(0, (time - pkt.born) / ORBITAL_PACKET_SECONDS));
    if (t >= 1 && !reduced) continue;
    const c = bend(a.x, a.y, b.x, b.y, pkt.from < pkt.to ? 1 : -1);
    const accent = a.color;
    for (let step = 0; step < 5; step += 1) {
      const at = along(a.x, a.y, c.x, c.y, b.x, b.y, Math.max(0, t - step * 0.04));
      const fade = 1 - step / 5;
      context.fillStyle = rgba(core(accent, 0.55), 0.9 * fade);
      context.beginPath();
      context.arc(at.x, at.y, 2.6 * fade + 0.6, 0, Math.PI * 2);
      context.fill();
    }
    if (t > 0.88) drawRing(context, b.x, b.y, b.r + (t - 0.88) * 65, b.color, (1 - t) * 5, 1.2);
  }

  // Quantum glyph nodes
  for (const node of nodes) {
    const hovered = input.hoveredName === node.name;
    const killed = node.state === "killed";
    if (node.state === "active" && !reduced) {
      const pulse = (time * 0.8) % 1;
      drawRing(context, node.x, node.y, node.r + pulse * 10, node.color, (1 - pulse) * 0.45, 1);
    }
    context.save();
    context.globalAlpha = killed ? 0.45 : 1;
    context.fillStyle = "rgba(15, 17, 21, 0.92)";
    context.beginPath();
    context.arc(node.x, node.y, node.r, 0, Math.PI * 2);
    context.fill();

    context.strokeStyle = rgba(hovered ? core(node.color, 0.5) : node.color, hovered ? 1 : node.state === "done" ? 0.9 : 0.72);
    context.lineWidth = hovered ? 2.2 : node.state === "active" ? 1.8 : 1.3;
    if (node.state === "waiting" || killed) context.setLineDash([3, 3]);
    context.beginPath();
    context.arc(node.x, node.y, node.r, 0, Math.PI * 2);
    context.stroke();
    context.setLineDash([]);

    if (node.state === "done") {
      drawRing(context, node.x, node.y, node.r + 3.5, [82, 193, 147], 0.55, 0.9);
    }

    context.font = `600 ${node.role === "coordinator" ? 15 : 13}px system-ui, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = rgba(core(node.color, 0.5), 0.96);
    context.fillText(node.glyph, node.x, node.y + 0.5);

    context.font = "11px system-ui, sans-serif";
    context.textBaseline = "top";
    context.fillStyle = hovered ? "#ffffff" : palette.ink;
    context.fillText(`@${node.name}`, node.x, node.y + node.r + 5);
    context.restore();
  }

  context.restore();
  return nodes;
}
