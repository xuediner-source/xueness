/**
 * The Android app around the page, when there is one: what it knows about the connection, and its menu. Older apps
 * lack `pageShown`; they keep their own line above the page.
 */
type Bridge = { showMenu?(): void; connection?(): string; pageShown?(background: string, dark: boolean): void };
export type NativeConnection = { name: string; network: string; app: string; update: string };

const bridge = (): Bridge | null => (window as { XuenessNative?: Bridge }).XuenessNative ?? null;
export const hasConnectionMenu = (): boolean => typeof bridge()?.showMenu === "function";
export const showConnectionMenu = (): void => bridge()?.showMenu?.();

export function nativeConnection(): NativeConnection | null {
  try {
    const value = JSON.parse(bridge()?.connection?.() || "null") as Partial<NativeConnection> | null;
    return value && typeof value.name === "string" ? { name: value.name, network: String(value.network ?? ""), app: String(value.app ?? ""), update: String(value.update ?? "") } : null;
  } catch { return null; }
}

/** The page's background as the app's bars need it. Rendered, because the colour may be written in any notation. */
export function backgroundHex(css: string): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || !css) return null;
  context.fillStyle = css; context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `#${[r!, g!, b!].map(part => part.toString(16).padStart(2, "0")).join("")}`;
}

/** Tells the app which background surrounds it, now and whenever the appearance changes. */
export function followPageColors(page: HTMLElement): () => void {
  if (typeof bridge()?.pageShown !== "function") return () => undefined;
  let last = "";
  const tell = (): void => {
    const hex = backgroundHex(getComputedStyle(page).backgroundColor), dark = document.documentElement.classList.contains("dark");
    if (!hex || `${hex}${dark}` === last) return;
    last = `${hex}${dark}`;
    bridge()?.pageShown?.(hex, dark);
  };
  tell();
  const observer = new MutationObserver(() => requestAnimationFrame(tell));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-xn-palette", "data-xn-theme"] });
  return () => observer.disconnect();
}
