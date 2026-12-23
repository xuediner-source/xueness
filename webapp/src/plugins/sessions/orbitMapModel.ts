/**
 * The start page atom: the latest sessions as particles, the most recent on the
 * innermost orbit. Slots are fixed so labels never collide: each side of the
 * drawing holds three, on different heights, with text running outwards.
 */
import type { SessionSummary } from './workbenchTypes';

export const ORBIT_VIEW = { width: 760, height: 240 } as const;
/** Semi-axes and tilt (degrees) of the three orbits, inside out. */
export const ORBIT_RINGS = [
  { rx: 112, ry: 34, tilt: 0 },
  { rx: 178, ry: 66, tilt: -9 },
  { rx: 246, ry: 96, tilt: 7 },
] as const;

export type OrbitState = 'settled' | 'running' | 'wait' | 'fail';
export type OrbitBody = { session: SessionSummary; state: OrbitState; side: 'left' | 'right'; ring: number; /** Percent of the drawing. */ x: number; y: number };

/** Newest first: inner right, inner left, then the middle and outer orbits. `angle` is the position on the ellipse. */
const SLOTS: readonly { ring: number; angle: number; side: 'left' | 'right' }[] = [
  { ring: 0, angle: 0, side: 'right' },
  { ring: 0, angle: 180, side: 'left' },
  { ring: 1, angle: -48, side: 'right' },
  { ring: 1, angle: 132, side: 'left' },
  { ring: 2, angle: 34, side: 'right' },
  { ring: 2, angle: 214, side: 'left' },
];
export const ORBIT_BODY_LIMIT = SLOTS.length;

export function orbitState(session: SessionSummary): OrbitState {
  const status = session.status;
  if (session.pendingInteraction || status === 'awaiting_user' || status === 'needs_review') return 'wait';
  if (status === 'running' || status === 'stopping') return 'running';
  return status === 'failed' || status === 'provider_error' || status === 'error' ? 'fail' : 'settled';
}

/** `sessions` in display order (latest first). */
export function orbitBodies(sessions: readonly SessionSummary[]): OrbitBody[] {
  return sessions.slice(0, ORBIT_BODY_LIMIT).map((session, index) => {
    const slot = SLOTS[index]!, ring = ORBIT_RINGS[slot.ring]!;
    const angle = slot.angle * Math.PI / 180, tilt = ring.tilt * Math.PI / 180;
    const px = ring.rx * Math.cos(angle), py = ring.ry * Math.sin(angle);
    const x = ORBIT_VIEW.width / 2 + px * Math.cos(tilt) - py * Math.sin(tilt);
    const y = ORBIT_VIEW.height / 2 + px * Math.sin(tilt) + py * Math.cos(tilt);
    return { session, state: orbitState(session), side: slot.side, ring: slot.ring, x: x / ORBIT_VIEW.width * 100, y: y / ORBIT_VIEW.height * 100 };
  });
}
