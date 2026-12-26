/**
 * A run lasts minutes, and the request that started it stays open that long. Whoever waits for its answer keeps the message
 * in the box and every button locked: the phone could neither stop its own run nor approve what that run asked for. So the
 * phone waits until the computer has taken the request, and hears about the end later.
 */
export type RunOutcome = { ok: boolean; accepted?: boolean; error?: string };

/** Resolves as soon as `start` says the request was taken, or with its answer when that comes first. `later` gets the answer after that. */
export function untilAccepted(start: (accepted: () => void) => Promise<RunOutcome>, later: (result: RunOutcome) => void): Promise<RunOutcome> {
  return new Promise((resolve, reject) => {
    let taken = false;
    const accepted = (): void => { if (!taken) { taken = true; resolve({ ok: true, accepted: true }); } };
    start(accepted).then(result => { if (taken) later(result); else resolve(result); },
      (cause: unknown) => { if (taken) later({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }); else reject(cause); });
  });
}
