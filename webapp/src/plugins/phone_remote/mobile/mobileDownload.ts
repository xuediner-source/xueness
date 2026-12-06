/**
 * Phone file export helper & Android WebView blob/data download bridge.
 * In Android WebView, `<a download href="blob:...">` is ignored natively, so we forward blob/data exports
 * to `window.XuenessNative.saveDownload(filename, mimeType, base64)` which opens Android's Save picker.
 */

type XuenessNativeBridge = {
  saveDownload?(filename: string, mimeType: string, base64Data: string): void;
};

const EXT_MIMES: readonly [RegExp, string][] = [
  [/\.png$/i, "image/png"],
  [/\.md$/i, "text/markdown"],
  [/\.txt$/i, "text/plain"],
  [/\.jsonl$/i, "application/x-ndjson"],
  [/\.json$/i, "application/json"],
];

function nativeBridge(): XuenessNativeBridge | undefined {
  const win = typeof window !== "undefined" ? (window as unknown as { XuenessNative?: XuenessNativeBridge }) : undefined;
  return win?.XuenessNative;
}

/** True when running inside the Android WebView with the native SAF save bridge installed. */
export function isNativeDownloadBridge(): boolean {
  return Boolean(nativeBridge()?.saveDownload);
}

export function sanitizeDownloadName(name: string, fallback = "tavern-export.json"): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 120);
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
}

function resolveMime(name: string, mimeType?: string): string {
  const clean = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (clean && clean !== "application/octet-stream") return clean;
  for (const [pattern, mime] of EXT_MIMES) {
    if (pattern.test(name)) return mime;
  }
  return "application/json";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("failed to read export data"));
    reader.readAsDataURL(blob);
  });
}

/** Save a generated file cleanly on both Android WebView (via ACTION_CREATE_DOCUMENT) and mobile browsers. */
export async function saveMobileFile(name: string, content: Blob | string, mimeType?: string): Promise<void> {
  const safeName = sanitizeDownloadName(name);
  const cleanMime = resolveMime(safeName, mimeType ?? (content instanceof Blob ? content.type : undefined));
  const blobType = cleanMime.startsWith("text/") || cleanMime === "application/json" || cleanMime === "application/x-ndjson"
    ? `${cleanMime};charset=utf-8`
    : cleanMime;
  const blob = typeof content === "string" ? new Blob([content], { type: blobType }) : content;
  const bridge = nativeBridge();
  if (bridge?.saveDownload) {
    const base64 = await blobToBase64(blob);
    bridge.saveDownload(safeName, cleanMime, base64);
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let bridgeInstalled = false;

/**
 * Intercept `<a download href="blob:...">` / `data:` clicks inside the Android WebView so optional plugins
 * (such as TavernPanel's built-in PNG/JSON card & worldbook export buttons) save natively without extra code.
 */
export function installNativeDownloadBridge(): void {
  if (bridgeInstalled || typeof window === "undefined" || !nativeBridge()?.saveDownload) return;
  bridgeInstalled = true;
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function patchedAnchorClick(this: HTMLAnchorElement): void {
    const bridge = nativeBridge();
    const downloadName = this.getAttribute("download");
    const href = this.getAttribute("href") ?? "";
    if (bridge?.saveDownload && downloadName !== null && (href.startsWith("blob:") || href.startsWith("data:"))) {
      const safeName = sanitizeDownloadName(downloadName || "tavern-export.json");
      void fetch(href)
        .then(res => res.blob())
        .then(async blob => {
          const base64 = await blobToBase64(blob);
          bridge.saveDownload?.(safeName, resolveMime(safeName, blob.type), base64);
        })
        .catch(() => {
          originalClick.call(this);
        });
      return;
    }
    originalClick.call(this);
  };
}
