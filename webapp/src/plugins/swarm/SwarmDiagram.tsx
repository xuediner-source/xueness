/** The swarm drawn over time (see swarmTimeline.ts): its members on the left, their lines, and what each does now. */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { MEMBER_STATE_LABELS, type BoardPost, type SwarmMember } from "./swarmApi";
import { diagramOf, photonPath } from "./swarmTimeline";
import { formatCompactTime, memberColorRgb, memberGlyph } from "./swarmGlyphs";

const ROW = 36;

export function SwarmDiagram({ members, posts, running, snippetOf, onPost, onMember }: {
  members: readonly SwarmMember[]; posts: readonly BoardPost[]; running: readonly string[];
  snippetOf(member: SwarmMember): string; onPost(seq: number): void; onMember?(name: string): void;
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null), [width, setWidth] = useState(0), [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const diagram = useMemo(() => diagramOf(members, posts, running, Math.max(120, width), ROW), [members, posts, running, width]);
  const { rows, segments, events, links, height, hidden } = diagram, dense = links.length > 48, named = new Map(members.map((member) => [member.name, member]));
  const color = (index: number): string => { const row = rows[index]!; return row.role === "user" ? "#eef1f7" : `rgb(${memberColorRgb(row.name, row.role).join(" ")})`; };
  const chosen = events.find((event) => event.seq === over) ?? events.at(-1);
  const nearest = (clientX: number, clientY: number): number | null => {
    const area = box.current?.getBoundingClientRect();
    if (!area) return null;
    const x = clientX - area.left, y = clientY - area.top;
    let best: number | null = null, reach = 26;
    for (const event of events) { const far = Math.hypot(event.x - x, rows[event.row]!.y - y); if (far < reach) { reach = far; best = event.seq; } }
    return best;
  };
  return <>
    <div className="xn-swarm-diagram" data-testid="swarm-diagram" style={{ "--rows": rows.length } as React.CSSProperties}>
      <ul className="xn-swarm-diagram__names">{rows.map((row, index) => {
        const member = named.get(row.name), glyph = <span className="xn-swarm-diagram__glyph" style={{ color: color(index) }} aria-hidden="true">{memberGlyph(row.name, row.role)}</span>;
        return <li key={row.name}>{member && onMember
          ? <button type="button" onClick={() => onMember(row.name)}>{glyph}<strong>{row.name}</strong><small data-state={row.state}>{tr(MEMBER_STATE_LABELS[row.state!])}</small></button>
          : <span>{glyph}<strong>{row.role === "user" ? tr("你") : row.name}</strong></span>}</li>;
      })}</ul>
      <div ref={box} className="xn-swarm-diagram__field" style={{ height }} role="img" aria-label={tf("{0} 名成员，{1} 条动态", [members.length, posts.length])}
        data-hit={over !== null || undefined} data-dense={dense || undefined} onPointerMove={(event) => setOver(nearest(event.clientX, event.clientY))} onPointerLeave={() => setOver(null)}
        onClick={(event) => { const seq = nearest(event.clientX, event.clientY); if (seq !== null) onPost(seq); }}>
        {width > 0 && <svg width={width} height={height} aria-hidden="true" focusable="false">
          {segments.map((segment, index) => <line key={index} className="xn-swarm-diagram__line" data-state={segment.state} stroke={color(segment.row)}
            x1={segment.from} x2={segment.to} y1={rows[segment.row]!.y} y2={rows[segment.row]!.y} />)}
          {links.map((link, index) => <path key={index} className="xn-swarm-diagram__photon" data-all={link.all || undefined} data-lit={link.seq === over || undefined} stroke={color(link.from)}
            d={link.all || (dense && link.seq !== over) ? `M${link.x} ${rows[link.from]!.y}V${rows[link.to]!.y}` : photonPath(link.x, rows[link.from]!.y, rows[link.to]!.y)} />)}
          {events.map((event) => <circle key={event.seq} className="xn-swarm-diagram__event" data-kind={event.kind} data-lit={event.seq === over || undefined}
            cx={event.x} cy={rows[event.row]!.y} r={event.kind === "done" || event.kind === "verdict" ? 5 : 3.4} fill={color(event.row)} stroke={color(event.row)} />)}
        </svg>}
        {!events.length && <p>{tr("还没有动态。成员开始工作后，这里会画出它们的线。")}</p>}
      </div>
      <ul className="xn-swarm-diagram__now" aria-hidden="true">{rows.map((row) => <li key={row.name}>{named.has(row.name) ? snippetOf(named.get(row.name)!) : ""}</li>)}</ul>
    </div>
    {chosen && <button type="button" className="xn-swarm-diagram__caption" onClick={() => onPost(chosen.seq)}>
      <span>#{chosen.seq}</span><strong>{chosen.post.from === "user" ? tr("你") : `@${chosen.post.from}`}</strong><time dateTime={chosen.post.at}>{formatCompactTime(chosen.post.at)}</time>
      <span className="xn-swarm-diagram__said">{chosen.post.text.replace(/\s+/g, " ").slice(0, 220)}</span>
      {hidden > 0 && <small>{tf("更早还有 {0} 条", [hidden])}</small>}
    </button>}
  </>;
}
