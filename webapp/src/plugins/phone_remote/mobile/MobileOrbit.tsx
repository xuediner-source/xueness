/**
 * The computer as an atom: every running task is an electron on the inner orbit, every task that waits for the user
 * stands still on the middle one, and what ended lately rests outside. The numbers beside it say the same in words.
 */
import React from "react";
import { t as tr } from "../../../i18n";

const ORBITS = { running: { rx: 34, ry: 15, tilt: -18 }, waiting: { rx: 54, ry: 24, tilt: 24 }, recent: { rx: 74, ry: 33, tilt: -8 } } as const;
const spot = (orbit: { rx: number; ry: number }, part: number) => ({ x: orbit.rx * Math.cos(part * 2 * Math.PI), y: orbit.ry * Math.sin(part * 2 * Math.PI) });

export function MobileOrbit({ waiting, running, recent, line, note }: { waiting: number; running: number; recent: number; line: string; note: string }): React.JSX.Element {
  const still = typeof document !== "undefined" && (document.documentElement.dataset.xnMotion === "reduced" || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  const place = (kind: keyof typeof ORBITS, count: number, offset: number) => {
    const orbit = ORBITS[kind], shown = Math.min(count, kind === "recent" ? 5 : 6);
    const path = `M${orbit.rx} 0A${orbit.rx} ${orbit.ry} 0 1 1 ${-orbit.rx} 0A${orbit.rx} ${orbit.ry} 0 1 1 ${orbit.rx} 0Z`;
    return <g key={kind} transform={`rotate(${orbit.tilt})`}>
      <ellipse className="xn-m-orbit__path" rx={orbit.rx} ry={orbit.ry} />
      {Array.from({ length: shown }, (_, index) => {
        const part = offset + index / shown, at = spot(orbit, part), moves = kind === "running" && !still;
        return <circle key={index} className="xn-m-orbit__electron" data-kind={kind} r={kind === "recent" ? 2.4 : 4} cx={moves ? 0 : at.x} cy={moves ? 0 : at.y}>
          {moves && <animateMotion dur="5.5s" begin={`${(-5.5 * part).toFixed(2)}s`} repeatCount="indefinite" path={path} />}
        </circle>;
      })}
    </g>;
  };
  return <section className="xn-m-orbit" aria-label={tr("电脑上的任务")}>
    <div className="xn-m-orbit__text">
      <strong>{line}</strong>
      <small>{note}</small>
      <dl>
        <div data-kind="waiting"><dt>{tr("等你")}</dt><dd>{waiting}</dd></div>
        <div data-kind="running"><dt>{tr("运行中")}</dt><dd>{running}</dd></div>
      </dl>
    </div>
    <svg viewBox="-82 -58 164 116" aria-hidden="true" focusable="false">
      {place("recent", recent, 0.07)}{place("waiting", waiting, 0.62)}{place("running", running, 0.2)}
      <circle className="xn-m-orbit__core" r={7} />
    </svg>
  </section>;
}
