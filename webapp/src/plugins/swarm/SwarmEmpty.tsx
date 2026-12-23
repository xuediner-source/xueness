/** Nothing to show yet: a nucleus with empty orbits, dotted because no worker has been bound to it. */
import React from "react";

export function SwarmEmpty({ title, children }: { title: string; children?: React.ReactNode }): React.JSX.Element {
  return <div className="xn-swarm-empty" data-testid="swarm-empty">
    <svg viewBox="-74 -52 148 104" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2">
      <g strokeDasharray="1 5" strokeLinecap="round">
        <ellipse rx="70" ry="24" />
        <ellipse rx="70" ry="24" transform="rotate(58)" />
        <ellipse rx="70" ry="24" transform="rotate(-58)" />
      </g>
      <circle r="6.5" fill="currentColor" stroke="none" />
      <circle cx="70" cy="0" r="4" fill="var(--bg-panel)" />
      <circle cx="-37.1" cy="-59.4" r="4" fill="var(--bg-panel)" transform="scale(.999)" />
      <circle cx="-37.1" cy="59.4" r="4" fill="var(--bg-panel)" transform="scale(.999)" />
    </svg>
    <strong>{title}</strong>
    {children && <p>{children}</p>}
  </div>;
}
