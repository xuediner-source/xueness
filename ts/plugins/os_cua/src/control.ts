/**
 * Which conversation looks at or works this computer, so that the person in front of it can be told. It begins with the
 * first OS Computer Use call of a run and lasts until the run ends: between two clicks the model thinks, and the computer
 * is still not the person's alone.
 */
export type ControlPhase = "look" | "act";
export interface ControlState {
  sessionId: string;
  /** `act` from the first input on; a run that only reads the screen stays at `look`. */
  phase: ControlPhase;
  startedAt: number;
  steps: number;
  /** An input is being sent this moment. */
  acting: boolean;
}

export class DesktopControl {
  readonly #states = new Map<string, ControlState & { inputs: number; released: boolean }>();
  readonly #now: () => number;
  readonly #changed: (control: DesktopControl) => void | Promise<unknown>;

  constructor(options: { now?: () => number; onChange?: (control: DesktopControl) => void | Promise<unknown> } = {}) {
    this.#now = options.now ?? Date.now;
    this.#changed = options.onChange ?? (() => {});
  }

  /** The most recently used first. */
  list(): ControlState[] {
    return [...this.#states.values()].reverse().map(({ inputs, released: _released, ...state }) => ({ ...state, acting: inputs > 0 }));
  }
  current(): ControlState | null { return this.list()[0] ?? null; }

  /** Before a call. An input waits for what is on the screen to get out of its way; reading does not. */
  async enter(sessionId: string, phase: ControlPhase): Promise<void> {
    const state = this.#states.get(sessionId) ?? { sessionId, phase, startedAt: this.#now(), steps: 0, acting: false, inputs: 0, released: false };
    state.steps += 1;
    if (phase === "act") { state.phase = "act"; state.inputs += 1; }
    this.#states.delete(sessionId); this.#states.set(sessionId, state);
    const told = this.#tell();
    if (phase === "act") await told;
  }
  /** The call is over; the run goes on. */
  leave(sessionId: string, phase: ControlPhase): void {
    const state = this.#states.get(sessionId);
    if (!state || phase !== "act" || state.inputs === 0) return;
    state.inputs -= 1;
    if (state.released && state.inputs === 0) this.end(sessionId); else void this.#tell();
  }
  /** The person took the computer back. Over once the input under way is broken off, even while the model is still answering. */
  release(sessionId: string): void {
    const state = this.#states.get(sessionId);
    if (state?.inputs) state.released = true; else this.end(sessionId);
  }
  /** The run has ended, or the computer was given back. */
  end(sessionId: string): void { if (this.#states.delete(sessionId)) void this.#tell(); }

  /** Telling never fails a call. */
  async #tell(): Promise<void> { try { await this.#changed(this); } catch { /* nobody to tell */ } }
}
