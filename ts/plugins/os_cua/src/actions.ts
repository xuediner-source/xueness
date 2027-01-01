/**
 * The actions a model may send to a window, checked before anything reaches the desktop, and their resolution
 * to what an adapter takes. The broader action set (modifier clicks, click counts, chords in one string, key
 * repeat/hold, paste, select_text, perform_action, horizontal/directional scroll, drag, screenshot frame coords)
 * follows ZCode's Computer Use tool surface (zai-org/ZCode, Apache-2.0: `zcode-cua-plugin/skills/computer-use/SKILL.md`).
 */
import { KEY_MODIFIERS, type AdapterInputAction, type InputStrategy, type KeyModifier, type OsInputAction, type OsSnapshotNode, type PasteFormat, type ScrollDirection, type SelectionType } from "./platform.ts";
import { REF } from "./refs.ts";

type Row = Record<string, unknown>;
export const MAX_COORD = 32767;
export const MAX_TEXT_CHARS = 5000;
export const MAX_KEY_REPEAT = 50;
export const KEYS = ["enter", "tab", "esc", "escape", "backspace", "delete", "insert", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "space",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12", "apps"] as const;
export const ALLOWED_SECONDARY_ACTIONS = new Set([
  "invoke", "toggle", "select", "add_to_selection", "remove_from_selection",
  "expand", "collapse", "scroll_into_view", "focus", "context_menu",
]);
const KEY_ALIASES: Record<string, string> = { arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", return: "enter", kpenter: "enter",
  del: "delete", ins: "insert", spacebar: "space", prior: "pageup", next: "pagedown", menu: "apps", contextmenu: "apps" };
const MODIFIER_ALIASES: Record<string, KeyModifier> = { ctrl: "ctrl", control: "ctrl", controll: "ctrl", controlr: "ctrl", ctl: "ctrl",
  alt: "alt", altl: "alt", altr: "alt", option: "alt", opt: "alt", shift: "shift", shiftl: "shift", shiftr: "shift",
  cmd: "cmd", command: "cmd", win: "cmd", windows: "cmd", super: "cmd", superl: "cmd", meta: "cmd", metal: "cmd" };
export function normalizeKey(key: string): string {
  if (key.length === 1) return key;
  const flat = key.toLowerCase().replace(/[\s_-]+/g, "");
  return KEY_ALIASES[flat] ?? flat;
}

/** `ctrl+shift+s`, `Control_L+a`, `super+c`: modifiers and one key. A lone `+` is the plus key. */
export function parseChord(text: string): { key: string; modifiers: KeyModifier[] } | null {
  if (text.length <= 1 || !text.includes("+")) return null;
  const parts = text.endsWith("++") ? [...text.slice(0, -2).split("+"), "+"] : text.split("+");
  if (parts.some((part) => part.trim() === "")) return null;
  const key = normalizeKey(parts.pop()!.trim());
  const modifiers: KeyModifier[] = [];
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.trim().toLowerCase().replace(/[\s_-]+/g, "")];
    if (!modifier) return null;
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  return { key, modifiers };
}

const BUTTONS = new Set(["left", "right", "middle"]);
const NAMED_KEYS = new Set<string>(KEYS);
const MODIFIERS = new Set<string>(KEY_MODIFIERS);
const DIRECTIONS = new Set<string>(["up", "down", "left", "right"]);
const FORMATS = new Set<string>(["text", "md", "html"]);
const SELECTION_TYPES = new Set<string>(["text", "cursor_before", "cursor_after"]);
const coord = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COORD;
const bounded = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isRef = (value: unknown): value is string => typeof value === "string" && REF.test(value);
function checkModifiers(value: unknown): KeyModifier[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > KEY_MODIFIERS.length || new Set(value).size !== value.length || value.some((item) => typeof item !== "string" || !MODIFIERS.has(item))) throw new Error("invalid modifiers: use ctrl, alt, shift or cmd, each once");
  return value as KeyModifier[];
}

/** One well-formed action with an optional target for injected adapters. */
export function checkInputAction(action: unknown): OsInputAction {
  if (typeof action !== "object" || action === null || Array.isArray(action)) throw new Error("action must be an object");
  const { type, windowId, element, coords, strategy, ...args } = action as Row;
  if (windowId !== undefined && !bounded(windowId, 256)) throw new Error("invalid windowId");
  if (element !== undefined && !bounded(element, 200)) throw new Error("element must be a short description");
  if (coords !== undefined && coords !== "window" && coords !== "image") throw new Error("coords must be window or image");
  if (strategy !== undefined && strategy !== "auto" && strategy !== "a11y" && strategy !== "event") throw new Error("strategy must be auto, a11y or event");
  const target = { ...(typeof windowId === "string" ? { windowId } : {}), ...(typeof element === "string" ? { element } : {}),
    ...(strategy !== undefined && strategy !== "auto" ? { strategy: strategy as InputStrategy } : {}) };
  const exactFields = (...fields: string[]): boolean => Object.keys(args).every((key) => fields.includes(key));

  if (type === "key") {
    if (!exactFields("key", "modifiers", "ref", "repeat", "holdSeconds")) throw new Error("invalid key action: key, optional modifiers, repeat/holdSeconds and ref only");
    if (args.ref !== undefined && !isRef(args.ref)) throw new Error("invalid key action: ref must be like w7, from os_snapshot");
    let modifiers = checkModifiers(args.modifiers);
    let key = typeof args.key === "string" ? args.key : undefined;
    const chord = key !== undefined ? parseChord(key) : null;
    if (key !== undefined && key.length > 1 && key.includes("+") && !chord) throw new Error("invalid key chord: use modifiers (ctrl, alt, shift, cmd) and one key, like ctrl+shift+s");
    if (chord) { key = chord.key; modifiers = [...new Set([...(modifiers ?? []), ...chord.modifiers])]; }
    else if (key !== undefined) key = normalizeKey(key);
    if (typeof key !== "string" || !(NAMED_KEYS.has(key) || key.length === 1 && /\S/u.test(key))) {
      throw new Error("invalid key action: use one named key (enter, tab, escape, up, down, pagedown, f5 …), one character, or a chord like ctrl+s");
    }
    if (args.repeat !== undefined && !(Number.isInteger(args.repeat) && (args.repeat as number) >= 1 && (args.repeat as number) <= MAX_KEY_REPEAT)) throw new Error(`repeat must be 1 to ${MAX_KEY_REPEAT}`);
    if (args.holdSeconds !== undefined && (typeof args.holdSeconds !== "number" || !Number.isFinite(args.holdSeconds) || args.holdSeconds < 0.05 || args.holdSeconds > 10)) throw new Error("holdSeconds must be 0.05 to 10");
    if (args.holdSeconds !== undefined && args.repeat !== undefined && (args.repeat as number) > 1) throw new Error("use repeat or holdSeconds, not both");
    return { type, key, ...(modifiers?.length ? { modifiers } : {}), ...(args.repeat !== undefined && args.repeat !== 1 ? { repeat: args.repeat as number } : {}), ...(args.holdSeconds !== undefined ? { holdSeconds: args.holdSeconds as number } : {}), ...(typeof args.ref === "string" ? { ref: args.ref } : {}), ...target };
  }
  if (type === "text") {
    if (!exactFields("text", "ref") || !bounded(args.text, MAX_TEXT_CHARS) || args.text.includes("\0") || (args.ref !== undefined && !isRef(args.ref))) throw new Error("invalid text action: text, and optionally the ref of the field to type into");
    return { type, text: args.text, ...(typeof args.ref === "string" ? { ref: args.ref } : {}), ...target };
  }
  if (type === "paste") {
    if (!exactFields("text", "format", "ref") || !bounded(args.text, MAX_TEXT_CHARS) || args.text.includes("\0") || (args.ref !== undefined && !isRef(args.ref))) throw new Error("paste needs text and optional format/ref");
    if (args.format !== undefined && (typeof args.format !== "string" || !FORMATS.has(args.format))) throw new Error("paste format must be text, md or html");
    return { type, text: args.text, ...(args.format ? { format: args.format as PasteFormat } : {}), ...(typeof args.ref === "string" ? { ref: args.ref } : {}), ...target };
  }
  if (type === "set_value") {
    const text = args.text ?? args.value;
    const value = typeof text === "number" && Number.isFinite(text) ? String(text) : text;
    if (!exactFields("ref", "text", "value") || !isRef(args.ref) || typeof value !== "string" || value.length > MAX_TEXT_CHARS || value.includes("\0")) throw new Error("set_value needs a ref from os_snapshot and text");
    return { type, ref: args.ref, text: value, ...target };
  }
  if (type === "select") {
    if (!exactFields("ref", "option") || !isRef(args.ref) || !bounded(args.option, 300)) throw new Error("select needs a ref from os_snapshot and an option name");
    return { type, ref: args.ref, option: args.option, ...target };
  }
  if (type === "select_text") {
    if (!exactFields("ref", "text", "prefix", "suffix", "selectionType") || !isRef(args.ref) || !bounded(args.text, 500) || args.text.includes("\0")) throw new Error("select_text needs a ref and non-empty text");
    for (const edge of ["prefix", "suffix"] as const) if (args[edge] !== undefined && (typeof args[edge] !== "string" || (args[edge] as string).length > 300 || (args[edge] as string).includes("\0"))) throw new Error(`invalid ${edge} in select_text`);
    if (args.selectionType !== undefined && (typeof args.selectionType !== "string" || !SELECTION_TYPES.has(args.selectionType))) throw new Error("selectionType must be text, cursor_before or cursor_after");
    return { type, ref: args.ref, text: args.text, ...(typeof args.prefix === "string" ? { prefix: args.prefix } : {}), ...(typeof args.suffix === "string" ? { suffix: args.suffix } : {}), ...(args.selectionType ? { selectionType: args.selectionType as SelectionType } : {}), ...target };
  }
  if (type === "perform_action") {
    if (!exactFields("ref", "action") || !isRef(args.ref) || typeof args.action !== "string" || !ALLOWED_SECONDARY_ACTIONS.has(args.action)) throw new Error("perform_action needs a ref and an allowed advertised action");
    return { type, ref: args.ref, action: args.action, ...target };
  }
  if (type === "wait") {
    if (!exactFields("seconds", "text", "textGone")) throw new Error("wait accepts seconds, and text or textGone");
    for (const field of ["text", "textGone"] as const) if (args[field] !== undefined && !(bounded(args[field], 200) && (args[field] as string).trim())) throw new Error(`wait ${field} must be 1 to 200 characters`);
    if (args.text !== undefined && args.textGone !== undefined) throw new Error("wait for text or for textGone, not both");
    const seconds = args.seconds ?? (args.text !== undefined || args.textGone !== undefined ? 10 : 1);
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0.05 || seconds > 20) throw new Error("wait seconds must be 0.05 to 20");
    return { type, seconds, ...(typeof args.text === "string" ? { text: args.text.trim() } : {}), ...(typeof args.textGone === "string" ? { textGone: args.textGone.trim() } : {}), ...target };
  }
  const frameId = args.frameId !== undefined ? (typeof args.frameId === "string" && /^f[0-9]+$/.test(args.frameId) ? args.frameId : (() => { throw new Error("invalid frameId"); })()) : undefined;
  if (frameId && coords !== "image") throw new Error("frameId requires coords: image");
  const point = (refField: string, xField: string, yField: string, what: string): { x?: number; y?: number; ref?: string } => {
    if (args[refField] !== undefined) {
      if (!isRef(args[refField]) || args[xField] !== undefined || args[yField] !== undefined) throw new Error(`${what}: use a ref from os_snapshot or ${xField} and ${yField}, not both`);
      return { ref: args[refField] as string };
    }
    if (!coord(args[xField]) || !coord(args[yField])) throw new Error(`invalid ${what} coordinates`);
    return { x: args[xField] as number, y: args[yField] as number };
  };
  const imageCoords: { coords?: "image"; frameId?: string } = coords === "image" ? { coords: "image", ...(frameId ? { frameId } : {}) } : {};
  if ((type === "mouse_down" || type === "mouse_up") && exactFields("x", "y", "ref", "button", "modifiers", "frameId")) {
    if (args.button !== undefined && !(typeof args.button === "string" && BUTTONS.has(args.button))) throw new Error("button must be left, right or middle");
    const modifiers = checkModifiers(args.modifiers);
    const hasPos = args.ref !== undefined || args.x !== undefined || args.y !== undefined;
    const at = hasPos ? point("ref", "x", "y", "pointer") : {};
    if (imageCoords.coords && "ref" in at && at.ref) throw new Error("coords image applies to x and y, not to a ref");
    return { type, ...at, ...target, ...(hasPos ? imageCoords : {}), ...(args.button !== undefined ? { button: args.button as "left" | "right" | "middle" } : {}), ...(modifiers?.length ? { modifiers } : {}) };
  }
  const from = point("ref", "x", "y", "pointer");
  if (imageCoords.coords && from.ref) throw new Error("coords image applies to x and y, not to a ref");
  if (type === "mouse_move" && exactFields("x", "y", "ref", "frameId")) {
    return { type, ...from, ...target, ...imageCoords };
  }
  if (type === "click" && exactFields("x", "y", "ref", "button", "modifiers", "count", "frameId")) {
    if (args.button !== undefined && !(typeof args.button === "string" && BUTTONS.has(args.button))) throw new Error("button must be left, right or middle");
    if (args.count !== undefined && !(Number.isInteger(args.count) && (args.count as number) >= 1 && (args.count as number) <= 3)) throw new Error("count must be 1, 2 or 3");
    const modifiers = checkModifiers(args.modifiers);
    return { type, ...from, ...target, ...imageCoords, ...(args.button !== undefined ? { button: args.button as "left" | "right" | "middle" } : {}),
      ...(modifiers?.length ? { modifiers } : {}), ...(args.count !== undefined && args.count !== 1 ? { count: args.count as number } : {}) };
  }
  if (type === "double_click" && exactFields("x", "y", "ref", "frameId")) return { type, ...from, ...target, ...imageCoords };
  if (type === "scroll" && exactFields("x", "y", "ref", "deltaY", "deltaX", "direction", "pages", "frameId")) {
    const hasDir = args.direction !== undefined;
    if (hasDir && (typeof args.direction !== "string" || !DIRECTIONS.has(args.direction))) throw new Error("scroll direction must be up, down, left or right");
    if (args.pages !== undefined && (typeof args.pages !== "number" || !Number.isFinite(args.pages) || args.pages < 0.1 || args.pages > 20)) throw new Error("scroll pages must be 0.1 to 20");
    const delta = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Math.abs(value as number) <= 10000;
    if (!delta(args.deltaY) || !delta(args.deltaX) || (!hasDir && !(args.deltaY || args.deltaX))) throw new Error("scroll needs direction or non-zero deltaY/deltaX");
    return { type, ...from, ...target, ...imageCoords, ...(hasDir ? { direction: args.direction as ScrollDirection, ...(args.pages !== undefined ? { pages: args.pages as number } : {}) } : {}), deltaY: (args.deltaY as number | undefined) ?? 0, ...(args.deltaX ? { deltaX: args.deltaX as number } : {}) };
  }
  if (type === "drag" && exactFields("x", "y", "ref", "toRef", "toX", "toY", "modifiers", "frameId")) {
    const to = point("toRef", "toX", "toY", "drag target");
    if (imageCoords.coords && to.ref) throw new Error("coords image applies to x, y, toX and toY, not to refs");
    const modifiers = checkModifiers(args.modifiers);
    return { type, ...from, ...(to.ref ? { toRef: to.ref } : { toX: to.x, toY: to.y }), ...target, ...imageCoords, ...(modifiers?.length ? { modifiers } : {}) };
  }
  throw new Error("invalid pointer action");
}

type Resolved = { action: AdapterInputAction } | { code: string; error: string };
const unsupported = (error: string): Resolved => ({ code: "os_cua_unsupported", error });

function anchor(node: OsSnapshotNode | undefined, elementActions: boolean): { point?: { x: number; y: number }; rid?: string } | { code: string; error: string } {
  if (!node) return {};
  const rid = elementActions && node.rid ? node.rid : undefined;
  if (!node.point && !rid) return { code: "os_cua_element_offscreen", error: "That element has no on-screen point. Scroll it into view and run os_snapshot again." };
  return { point: node.point ?? { x: 0, y: 0 }, ...(rid ? { rid } : {}) };
}

/** Turn a model action into what the adapter takes: a runtime id where it finds elements itself, else the snapshot point. */
export function resolveAction(action: OsInputAction, node: OsSnapshotNode | undefined, elementActions: boolean, toNode?: OsSnapshotNode): Resolved {
  const windowId = { ...(action.windowId !== undefined ? { windowId: action.windowId } : {}), ...(action.strategy ? { strategy: action.strategy } : {}) };
  if (action.type === "key") {
    const key = { type: "key" as const, key: action.key, ...(action.modifiers ? { modifiers: action.modifiers } : {}), ...(action.repeat ? { repeat: action.repeat } : {}), ...(action.holdSeconds ? { holdSeconds: action.holdSeconds } : {}), ...windowId };
    if (!node) return { action: key };
    if (!elementActions || !node.rid) return unsupported("A key with a ref is not available here. Click the control first, then press the key without a ref.");
    return { action: { ...key, rid: node.rid } };
  }
  if (action.type === "text" || action.type === "paste") {
    if (!node) return { action: action.type === "paste" ? { type: "paste", text: action.text, ...(action.format ? { format: action.format } : {}), ...windowId } : { type: "text", text: action.text, ...windowId } };
    if (!elementActions || !node.rid) return unsupported(`${action.type} into a ref is not available here. Click the field first, then send it without a ref.`);
    return { action: action.type === "paste" ? { type: "paste", text: action.text, ...(action.format ? { format: action.format } : {}), rid: node.rid, ...windowId } : { type: "text", text: action.text, rid: node.rid, ...windowId } };
  }
  if (action.type === "set_value" || action.type === "select" || action.type === "select_text" || action.type === "perform_action") {
    if (!elementActions || !node?.rid) return unsupported(`${action.type} is not available here. Click the control and type or use the keyboard instead.`);
    if (action.type === "set_value") return { action: { type: "set_value", rid: node.rid, text: action.text, ...windowId } };
    if (action.type === "select") return { action: { type: "select", rid: node.rid, option: action.option, ...windowId } };
    if (action.type === "select_text") return { action: { type: "select_text", rid: node.rid, text: action.text, ...(action.prefix ? { prefix: action.prefix } : {}), ...(action.suffix ? { suffix: action.suffix } : {}), ...(action.selectionType ? { selectionType: action.selectionType } : {}), ...windowId } };
    if (Array.isArray(node.actions) && action.action !== "context_menu" && !node.actions.includes(action.action)) {
      return { code: "os_cua_action_unavailable", error: `Element ${node.ref ?? ""} does not advertise '${action.action}'. Supported actions: ${node.actions.join(", ") || "none"}.` };
    }
    return { action: { type: "perform_action", rid: node.rid, action: action.action, ...windowId } };
  }
  if (action.type === "wait") return { action: { type: "wait", ...(action.seconds !== undefined ? { seconds: action.seconds } : {}), ...windowId } };
  if (action.type === "mouse_down" || action.type === "mouse_up") {
    const hasPos = Boolean(node) || (action.x !== undefined && action.y !== undefined);
    if (!hasPos) return { action: { type: action.type, ...(action.button ? { button: action.button } : {}), ...(action.modifiers ? { modifiers: action.modifiers } : {}), ...windowId } };
    const at = anchor(node, elementActions);
    if ("code" in at) return at;
    return { action: { type: action.type, x: at.point?.x ?? action.x!, y: at.point?.y ?? action.y!, ...(action.button ? { button: action.button } : {}), ...(action.modifiers ? { modifiers: action.modifiers } : {}), ...windowId } };
  }
  const from = anchor(node, elementActions);
  if ("code" in from) return from;
  const x = from.point?.x ?? action.x!, y = from.point?.y ?? action.y!;
  const point = { x, y, ...(from.rid ? { rid: from.rid } : {}), ...windowId };
  if (action.type === "mouse_move") return { action: { type: "mouse_move", x, y, ...windowId } };
  if (action.type === "click") return { action: { type: "click", ...point, ...(action.button ? { button: action.button } : {}), ...(action.modifiers ? { modifiers: action.modifiers } : {}), ...(action.count ? { count: action.count } : {}) } };
  if (action.type === "double_click") return { action: { type: "double_click", ...point } };
  if (action.type === "scroll") return { action: { type: "scroll", ...point, deltaY: action.deltaY ?? 0, ...(action.deltaX ? { deltaX: action.deltaX } : {}), ...(action.direction ? { direction: action.direction } : {}), ...(action.pages ? { pages: action.pages } : {}) } };
  const to = anchor(toNode, elementActions);
  if ("code" in to) return to;
  return { action: { type: "drag", ...point, toX: to.point?.x ?? action.toX!, toY: to.point?.y ?? action.toY!, ...(to.rid ? { toRid: to.rid } : {}), ...(action.modifiers ? { modifiers: action.modifiers } : {}) } };
}
