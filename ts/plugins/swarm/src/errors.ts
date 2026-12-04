/**
 * Shared swarm validation/service errors and text utilities kept separate so
 * `plan.ts`, `channels.ts`, `roster.ts` and `service.ts` stay acyclic.
 */
export const NAME = /^[a-z][a-z0-9-]{0,23}$/;

/** Addresses the board keeps for itself. */
export const RESERVED_NAMES = new Set(["user", "all", "workers", "coordinator", "verifier", "system", "swarm"]);

export class PlanError extends Error {
  override name = "PlanError";
}

export class SwarmServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "SwarmServiceError";
    this.status = status;
  }
}

export const clip = (text: string, max: number): string =>
  (Array.from(text).length <= max ? text : Array.from(text).slice(0, max - 1).join("") + "…");
