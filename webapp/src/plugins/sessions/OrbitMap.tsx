/**
 * Start page atom (orbitMapModel.ts): the Xueness mark with the latest sessions on its orbits, over the electron cloud
 * of the day. Sending a task is the observation: the cloud falls into the nucleus.
 */
import React, { useMemo } from 'react';
import { t as tr } from '../../i18n';
import { IconXuenessMark } from '../../ui/icons';
import { commandPaletteStatusLabel } from './commandPaletteState';
import { cloudPath, dayKey, orbitalFor } from './orbitalCloud';
import { orbitBodies, ORBIT_BODY_LIMIT, ORBIT_RINGS, ORBIT_VIEW } from './orbitMapModel';
import { normalizePendingInteraction } from './sessionsIndex';
import type { SessionSummary } from './workbenchTypes';
import { taskRelativeTime } from './taskListHelpers';
import { recentSessionSummaries } from './XuenessStartPage';
import './orbit-map.css';

const projectName = (root: string | undefined): string => root?.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

const FLAT = 0.42;

export function OrbitMap({ sessions, onSelect, observed = false, today = new Date() }: { sessions: SessionSummary[]; onSelect(id: string): void; observed?: boolean; today?: Date }): React.JSX.Element {
  const bodies = orbitBodies(recentSessionSummaries(sessions, ORBIT_BODY_LIMIT)), day = dayKey(today), orbital = orbitalFor(day);
  const cloud = useMemo(() => cloudPath(orbital, day, 262, 1300, Math.PI / 2 + 0.16, FLAT), [orbital, day]);
  return <div className="xn-orbit-map" data-testid="xn-orbit-map" data-bodies={bodies.length} data-observed={observed || undefined}>
    <svg className="xn-orbit-map__cloud" viewBox={`${-ORBIT_VIEW.width / 2} ${-ORBIT_VIEW.height / 2} ${ORBIT_VIEW.width} ${ORBIT_VIEW.height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d={cloud} /></svg>
    <svg className="xn-orbit-map__rings" viewBox={`0 0 ${ORBIT_VIEW.width} ${ORBIT_VIEW.height}`} preserveAspectRatio="none" aria-hidden="true">
      {ORBIT_RINGS.map((ring, index) => <ellipse key={ring.rx} cx={ORBIT_VIEW.width / 2} cy={ORBIT_VIEW.height / 2} rx={ring.rx} ry={ring.ry}
        transform={`rotate(${ring.tilt} ${ORBIT_VIEW.width / 2} ${ORBIT_VIEW.height / 2})`} data-ring={index}
        data-occupied={bodies.some(body => body.ring === index) || undefined} vectorEffect="non-scaling-stroke" />)}
    </svg>
    <span className="xn-orbit-map__core" aria-hidden="true"><IconXuenessMark size={34} /></span>
    {bodies.length > 0 && <ul className="xn-orbit-map__bodies" aria-label={tr('最近会话')}>
      {bodies.map(({ session, state, side, ring, x, y }) => {
        const title = session.title || session.task || tr('未命名任务');
        const updatedAt = taskRelativeTime(session.updatedAt);
        const project = projectName(session.root);
        const pending = normalizePendingInteraction(session.pendingInteraction);
        return <li key={session.id} data-side={side} style={{ left: `${x}%`, top: `${y}%`, '--ring': ring } as React.CSSProperties}>
          <button type="button" className="xn-orbit-map__body" data-state={state} data-testid={`orbit-session-${session.id}`} title={title} onClick={() => onSelect(session.id)}>
            <span className="xn-orbit-map__particle" aria-hidden="true" />
            <span className="xn-orbit-map__copy">
              <strong>{title}</strong>
              <small>{state !== 'settled' && <em>{typeof pending === 'string' ? pending : commandPaletteStatusLabel(session.status, session.pendingInteraction)}</em>}{project && <span>{project}</span>}
                {updatedAt && <time dateTime={session.updatedAt}>{updatedAt}</time>}</small>
            </span>
          </button>
        </li>;
      })}
    </ul>}
    <span className="xn-orbit-map__today" aria-hidden="true" title={tr('今天的轨道，每天换一个')}>ψ<sub>{orbital.label}<small>{orbital.sub}</small></sub></span>
  </div>;
}
