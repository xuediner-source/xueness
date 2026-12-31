/**
 * OS Computer Use, told to the person: the desktop shell shows a strip above all windows while a conversation reads or works
 * this computer (`desktop/src/computer-control.cjs`), and the page shows it in its running marks. The strip's stop button and
 * its shortcut come back here.
 */
import { DesktopControl } from "@xueness/plugin-os_cua";
type Row = Record<string, unknown>;

export interface ControlQuestion { id: number; why?: string; what: string }
/** What is done this moment; `x` and `y` are a place of the screen, in its own points. */
export interface ControlStep { verb: string; name?: string; x?: number; y?: number }
export interface ComputerControlOptions {
  /** Electron, over its private pipe; absent, there is no desktop to control. */
  bridge?: { request(message: Row, timeoutSeconds: number): Promise<Row> };
  /** The conversation waits for the person to approve something. */
  waiting(sessionId: string): boolean;
  /** What the person is asked right now, when the capsule itself can take the answer. */
  question?(sessionId: string): ControlQuestion | null;
  /** What is done this moment, where somebody can say it. */
  step?(sessionId: string): ControlStep | null;
  title(sessionId: string): Promise<string>;
  answer?(sessionId: string, id: number, yes: boolean): void;
  /** A plugin works the computer, not a conversation. */
  plugin?(sessionId: string): string | null;
  stop(sessionId: string): Promise<unknown>;
  pollMs?: number;
}
const SID = /^[0-9a-f]{32}$/;
/** How long an input waits at most for the strip to let the pointer through. */
const CLEAR_SECONDS = 0.5;
const clean = (value: string): string => Array.from(value.replace(/[\p{C}\s]+/gu, " ").trim()).slice(0, 80).join("");

export function createComputerControl(options: ComputerControlOptions) {
  const titles = new Map<string, string>();
  let timer: ReturnType<typeof setInterval> | null = null, shown = "", closed = false;
  const waits = (sid: string): boolean => { try { return options.waiting(sid); } catch { return false; } };
  const asked = (sid: string): Row | null => { try { const found = options.question?.(sid); return found ? { id: found.id, why: found.why ?? "", what: clean(found.what) } : null; } catch { return null; } };
  const stepOf = (sid: string): Row | null => {
    try {
      const found = options.step?.(sid);
      return found ? { verb: found.verb.slice(0, 20), name: clean(found.name ?? ""), ...(Number.isFinite(found.x) && Number.isFinite(found.y) ? { x: Math.round(found.x!), y: Math.round(found.y!) } : {}) } : null;
    } catch { return null; }
  };
  const state = (sid: string): string => JSON.stringify([waits(sid), asked(sid), stepOf(sid)]);
  const send = async (message: Row): Promise<void> => { if (options.bridge && !closed) try { await options.bridge.request({ type: "computer-control", ...message }, CLEAR_SECONDS); } catch { /* the shell is busy or closing; the work goes on */ } };
  const show = (control: DesktopControl): Promise<void> => {
    const current = control.current();
    if (!current) { if (timer) clearInterval(timer); timer = null; shown = ""; titles.clear(); return send({ active: false }); }
    const { sessionId } = current;
    shown = state(sessionId);
    if (!titles.has(sessionId)) {
      titles.set(sessionId, "");
      void options.title(sessionId).then((title) => { if (titles.has(sessionId) && clean(title)) { titles.set(sessionId, clean(title)); void show(control); } }, () => {});
    }
    // An approval is asked for and answered without a call of ours, so it is looked at while the strip is up.
    timer ??= setInterval(() => { const now = control.current(); if (now && state(now.sessionId) !== shown) void show(control); }, options.pollMs ?? 500);
    timer.unref?.();
    const question = asked(sessionId), step = stepOf(sessionId);
    return send({ active: true, sessionId, phase: current.phase, acting: current.acting, waiting: waits(sessionId), startedAt: current.startedAt, steps: current.steps, title: titles.get(sessionId) ?? "", ...(question ? { question } : {}), ...(step ? { step } : {}) });
  };
  const control = new DesktopControl({ onChange: show });
  return {
    control,
    /** For the page's running marks. */
    activity: (): Row[] => control.list().map(({ sessionId, phase, startedAt, steps }) => ({ id: sessionId, sessionId, phase, startedAt, steps, waiting: waits(sessionId), ...(options.plugin?.(sessionId) ? { plugin: options.plugin(sessionId) } : {}) })),
    /** Only a conversation that has the computer can be stopped from the strip. */
    async stop(sessionId: unknown): Promise<boolean> {
      if (typeof sessionId !== "string" || !SID.test(sessionId) || !control.list().some((state) => state.sessionId === sessionId)) return false;
      await options.stop(sessionId);
      control.release(sessionId);
      return true;
    },
    /** An answer given in the capsule: only for what it shows at this moment. */
    answer(sessionId: unknown, id: unknown, yes: unknown): boolean {
      if (typeof sessionId !== "string" || !SID.test(sessionId) || typeof yes !== "boolean" || typeof id !== "number" || asked(sessionId)?.id !== id) return false;
      try { options.answer?.(sessionId, id, yes); } catch { return false; }
      return true;
    },
    close(): void { closed = true; if (timer) clearInterval(timer); timer = null; },
  };
}
