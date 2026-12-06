/**
 * LIFO in-memory back navigation stack for mobile modals, bottom sheets, search bars, and routes.
 * Exposes `window.__xnHandleBack` so Android WebView (`MainActivity.java`) consults JS before
 * calling `webView.goBack()` or `moveTaskToBack(true)`.
 */
import { useEffect, useRef } from "react";

export type BackHandler = () => boolean | void;

type Entry = { id: number; fn: BackHandler };

let nextId = 1;
const stack: Entry[] = [];

/** Push a back handler onto the LIFO stack; returns an idempotent disposer. */
export function pushBackHandler(fn: BackHandler): () => void {
  const id = nextId++;
  stack.push({ id, fn });
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const index = stack.findIndex(item => item.id === id);
    if (index >= 0) stack.splice(index, 1);
  };
}

/**
 * Dispatch a back gesture from top to bottom of the stack.
 * A handler returning `false` declines consumption so the next handler (or Android) can handle it.
 */
export function handleMobileBack(): boolean {
  const snapshot = [...stack];
  for (let index = snapshot.length - 1; index >= 0; index -= 1) {
    const entry = snapshot[index]!;
    if (!stack.some(item => item.id === entry.id)) continue;
    const result = entry.fn();
    if (result !== false) return true;
  }
  return false;
}

/** Bind `window.__xnHandleBack` for the Android WebView native back dispatcher. */
export function installMobileBackBridge(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __xnHandleBack?: () => boolean }).__xnHandleBack = handleMobileBack;
}

/** Register a LIFO back handler while `active` is true; keeps stack order stable across re-renders. */
export function useBackHandler(active: boolean, onBack: BackHandler): void {
  const handlerRef = useRef(onBack);
  handlerRef.current = onBack;
  useEffect(() => {
    if (!active) return undefined;
    return pushBackHandler(() => handlerRef.current());
  }, [active]);
}
