/**
 * Where the phone page is, kept in the browser's history so Android's back gesture works: the three home tabs share
 * one entry, everything opened from them is pushed on top. The Tavern is such a page, not a home of its own.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { installMobileBackBridge } from "./mobileBackStack";
import type { TavernTab } from "./phonePluginHost";

export type HomeTab = "now" | "tasks" | "desk";
export type Route =
  | { view: "home"; tab: HomeTab }
  | { view: "chat"; id: string | null }
  | { view: "tavern"; tab: TavernTab }
  | { view: "tavern-chat"; id: string };
type NavState = { xnMobile: true; depth: number; route: Route; sheet: boolean; chatNonce: number };

/** `history.back()` answers with popstate; a page that never does is moved by hand after this long. */
const POP_WAIT_MS = 120;
const HOME: Route = { view: "home", tab: "now" };

export type MobileNav = {
  route: Route; sheet: boolean; chatNonce: number;
  routeRef: MutableRefObject<Route>; sheetRef: MutableRefObject<boolean>; chatNonceRef: MutableRefObject<number>;
  push(route: Route, sheet: boolean, nonce?: number): void;
  replace(route: Route, sheet?: boolean, nonce?: number): void;
  /** Goes back until `depth` pages lie under the new one, then shows it. */
  settle(route: Route, depth?: number): void;
  pop(fallback: () => void): void;
  /** Home, on the tab last shown. */
  home(tab?: HomeTab): void;
  tavernTab(): TavernTab;
};

export function useMobileNav(): MobileNav {
  const [route, setRoute] = useState<Route>(HOME), [sheet, setSheet] = useState(false), [chatNonce, setChatNonce] = useState(0);
  const routeRef = useRef(route); routeRef.current = route;
  const sheetRef = useRef(sheet); sheetRef.current = sheet;
  const chatNonceRef = useRef(chatNonce); chatNonceRef.current = chatNonce;
  const depth = useRef(0), pops = useRef(0), timer = useRef<number | null>(null);
  const waiting = useRef<{ route: Route; depth: number } | null>(null);
  const lastHome = useRef<HomeTab>("now"), lastTavern = useRef<TavernTab>("stories");

  const clearTimer = useCallback(() => {
    if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
  }, []);
  const remember = (next: Route): void => {
    if (next.view === "home") lastHome.current = next.tab;
    if (next.view === "tavern") lastTavern.current = next.tab;
  };
  const write = useCallback((mode: "push" | "replace", next: Route, nextSheet: boolean, nonce: number) => {
    remember(next);
    setRoute(next); setSheet(nextSheet); setChatNonce(nonce);
    const state: NavState = { xnMobile: true, depth: depth.current, route: next, sheet: nextSheet, chatNonce: nonce };
    try { window.history[mode === "push" ? "pushState" : "replaceState"](state, ""); } catch { /* A page without history still shows the route. */ }
  }, []);
  const replace = useCallback((next: Route, nextSheet = false, nonce = chatNonceRef.current) => write("replace", next, nextSheet, nonce), [write]);
  const push = useCallback((next: Route, nextSheet: boolean, nonce = chatNonceRef.current) => {
    clearTimer(); waiting.current = null;
    depth.current += 1;
    write("push", next, nextSheet, nonce);
  }, [clearTimer, write]);

  useEffect(() => {
    installMobileBackBridge();
    try { window.history.replaceState({ xnMobile: true, depth: 0, route: HOME, sheet: false, chatNonce: 0 } satisfies NavState, ""); } catch { /* as above */ }
    const onPop = (event: PopStateEvent) => {
      pops.current += 1;
      clearTimer();
      const target = waiting.current;
      if (target) { waiting.current = null; depth.current = target.depth; replace(target.route); return; }
      const state = event.state as Partial<NavState> | null;
      if (state?.xnMobile && state.route) {
        depth.current = typeof state.depth === "number" ? state.depth : 0;
        remember(state.route);
        setRoute(state.route); setSheet(Boolean(state.sheet));
        if (typeof state.chatNonce === "number") setChatNonce(state.chatNonce);
      } else { depth.current = 0; setSheet(false); setRoute(HOME); }
    };
    window.addEventListener("popstate", onPop);
    return () => { clearTimer(); window.removeEventListener("popstate", onPop); };
  }, [clearTimer, replace]);

  const settle = useCallback((next: Route, under = 0) => {
    clearTimer();
    remember(next);
    const steps = depth.current - under;
    if (steps <= 0) { replace(next); return; }
    depth.current = under; setRoute(next); setSheet(false);
    waiting.current = { route: next, depth: under };
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!waiting.current) return;
      waiting.current = null; replace(next);
    }, POP_WAIT_MS);
    try { window.history.go(-steps); } catch { clearTimer(); waiting.current = null; replace(next); }
  }, [clearTimer, replace]);

  const pop = useCallback((fallback: () => void) => {
    clearTimer();
    if (depth.current <= 0) { fallback(); return; }
    const seen = pops.current;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (pops.current !== seen) return;
      depth.current = 0; fallback();
    }, POP_WAIT_MS);
    try { window.history.back(); } catch { clearTimer(); depth.current = 0; fallback(); }
  }, [clearTimer]);

  const home = useCallback((tab: HomeTab = lastHome.current) => settle({ view: "home", tab }), [settle]);
  const tavernTab = useCallback(() => lastTavern.current, []);
  return { route, sheet, chatNonce, routeRef, sheetRef, chatNonceRef, push, replace, settle, pop, home, tavernTab };
}
