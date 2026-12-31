/**
 * Which turn a run is at. Between two turns none is active, yet the run goes on: the
 * independent goal check can take a minute. A stop, a queued message and the page all
 * need the run to be visible then, with a turn they can name.
 */
import { turnId } from "@xueness/agent";
import { isDict } from "@xueness/contracts";
import type { Row } from "./queue-types.ts";

/** `sessions.cancel_propagate`: a stop gives up what is under way. Off only for who chose to wait for the current request. */
export const stopInterrupts = (general: unknown): boolean => !isDict(general) || general.sessionsCancelPropagateEnabled !== false;

const text = (value: unknown): string | null => typeof value === "string" && value ? value : null;

/** The turn that ended while its run is still being checked (`goal_check`, written by the planning plugin). */
export function settlingTurn(session: Row, running: boolean): string | null {
  return running && !text(session.active_turn_id) && isDict(session.goal_check) ? text(session.goal_check.turn_id) : null;
}
/** The turn a page can act on: the active one, or the one that is being checked. */
export const actionableTurn = (session: Row, running: boolean): string | null => text(session.active_turn_id) ?? settlingTurn(session, running);
/** The turn a live run is at, also in the moment between two turns. */
export const runTurn = (session: Row): string => text(session.active_turn_id) ?? turnId(session as Parameters<typeof turnId>[0]);
