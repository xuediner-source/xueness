/**
 * Quantum-Orbital glyph emblems, deterministic --xn-chart-1..7 accents,
 * time span formatters, and historical board state reconstruction.
 */
import type { OceanMood, Rgb } from "../memory/oceanPalette";
import type { MemberState } from "./swarmApi";

export const COORDINATOR_GLYPH = "◈";
export const VERIFIER_GLYPH = "⊢";
export const USER_GLYPH = "◇";
export const SYSTEM_GLYPH = "⌖";
export const WORKER_GLYPHS = ["ψ", "∇", "Σ", "∂", "λ", "φ", "Ω", "∫", "Δ", "θ", "μ", "ℏ"] as const;

export type ChartColorIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const CHART_RGB_PAPER: Readonly<Record<ChartColorIndex, Rgb>> = {
  1: [129, 151, 255],
  2: [240, 164, 87],
  3: [82, 193, 147],
  4: [185, 138, 240],
  5: [236, 122, 162],
  6: [76, 195, 214],
  7: [224, 191, 85],
};

const CHART_RGB_CLASSIC: Readonly<Record<ChartColorIndex, Rgb>> = {
  1: [224, 138, 101],
  2: [143, 176, 207],
  3: [157, 189, 134],
  4: [183, 154, 211],
  5: [216, 146, 166],
  6: [127, 186, 182],
  7: [214, 176, 101],
};

function hashName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function memberGlyph(name: string, role?: string): string {
  if (name === "user") return USER_GLYPH;
  if (name === "system") return SYSTEM_GLYPH;
  if (role === "coordinator" || name === "coordinator") return COORDINATOR_GLYPH;
  if (role === "verifier" || name === "verifier") return VERIFIER_GLYPH;
  return WORKER_GLYPHS[hashName(name) % WORKER_GLYPHS.length]!;
}

export function memberColorIndex(name: string, role?: string): ChartColorIndex {
  if (role === "coordinator" || name === "coordinator") return 7;
  if (role === "verifier" || name === "verifier") return 4;
  return ((hashName(name) % 7) + 1) as ChartColorIndex;
}

export function memberColorRgb(name: string, role?: string, mood: OceanMood = "paper"): Rgb {
  if (name === "user") return [214, 224, 238];
  if (name === "system") return [176, 184, 196];
  const idx = memberColorIndex(name, role);
  return (mood === "classic" ? CHART_RGB_CLASSIC : CHART_RGB_PAPER)[idx];
}

const CHART_ACCENT_VARS: Readonly<Record<ChartColorIndex, string>> = {
  1: "var(--xn-chart-1)",
  2: "var(--xn-chart-2)",
  3: "var(--xn-chart-3)",
  4: "var(--xn-chart-4)",
  5: "var(--xn-chart-5)",
  6: "var(--xn-chart-6)",
  7: "var(--xn-chart-7)",
};

export function memberAccentVar(name: string, role?: string): string {
  if (name === "user" || name === "system") return "var(--fg-muted)";
  return CHART_ACCENT_VARS[memberColorIndex(name, role)];
}

export function formatSpan(posts: readonly { at: string }[], startedAt?: string): string {
  const times = posts
    .map((p) => Date.parse(p.at))
    .filter((ms) => Number.isFinite(ms));
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  if (Number.isFinite(startMs)) times.unshift(startMs);
  if (times.length < 2) return "0s";
  const min = Math.min(...times);
  const max = Math.max(...times);
  const totalSec = Math.max(0, Math.round((max - min) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatCompactTime(at?: string | null): string {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatFullTime(at?: string | null): string {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export interface StateReplayMember {
  name: string;
  role: string;
  state: string;
}

export interface StateReplayPost {
  seq: number;
  from: string;
  kind: string;
  recipients: readonly string[];
  text?: string;
  to?: { all?: boolean; names?: readonly string[]; groups?: readonly string[] };
}

function normalizeMemberState(state: string): MemberState {
  if (state === "active" || state === "waiting" || state === "done" || state === "killed") return state;
  return "waiting";
}

export function reconstructMemberStatesAt(
  members: readonly StateReplayMember[],
  posts: readonly StateReplayPost[],
  upToSeq: number,
  running: readonly string[],
  isLive: boolean,
): Map<string, MemberState> {
  const states = new Map<string, MemberState>();
  if (isLive) {
    for (const member of members) {
      states.set(member.name, running.includes(member.name) ? "active" : normalizeMemberState(member.state));
    }
    return states;
  }

  const byName = new Map(members.map((m) => [m.name, m]));
  for (const member of members) states.set(member.name, "waiting");
  if (upToSeq <= 0) return states;

  const stopRe = /^@([a-z0-9_-]+)\s+was\s+stopped\b/i;
  for (const post of posts) {
    if (post.seq > upToSeq) break;
    if (post.kind === "system" && post.text) {
      const stopMatch = stopRe.exec(post.text.trim());
      if (stopMatch && states.has(stopMatch[1]!)) states.set(stopMatch[1]!, "killed");
      if (/^Swarm\s+finished\b/i.test(post.text.trim())) {
        for (const m of members) {
          if (m.role === "coordinator" && states.get(m.name) !== "killed") states.set(m.name, "done");
        }
        continue;
      }
    }

    const sender = byName.get(post.from);
    if (sender && states.get(sender.name) !== "killed") {
      const isDone = post.kind === "done" || /^\s*\[done\]/i.test(post.text ?? "");
      states.set(sender.name, isDone ? "done" : "waiting");
    }

    const authority = post.from === "user" || post.from === "system" || sender?.role === "coordinator" || sender?.role === "verifier";
    const isInitialKickoff = post.kind === "system" && post.seq === 1 && Boolean(post.to?.all);
    for (const target of post.recipients) {
      const targetMember = byName.get(target);
      if (!targetMember) continue;
      if (isInitialKickoff && targetMember.role !== "coordinator" && !(post.to?.names ?? []).includes(target)) continue;
      const prev = states.get(target);
      if (prev === "killed") continue;
      if (prev === "done" && !authority) continue;
      states.set(target, "active");
    }
  }
  return states;
}
