/**
 * Platform adaptation port for OS Computer Use (F12.03).
 *
 * A desktop host wires an `OsAdapterPort`, and every tool call goes through it. Platforms
 * without a wired adapter are explicitly unavailable — the tools answer with a
 * stable "unavailable" result instead of pretending to act.
 */

export interface OsBounds { x: number; y: number; w: number; h: number }
export interface OsPoint { x: number; y: number }
export interface OsRegion { x: number; y: number; width: number; height: number }
export interface OsDisplay { id: string; bounds: OsBounds; scaleFactor: number; primary: boolean; name?: string }

/** A toplevel window as the adapter sees it; bounds are in virtual-screen units. */
export interface OsWindow {
  id: string;
  title: string;
  app: string;
  bounds: OsBounds;
  focused: boolean;
  minimized?: boolean;
  /** The program behind it, without its ending; only for a caller that asked for boxes. */
  exe?: string;
}

/** One bounded interaction per call; there is no free-form script surface. */
export const KEY_MODIFIERS = ["cmd", "ctrl", "alt", "shift"] as const;
export type KeyModifier = typeof KEY_MODIFIERS[number];

/** Pointer coordinates are window points, or pixels of a captured window frame (`image` + optional `frameId`). */
type Coords = { coords?: "window" | "image"; frameId?: string };
/** `auto` acts on a ref through UI Automation where the element offers it, `a11y` only that way, `event` only with real input. */
export type InputStrategy = "auto" | "a11y" | "event";
export type PasteFormat = "text" | "md" | "html";
export type SelectionType = "text" | "cursor_before" | "cursor_after";
export type ScrollDirection = "up" | "down" | "left" | "right";
type Common = { windowId?: string; element?: string; strategy?: InputStrategy };
export type OsInputAction =
  | ({ type: "click"; x?: number; y?: number; ref?: string; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[]; count?: number } & Common & Coords)
  | ({ type: "double_click"; x?: number; y?: number; ref?: string } & Common & Coords)
  | ({ type: "scroll"; x?: number; y?: number; ref?: string; deltaY?: number; deltaX?: number; direction?: ScrollDirection; pages?: number } & Common & Coords)
  | ({ type: "drag"; x?: number; y?: number; ref?: string; toX?: number; toY?: number; toRef?: string; modifiers?: KeyModifier[] } & Common & Coords)
  | ({ type: "key"; key: string; modifiers?: KeyModifier[]; repeat?: number; holdSeconds?: number; ref?: string } & Common)
  | ({ type: "text"; text: string; ref?: string } & Common)
  | ({ type: "set_value"; ref: string; text: string } & Common)
  | ({ type: "select"; ref: string; option: string } & Common)
  | ({ type: "paste"; text: string; format?: PasteFormat; ref?: string } & Common)
  | ({ type: "select_text"; ref: string; text: string; prefix?: string; suffix?: string; selectionType?: SelectionType } & Common)
  | ({ type: "perform_action"; ref: string; action: string } & Common)
  | ({ type: "mouse_move"; x?: number; y?: number; ref?: string } & Common & Coords)
  | ({ type: "mouse_down"; x?: number; y?: number; ref?: string; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[] } & Common & Coords)
  | ({ type: "mouse_up"; x?: number; y?: number; ref?: string; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[] } & Common & Coords)
  | ({ type: "wait"; seconds?: number; text?: string; textGone?: string } & Common);

/**
 * What an adapter receives: refs resolved by the plugin. An adapter with `elementActions` gets the element's
 * runtime id (`rid`) and finds the element again itself; others get the snapshot's point as `x`, `y`.
 * `expect` is the window's bounds when the points were taken from a screenshot: a moved or resized window
 * makes them stale, and the adapter refuses before sending anything.
 */
type AdapterCommon = { windowId?: string; strategy?: InputStrategy; expect?: OsBounds; /** The element's name as the caller saw it: the adapter refuses when it goes by another one by now. */ label?: string };
export type AdapterInputAction =
  | ({ type: "click"; x: number; y: number; rid?: string; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[]; count?: number } & AdapterCommon)
  | ({ type: "double_click"; x: number; y: number; rid?: string } & AdapterCommon)
  | ({ type: "scroll"; x: number; y: number; rid?: string; deltaY: number; deltaX?: number; direction?: ScrollDirection; pages?: number } & AdapterCommon)
  | ({ type: "drag"; x: number; y: number; rid?: string; toX: number; toY: number; toRid?: string; modifiers?: KeyModifier[] } & AdapterCommon)
  | ({ type: "key"; key: string; modifiers?: KeyModifier[]; repeat?: number; holdSeconds?: number; rid?: string } & AdapterCommon)
  | ({ type: "text"; text: string; rid?: string } & AdapterCommon)
  | ({ type: "set_value"; rid: string; text: string } & AdapterCommon)
  | ({ type: "select"; rid: string; option: string } & AdapterCommon)
  | ({ type: "paste"; text: string; format?: PasteFormat; /** Made from the format by an adapter whose helper takes it so. */ html?: string; rid?: string } & AdapterCommon)
  | ({ type: "select_text"; rid: string; text: string; prefix?: string; suffix?: string; selectionType?: SelectionType } & AdapterCommon)
  | ({ type: "perform_action"; rid: string; action: string } & AdapterCommon)
  | ({ type: "mouse_move"; x: number; y: number } & AdapterCommon)
  | ({ type: "mouse_down"; x?: number; y?: number; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[] } & AdapterCommon)
  | ({ type: "mouse_up"; x?: number; y?: number; button?: "left" | "right" | "middle"; modifiers?: KeyModifier[] } & AdapterCommon)
  | ({ type: "wait"; seconds?: number } & AdapterCommon);

/** One element as the adapter reports it after input (labels and states, never a password value). */
export interface OsElementBrief { role: string; label?: string; value?: string; toggle?: string; selected?: boolean; expanded?: boolean; password?: boolean; otherApp?: boolean }
/**
 * How far an action got (ZCode's receipt): `accepted` the app took it, `possibly_sent` it may have reached the
 * app but the outcome is unknown (never repeat it without observing first), `not_sent` nothing was sent.
 */
export type DispatchStatus = "accepted" | "possibly_sent" | "not_sent";
export interface OsInputOutcome {
  applied: boolean;
  /** `ui_automation` when a pattern of the element did the work, `input` for real pointer or keyboard input. */
  path?: "ui_automation" | "input";
  /** Set when the UI Automation call was still running at its deadline (a modal dialog it opened, say). */
  pending?: boolean;
  /** Whether the element shows what was asked for afterwards: the value of a field, the item chosen, the text taken from the clipboard. */
  confirmed?: boolean;
  /** Read back after the input settled. */
  after?: { targetInFront?: boolean; frontWindow?: string; focused?: OsElementBrief; target?: OsElementBrief; targetGone?: boolean; dialog?: OsWindow };
}

export interface ScreenCapture {
  pngBase64: string;
  width: number;
  height: number;
  /** Screen-space bounds before scaling, including Retina downsampling. */
  bounds?: OsBounds;
  /** True when the captured interior frame has zero pixel variance (e.g. non-interactive desktop or occluded GPU surface). */
  blankFrame?: boolean;
}

export interface OsSnapshotNode {
  depth: number; role: string; label?: string; enabled?: boolean; point?: { x: number; y: number };
  /** Element ref (`w7`), stable across views of the window where the adapter gives runtime ids (`rid`). */
  ref?: string; rid?: string;
  /** Its frame in window points; only for a caller that asked for boxes. */
  box?: OsBounds;
  focused?: boolean; actions?: string[];
  value?: string; toggle?: string; selected?: boolean; expanded?: boolean; password?: boolean;
  /** How far something that scrolls is scrolled, in percent. */
  scroll?: number;
  /** Found by its words although it is out of view. */
  offscreen?: boolean;
  /** The top of an open menu or drop-down list, which is a window of its own over this one. */
  popup?: boolean;
}
export interface OsSnapshot {
  window: OsWindow;
  nodes: OsSnapshotNode[];
  truncated: boolean;
  /** How many elements had the words that were looked for. */
  matches?: number;
  /** A dialog the window owns that takes input instead of it (a modal message box, a file dialog). */
  dialog?: OsWindow;
}
/** Words read from the picture of a window, by language: lines of words, each with its text and its place in the window. */
export interface OsWords { bounds: OsBounds; readings: { language: string; lines: [text: string, x: number, y: number, w: number, h: number][][] }[] }
/** An installed application as the Start menu lists it, and what opening one did. */
export interface OsApp { name: string }
export interface OsRunningApp { pid: number; name: string; active: boolean; windowCount: number }
export interface OsOpenedApp { name: string; windows: OsWindow[] }
export interface OsAccessStatus {
  ready: boolean;
  platform: string;
  backend?: string;
  accessibility: "granted" | "denied" | "unknown";
  screenRecording: "granted" | "denied" | "unknown";
  interactiveDesktop?: boolean;
  elevated?: boolean;
  displays?: OsDisplay[];
  cursor?: OsPoint;
  message?: string;
}
export type SnapshotFilter = "all" | "interactive";
/** `query`: only elements with these words, also out of view. `rid`: one element with what is in it and its text in full. */
export interface InspectOptions { filter?: SnapshotFilter; query?: string; rid?: string }

/**
 * What a plugin of the host may do beyond the chat's own tools. Browser windows take no input from a chat (owner decision,
 * 2026-12-01); the owner allowed it for Geodesic alone (2026-12-27), which asks before each payment, sending, deletion and
 * sign-in. It is set where the host makes the adapter and travels next to the action, never inside it, so no model can
 * write it. Terminals, password fields and windows run as administrator stay as they are for everybody.
 */
export interface AdapterScope { browserInput?: boolean; /** Frames of elements, and up to this many of them. */ boxes?: number }

/** What a platform adapter implements; `windowId` on input maps window-relative coordinates. */
export interface OsAdapterPort {
  platform: string;
  available: boolean;
  unavailableReason?: string;
  /** The adapter finds snapshot elements again by `rid` and supports `set_value`, `select`, `select_text`, `perform_action`. */
  elementActions?: boolean;
  listWindows(signal?: AbortSignal, options?: { app?: string; includeMinimized?: boolean }): Promise<OsWindow[]>;
  captureScreen(options: { windowId?: string; displayId?: string; region?: OsRegion }, signal?: AbortSignal): Promise<ScreenCapture>;
  /** `inspectWindow` takes `query` and `rid`; without it the plugin looks through what was read. */
  deepInspect?: boolean;
  inspectWindow?(windowId: string, signal?: AbortSignal, options?: InspectOptions): Promise<OsSnapshot>;
  /** The words in the picture of a window, read on this computer. */
  readWords?(windowId: string, signal?: AbortSignal): Promise<OsWords>;
  /** `quick`: another step follows at once, so the adapter need not wait for the window to come to rest. */
  performInput(action: AdapterInputAction, signal?: AbortSignal, options?: { quick?: boolean }): Promise<OsInputOutcome>;
  /** Installed applications by Start-menu name, running GUI processes, and opening one by its exact name. */
  listApps?(signal?: AbortSignal): Promise<OsApp[]>;
  listRunningApps?(signal?: AbortSignal): Promise<OsRunningApp[]>;
  openApp?(name: string, signal?: AbortSignal): Promise<OsOpenedApp>;
  listDisplays?(signal?: AbortSignal): Promise<OsDisplay[]>;
  cursorPosition?(signal?: AbortSignal): Promise<OsPoint>;
  readClipboard?(signal?: AbortSignal): Promise<{ text: string }>;
  writeClipboard?(text: string, signal?: AbortSignal): Promise<{ ok: boolean; characters: number }>;
  checkAccess?(signal?: AbortSignal): Promise<OsAccessStatus>;
  stop?(): void;
}

export interface AdapterAvailability {
  platform: string;
  available: boolean;
  unavailableReason?: string;
}

/** Platforms a bundled adapter could be wired for; the probe decides whether one actually is. */
export const ADAPTER_PLATFORMS: readonly string[] = ["darwin", "win32"];

const UNWIRED = "no OS computer-use adapter is wired for this platform";

/**
 * Resolve adapter availability for `platform`: supported platforms report
 * available only when `probe` confirms a wired adapter; everything else
 * (including plain Linux desktop hosts) is explicitly unavailable.
 */
export function platformAdapter(platform: string, probe?: () => boolean): AdapterAvailability {
  if (!ADAPTER_PLATFORMS.includes(platform)) return { platform, available: false, unavailableReason: UNWIRED };
  const wired = probe ? probe() : false;
  return wired ? { platform, available: true } : { platform, available: false, unavailableReason: UNWIRED };
}

/** The plugin's default adapter: nothing wired, so every call is explicitly unavailable. */
export function unwiredAdapter(platform: string): OsAdapterPort {
  const view = platformAdapter(platform);
  const refuse = (): never => {
    throw Object.assign(new Error(`OS computer-use is unavailable on ${platform}: ${view.unavailableReason}`), { code: "os_cua_unavailable" });
  };
  return { platform, available: false, unavailableReason: view.unavailableReason,
    async listWindows(): Promise<never> { return refuse(); },
    async captureScreen(): Promise<never> { return refuse(); },
    async performInput(): Promise<never> { return refuse(); } };
}
