/**
 * The Swarm pane's unified Observatory Graph:
 * - State Orbits (`轨道`, default): three orbital chambers with reconstructed
 *   historical states, quantum glyphs, radial coordinator arc, and signal packets.
 * - Mention Constellation (`提及`): directed curved trajectories, arrowheads,
 *   comets, @all×N badges, and idle/broadcast filters.
 * Both modes share the integrated playback scrubber, uniform/realtime pacing,
 * speed selector, hover tooltip, and click-to-jump to board post.
 */
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { OceanBloom } from "../memory/oceanBloom";
import { prefersReducedMotion } from "../memory/oceanPalette";
import { MEMBER_STATE_LABELS, ROLE_LABELS, type MemberState } from "./swarmApi";
import {
  formatCompactTime, formatSpan, memberAccentVar, memberGlyph, reconstructMemberStatesAt,
} from "./swarmGlyphs";
import {
  broadcastCounts, COMET_SECONDS, drawScene, edgeCounts, hitTestConstellation, layout, ROLE_COLORS, type Comet, type GraphMember,
} from "./swarmGraphScene";
import {
  drawOrbitalScene, hitTestOrbits, ORBITAL_PACKET_SECONDS, type OrbitalPacket, type OrbitalPlaced,
} from "./swarmOrbitalScene";

const ROLE_TEXT = { coordinator: "协调者", worker: "工作者", verifier: "验证者" } as const;

export interface SwarmGraphMember { name: string; role: "coordinator" | "worker" | "verifier"; state: string }
export interface SwarmGraphPost {
  seq: number; from: string; recipients: string[]; kind: string; at: string;
  to?: { all?: boolean; names?: string[]; groups?: string[] }; text?: string; channel?: string;
}
export interface SwarmGraphProps {
  members: SwarmGraphMember[];
  posts: SwarmGraphPost[];
  running: string[];
  startedAt?: string;
  onJumpToPost?: (seq: number) => void;
}

type ViewMode = "orbits" | "constellation";
type PacingMode = "uniform" | "realtime";
const REPLAY_STEP = 0.9;
const SPEEDS = [0.5, 1, 2, 4] as const;

export function SwarmGraph({ members, posts, running, startedAt, onJumpToPost }: SwarmGraphProps): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const pointerPosRef = useRef({ x: 0, y: 0 });
  const wakeRef = useRef<(() => void) | null>(null);
  const [size, setSize] = useState({ width: 640, height: 420 });
  const [mode, setMode] = useState<ViewMode>("orbits");
  const [pacing, setPacing] = useState<PacingMode>("uniform");
  const [shown, setShown] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [hideInactive, setHideInactive] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    const sync = () => setReduced(prefersReducedMotion());
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    mq?.addEventListener?.("change", sync);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(sync) : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-xn-motion"] });
    return () => {
      mq?.removeEventListener?.("change", sync);
      mo?.disconnect();
    };
  }, []);

  const maxSeq = posts.at(-1)?.seq ?? 0;
  const isLive = shown === null || shown >= maxSeq;
  const upTo = shown ?? maxSeq;
  const edges = useMemo(() => edgeCounts(posts, upTo, mode === "orbits" ? true : expandAll), [posts, upTo, mode, expandAll]);
  const broadcasts = useMemo(() => (expandAll ? new Map<string, number>() : broadcastCounts(posts, upTo)), [posts, upTo, expandAll]);
  const states = useMemo(() => reconstructMemberStatesAt(members, posts, upTo, running, isLive), [members, posts, upTo, running, isLive]);

  const visibleMembers = useMemo(() => {
    if (mode !== "constellation" || !hideInactive) return members;
    const touched = new Set<string>();
    for (const p of posts) {
      if (p.seq > upTo) break;
      touched.add(p.from);
      for (const r of p.recipients) touched.add(r);
    }
    return members.filter((m) => m.role === "coordinator" || running.includes(m.name) || m.state === "active" || touched.has(m.name));
  }, [members, posts, upTo, running, mode, hideInactive]);

  const placed = useMemo(
    () => layout(visibleMembers.map((m) => ({ ...m, state: states.get(m.name) ?? m.state, running: states.get(m.name) === "active" })), size.width, size.height),
    [visibleMembers, states, size],
  );
  const graphMembers = useMemo<GraphMember[]>(
    () => members.map((m) => ({ ...m, state: states.get(m.name) ?? m.state, running: (states.get(m.name) ?? m.state) === "active" })),
    [members, states],
  );

  const state = useRef({
    comets: [] as Comet[],
    packets: [] as OrbitalPacket[],
    positions: new Map<string, { x: number; y: number }>(),
    orbitalNodes: [] as OrbitalPlaced[],
    seen: maxSeq,
    clock: 0,
    placed,
    graphMembers,
    edges,
    broadcasts,
    states,
    hoveredName: null as string | null,
    mode,
    playing: false,
    hasRunning: false,
    bloom: null as OceanBloom | null,
  });
  state.current.placed = placed;
  state.current.graphMembers = graphMembers;
  state.current.edges = edges;
  state.current.broadcasts = broadcasts;
  state.current.states = states;
  state.current.hoveredName = hoveredName;
  state.current.mode = mode;
  state.current.playing = playing;
  state.current.hasRunning = running.length > 0;

  useEffect(() => () => {
    state.current.bloom?.dispose();
    state.current.bloom = null;
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.max(280, Math.round(entry!.contentRect.width));
      setSize({ width, height: Math.max(320, Math.min(540, Math.round(width * 0.6))) });
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  const emitSignals = (post: SwarmGraphPost, current: typeof state.current) => {
    const targets = !expandAll && post.to?.all ? post.recipients.filter((r) => (post.to?.names ?? []).includes(r)) : post.recipients;
    for (const to of targets) {
      current.comets.push({ from: post.from, to, born: current.clock, seq: post.seq });
      current.packets.push({ from: post.from, to, born: current.clock, seq: post.seq, kind: post.kind });
    }
    if (targets.length > 0) wakeRef.current?.();
  };

  useEffect(() => {
    const current = state.current;
    if (shown !== null) return;
    for (const post of posts) if (post.seq > current.seen) emitSignals(post, current);
    current.seen = Math.max(current.seen, maxSeq);
  }, [posts, maxSeq, shown, expandAll]);

  useEffect(() => {
    if (!playing || shown === null) return;
    if (shown >= maxSeq) { setPlaying(false); return; }
    const curPost = posts.find((p) => p.seq === shown);
    const nextSeq = shown + 1;
    const nextPost = posts.find((p) => p.seq === nextSeq);
    let delayMs = (REPLAY_STEP * 1000) / speed;
    if (pacing === "realtime" && curPost && nextPost) {
      const deltaMs = Math.max(0, Date.parse(nextPost.at) - Date.parse(curPost.at));
      delayMs = Math.max(220, Math.min(2400, deltaMs / 15)) / speed;
    }
    const timer = window.setTimeout(() => {
      if (nextPost) emitSignals(nextPost, state.current);
      setShown(nextSeq);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [playing, shown, maxSeq, posts, speed, pacing, expandAll]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    const bloom = (state.current.bloom ??= new OceanBloom());
    const labels: Record<string, string> = { user: tr("你"), system: tr("系统") };
    const orbitalLabels = { activeChamber: tr("运行中"), coordinatorChamber: tr("协调核心"), standbyChamber: tr("待命 / 完成") };
    let frame = 0;
    let last = performance.now();
    const shouldContinue = (cur: typeof state.current): boolean =>
      !reduced && !document.hidden && (cur.playing || cur.hasRunning || cur.comets.length > 0 || cur.packets.length > 0);
    const scheduleFrame = () => {
      if (!frame && !document.hidden) {
        last = performance.now();
        frame = requestAnimationFrame(paint);
      }
    };
    const paint = (now: number): void => {
      frame = 0;
      const delta = Math.min(0.25, Math.max(0, (now - last) / 1000));
      last = now;
      const cur = state.current;
      if (!reduced) cur.clock += delta;
      cur.comets = cur.comets.filter((c) => cur.clock - c.born < COMET_SECONDS);
      cur.packets = cur.packets.filter((p) => cur.clock - p.born < ORBITAL_PACKET_SECONDS);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (cur.mode === "orbits") {
        cur.orbitalNodes = drawOrbitalScene({
          context, width: size.width, height: size.height, ratio, time: cur.clock, delta, reduced,
          members: cur.graphMembers, states: cur.states, positions: cur.positions, edges: cur.edges,
          packets: cur.packets, hoveredName: cur.hoveredName, labels: orbitalLabels,
        });
      } else {
        drawScene({
          context, bloom, width: size.width, height: size.height, ratio, time: cur.clock, delta, reduced,
          placed: cur.placed, edges: cur.edges, broadcasts: cur.broadcasts, comets: cur.comets,
          labels, hoveredName: cur.hoveredName,
        });
      }
      if (shouldContinue(cur)) frame = requestAnimationFrame(paint);
    };
    wakeRef.current = scheduleFrame;
    const onVisibility = () => {
      if (document.hidden) {
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
      } else {
        scheduleFrame();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    scheduleFrame();
    return () => {
      wakeRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [size, reduced, playing, running.length, placed, graphMembers, edges, broadcasts, states, mode, hoveredName]);

  const stepTo = (seq: number) => {
    setPlaying(false);
    const clamped = Math.max(0, Math.min(maxSeq, seq));
    const post = posts.find((item) => item.seq === clamped);
    if (post && clamped > upTo) emitSignals(post, state.current);
    setShown(clamped >= maxSeq ? null : clamped);
  };

  const positionTooltip = (x: number, y: number) => {
    pointerPosRef.current = { x, y };
    const tip = tooltipRef.current;
    if (!tip) return;
    tip.style.left = `${Math.min(size.width - 210, Math.max(12, x + 14))}px`;
    tip.style.top = `${Math.min(size.height - 90, Math.max(12, y - 12))}px`;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = mode === "orbits"
      ? hitTestOrbits(state.current.orbitalNodes, x, y)
      : hitTestConstellation(state.current.placed, x, y);
    positionTooltip(x, y);
    const nextName = hit ? hit.name : null;
    setHoveredName((cur) => (cur === nextName ? cur : nextName));
  };

  const hoveredLastPost = useMemo(() => {
    if (!hoveredName) return null;
    for (let i = posts.length - 1; i >= 0; i -= 1) {
      const p = posts[i]!;
      if (p.seq <= upTo && p.from === hoveredName) return p;
    }
    return null;
  }, [hoveredName, posts, upTo]);

  const handleCanvasClick = () => {
    if (!hoveredLastPost || !onJumpToPost) return;
    onJumpToPost(hoveredLastPost.seq);
  };

  const activePost = posts.find((p) => p.seq === upTo);
  const hoveredMember = hoveredName ? members.find((m) => m.name === hoveredName) : null;
  const hoveredState: MemberState = hoveredName ? (states.get(hoveredName) ?? "waiting") : "waiting";
  const totalEdges = [...edges.values()].reduce((sum, edge) => sum + edge.count, 0);
  const summary = tf("{0} 位成员，显示到第 {1} 条帖子，共 {2} 次提及。", [visibleMembers.length, upTo, totalEdges]);

  return (
    <div className="xn-swarm-graph" ref={wrapRef} data-testid="swarm-graph">
      <div className="xn-swarm-graph-bar">
        <div className="xn-swarm-graph-transport">
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={!maxSeq || upTo <= 0} aria-label={tr("跳到开头")} onClick={() => stepTo(0)}>|&lt;</button>
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={!maxSeq || upTo <= 0} aria-label={tr("上一步")} onClick={() => stepTo(upTo - 1)}>&lt;</button>
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs xn-swarm-btn--primary" disabled={!maxSeq}
            aria-label={playing ? tr("暂停") : tr("播放")}
            onClick={() => { if (playing) { setPlaying(false); return; } state.current.comets = []; state.current.packets = []; setShown(shown === null || shown >= maxSeq ? 0 : shown); setPlaying(true); }}>
            {playing ? "❚❚" : "▶"}
          </button>
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={!maxSeq || upTo >= maxSeq} aria-label={tr("下一步")} onClick={() => stepTo(upTo + 1)}>&gt;</button>
        </div>
        <input type="range" min={0} max={maxSeq} value={upTo} aria-label={tr("回放到第几条帖子")} disabled={!maxSeq}
          onChange={(e) => { setPlaying(false); const v = Number(e.currentTarget.value); setShown(v >= maxSeq ? null : v); }} />
        <span className="xn-swarm-graph-seq">#{upTo} / {maxSeq}</span>
        <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" aria-pressed={shown === null} disabled={shown === null}
          onClick={() => { setPlaying(false); setShown(null); }}>
          ● {tr("实时")}
        </button>
      </div>

      <div className="xn-swarm-graph-subbar">
        <span className="xn-swarm-muted">{tf("{0} 条动态 · 用时 {1}", [posts.length, formatSpan(posts, startedAt)])}</span>
        <div className="xn-swarm-seg" role="group" aria-label={tr("图视图模式")}>
          <button type="button" aria-pressed={mode === "orbits"} onClick={() => setMode("orbits")}>{tr("轨道")}</button>
          <button type="button" aria-pressed={mode === "constellation"} onClick={() => setMode("constellation")}>{tr("提及")}</button>
        </div>
        <select aria-label={tr("回放节奏")} value={pacing} onChange={(e) => setPacing(e.currentTarget.value === "realtime" ? "realtime" : "uniform")}>
          <option value="uniform">{tr("均匀节奏")}</option>
          <option value="realtime">{tr("真实时间")}</option>
        </select>
        <select aria-label={tr("回放速度")} value={speed} onChange={(e) => setSpeed(Number(e.currentTarget.value))}>
          {SPEEDS.map((v) => <option key={v} value={v}>{v}×</option>)}
        </select>
        {mode === "constellation" && (
          <div className="xn-swarm-graph-toggles">
            <label className="xn-swarm-check"><input type="checkbox" checked={hideInactive} onChange={(e) => setHideInactive(e.currentTarget.checked)} /> {tr("隐藏空闲")}</label>
            <label className="xn-swarm-check"><input type="checkbox" checked={expandAll} onChange={(e) => setExpandAll(e.currentTarget.checked)} /> {tr("展开 @all")}</label>
          </div>
        )}
      </div>

      <div className="xn-swarm-graph-stage">
        <canvas
          ref={canvasRef}
          className="xn-swarm-graph-canvas"
          style={{ width: size.width, height: size.height, cursor: hoveredName ? "pointer" : "default" }}
          role="img"
          aria-label={summary}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoveredName(null)}
          onClick={handleCanvasClick}
        />
        {hoveredName && hoveredMember && (
          <div
            ref={tooltipRef}
            className="xn-swarm-graph-tooltip"
            style={{
              left: Math.min(size.width - 210, Math.max(12, pointerPosRef.current.x + 14)),
              top: Math.min(size.height - 90, Math.max(12, pointerPosRef.current.y - 12)),
            }}
          >
            <div className="xn-swarm-graph-tooltip__head">
              <span className="xn-swarm-glyph" style={{ "--glyph-color": memberAccentVar(hoveredMember.name, hoveredMember.role) } as React.CSSProperties}>
                {memberGlyph(hoveredMember.name, hoveredMember.role)}
              </span>
              <strong>@{hoveredMember.name}</strong>
              <span className="xn-swarm-chip" data-tone={hoveredState}>{tr(MEMBER_STATE_LABELS[hoveredState])}</span>
            </div>
            <span className="xn-swarm-muted">{tr(ROLE_LABELS[hoveredMember.role])}</span>
            {hoveredLastPost && (
              <p className="xn-swarm-graph-tooltip__post">#{hoveredLastPost.seq} {hoveredLastPost.text?.slice(0, 72)}</p>
            )}
          </div>
        )}
      </div>

      {activePost && (
        <div className="xn-swarm-graph-caption">
          <div className="xn-swarm-graph-caption__main">
            <strong>#{activePost.seq} @{activePost.from}</strong>
            {activePost.channel && activePost.channel !== "main" && <span className="xn-swarm-chip">#{activePost.channel}</span>}
            <time dateTime={activePost.at}>{formatCompactTime(activePost.at)}</time>
            {activePost.text && <span>{Array.from(activePost.text).slice(0, 140).join("")}</span>}
          </div>
          {onJumpToPost && (
            <button type="button" className="xn-swarm-cite" onClick={() => onJumpToPost(activePost.seq)}>{tf("查看 #{0}", [activePost.seq])}</button>
          )}
        </div>
      )}

      <ul className="xn-swarm-graph-legend" aria-label={tr("图例")}>
        {(["coordinator", "worker", "verifier"] as const).map((role) => (
          <li key={role} style={{ "--dot": `rgb(${ROLE_COLORS[role].join(", ")})` } as React.CSSProperties}>{tr(ROLE_TEXT[role])}</li>
        ))}
        <li>{mode === "orbits" ? tr("实线环：工作/完成 · 虚线环：待命/停止") : tr("闪烁：正在工作")}</li>
        <li>{mode === "orbits" ? tr("波包：消息传递") : tr("虚线：@all 广播")}</li>
      </ul>
    </div>
  );
}
