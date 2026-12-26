/**
 * Fetches the views people open most while nobody is using the window, one after another with a pause in between. A click then
 * only has to draw them, and a service that is busy just then cannot leave the middle of the window empty. It never competes
 * with what somebody is doing: any click or key puts it off.
 */
const VIEWS: readonly (() => Promise<unknown>)[] = [
  () => import('../sessions/WorkbenchConversation'), () => import('./WorkbenchSettingsPanel'), () => import('../files/FileBrowser'), () => import('../git/XuenessGitView'),
  () => import('../extensions'), () => import('../automation'), () => import('../../XuenessPluginManager'), () => import('../memory/MemoryOcean'), () => import('../terminal'),
];
const QUIET_MS = 8000, PAUSE_MS = 700, SIGNS = ['pointerdown', 'keydown', 'wheel'] as const;

export function preloadViews(views: readonly (() => Promise<unknown>)[] = VIEWS, quietMs = QUIET_MS, pauseMs = PAUSE_MS): () => void {
  let stopped = false, last = Date.now(), at = 0, timer: ReturnType<typeof setTimeout>;
  const busy = (): void => { last = Date.now(); };
  const later = (ms: number): void => { timer = setTimeout(next, ms); };
  function next(): void {
    const view = views[at], left = quietMs - (Date.now() - last);
    if (stopped) return;
    if (!view) { stop(); return; }
    if (left > 0 || document.visibilityState === 'hidden') { later(Math.max(left, 1000)); return; }
    at += 1;
    void view().catch(() => {}).finally(() => { if (!stopped) later(pauseMs); });
  }
  function stop(): void { stopped = true; clearTimeout(timer); for (const sign of SIGNS) removeEventListener(sign, busy, true); }
  for (const sign of SIGNS) addEventListener(sign, busy, { capture: true, passive: true });
  later(quietMs);
  return stop;
}
