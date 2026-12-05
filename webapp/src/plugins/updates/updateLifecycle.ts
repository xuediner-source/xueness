export type PollableUpdateState = { phase?: string } | null;

type PollOptions<T extends PollableUpdateState> = {
  readStatus: (signal?: AbortSignal) => Promise<T>;
  onStatus: (state: T) => void;
  onError: (error: unknown) => void;
  compact: boolean;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancel?: (handle: unknown) => void;
  visible?: () => boolean;
  subscribeVisibility?: (listener: () => void) => () => void;
};

/** Start one bounded status poller. The returned disposer prevents stale or
 * queued callbacks from starting more requests after the panel is disabled. */
export function startUpdateStatusPolling<T extends PollableUpdateState>(options: PollOptions<T>): () => void {
  const schedule = options.schedule ?? ((callback, delay) => setTimeout(callback, delay));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const visible = options.visible ?? (() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const subscribeVisibility = options.subscribeVisibility ?? ((listener: () => void) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  });
  let active = true;
  let unsupported = false;
  let timer: unknown;
  let controller: AbortController | null = null;
  let failures = 0;
  const clearTimer = () => {
    if (timer !== undefined) {
      cancel(timer);
      timer = undefined;
    }
  };
  const poll = async () => {
    if (!active || unsupported || controller || !visible()) return;
    const current = new AbortController();
    controller = current;
    let next: T | null = null;
    try {
      next = await options.readStatus(current.signal);
      if (active && !current.signal.aborted && controller === current) {
        failures = 0;
        if (next?.phase === "unsupported") unsupported = true;
        options.onStatus(next);
      }
    } catch (error) {
      if (active && !current.signal.aborted && controller === current) {
        failures += 1;
        options.onError(error);
      }
    } finally {
      if (controller === current) {
        controller = null;
        if (active && !unsupported && visible()) {
          const base = next && ["checking", "downloading", "installing", "opening-installer"].includes(next.phase ?? "")
            ? 1000
            : options.compact ? 30000 : 10000;
          const delay = failures > 0 ? Math.min(120_000, base * 2 ** Math.min(failures, 3)) : base;
          clearTimer();
          timer = schedule(() => { timer = undefined; void poll(); }, delay);
        }
      }
    }
  };
  const onVisibility = () => {
    clearTimer();
    if (!visible()) {
      const previous = controller;
      controller = null;
      previous?.abort();
    } else if (!unsupported) {
      void poll();
    }
  };
  const unsubscribe = subscribeVisibility(onVisibility);
  void poll();
  return () => {
    active = false;
    clearTimer();
    unsubscribe();
    const previous = controller;
    controller = null;
    previous?.abort();
  };
}

export type UpdateActionState = { phase?: string; canDownload?: boolean; canInstall?: boolean; installMode?: string } | null;

export function updateActionAvailability(state: UpdateActionState, busy: boolean) {
  const phase = state?.phase;
  const manualReady = phase === "ready" && state?.installMode === "open-dmg";
  return {
    checkDisabled: busy || !state || ["unsupported", "disabled", "downloading", "installing"].includes(phase ?? ""),
    downloadDisabled: busy || !state?.canDownload,
    installDisabled: busy || !(state?.canInstall || manualReady),
    cancelDisabled: busy,
  };
}
