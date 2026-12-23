/**
 * A swarm as a Feynman diagram: time runs to the right, every member is a line, a post is an event on it, and a
 * mention is the photon that passes between two lines. A line is solid while its member works, dotted while it
 * waits, and ends where it finished.
 */
import type { MemberState, SwarmRole } from "./swarmApi";
import { reconstructMemberStatesAt } from "./swarmGlyphs";

export type DiagramMember = { name: string; role: SwarmRole; state: MemberState };
export type DiagramPost = { seq: number; at: string; from: string; kind: string; text: string; recipients: string[]; to?: { all?: boolean; names?: string[]; groups?: string[] } };
export type DiagramRow = { name: string; role: SwarmRole | "user"; y: number; state: MemberState | null };
export type DiagramSegment = { row: number; from: number; to: number; state: "active" | "waiting" };
export type DiagramEvent = { seq: number; x: number; row: number; kind: string; post: DiagramPost };
export type DiagramLink = { seq: number; x: number; from: number; to: number; all: boolean };
export type Diagram = { rows: DiagramRow[]; segments: DiagramSegment[]; events: DiagramEvent[]; links: DiagramLink[]; height: number; hidden: number };

const ORDER: Record<string, number> = { coordinator: 0, worker: 1, verifier: 2 };
const WIDEST_STEP = 46, EDGE = 16;

export function diagramOf(members: readonly DiagramMember[], posts: readonly DiagramPost[], running: readonly string[], width: number, rowHeight = 34, limit = Math.max(24, Math.min(90, Math.floor(width / 9)))): Diagram {
  const shown = posts.slice(-limit), withUser = shown.some((post) => post.from === "user");
  const sorted = [...members].sort((a, b) => (ORDER[a.role] ?? 1) - (ORDER[b.role] ?? 1));
  const rows: DiagramRow[] = [
    ...(withUser ? [{ name: "user", role: "user" as const, y: 0, state: null }] : []),
    ...sorted.map((member) => ({ name: member.name, role: member.role, y: 0, state: running.includes(member.name) ? "active" as const : member.state })),
  ].map((row, index) => ({ ...row, y: index * rowHeight + rowHeight / 2 }));
  const rowOf = new Map(rows.map((row, index) => [row.name, index]));
  const room = Math.max(0, width - EDGE * 2), step = shown.length > 1 ? Math.min(WIDEST_STEP, room / (shown.length - 1 + 0.6)) : 0;
  const at = (index: number): number => EDGE + index * step, now = shown.length ? Math.min(width - 4, at(shown.length - 1) + Math.max(18, step * 0.6)) : width - 4;

  const events: DiagramEvent[] = [], links: DiagramLink[] = [], segments: DiagramSegment[] = [];
  shown.forEach((post, index) => {
    const from = rowOf.get(post.from);
    if (from !== undefined) events.push({ seq: post.seq, x: at(index), row: from, kind: post.kind, post });
    const direct = new Set(post.to?.names ?? []);
    for (const name of post.recipients) {
      const to = rowOf.get(name);
      if (to === undefined || from === undefined || to === from) continue;
      links.push({ seq: post.seq, x: at(index), from, to, all: post.to?.all === true && !direct.has(name) });
    }
  });

  // One line per stretch in one state; the state after a post holds until the next one.
  const open = new Map<string, DiagramSegment>();
  shown.forEach((post, index) => {
    const last = index === shown.length - 1, states = reconstructMemberStatesAt(members, posts, post.seq, running, last);
    const start = at(index), end = last ? now : at(index + 1);
    rows.forEach((row, place) => {
      if (row.role === "user") return;
      const state = states.get(row.name), before = open.get(row.name);
      if (state !== "active" && state !== "waiting") { open.delete(row.name); return; }
      if (before && before.state === state) { before.to = end; return; }
      const segment: DiagramSegment = { row: place, from: start, to: end, state };
      segments.push(segment); open.set(row.name, segment);
    });
  });
  return { rows, segments, events, links, height: rows.length * rowHeight, hidden: posts.length - shown.length };
}

/** A photon line down (or up) from one height to another: a sine that starts and ends on the line. */
export function photonPath(x: number, from: number, to: number, amplitude = 2.6, wave = 9): string {
  const length = Math.abs(to - from), half = Math.max(1, Math.round(length / (wave / 2))), step = (to - from) / half;
  let path = `M${x.toFixed(1)} ${from.toFixed(1)}`;
  for (let index = 0; index < half; index += 1) path += `q${(index % 2 ? -amplitude : amplitude) * 2} ${(step / 2).toFixed(2)} 0 ${step.toFixed(2)}`;
  return path;
}
