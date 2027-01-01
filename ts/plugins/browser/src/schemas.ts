/** Schemas, descriptions, and strict validation for the single Browser tools (`batch.ts` has the one that joins them). */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pyJsonDumps, pyLen, type JsonSchema } from "@xueness/contracts";
import type { BrowserRuntimePolicy } from "./policy.ts";
import { allowedBrowserUrlShape } from "./url.ts";

type Row = Record<string, unknown>;
export const ACTIONS = [
  "navigate", "navigate_back", "navigate_forward", "reload", "tabs", "inspect", "snapshot", "find",
  "click", "hover", "scroll", "drag", "fill", "type", "fill_form", "select_option", "press_key",
  "dialog", "upload", "resize", "wait_for", "diagnostics", "evaluate", "screenshot",
] as const;
export type BrowserAction = typeof ACTIONS[number];

export const WORKER_ACTION: Record<BrowserAction, string> = {
  navigate: "navigate", navigate_back: "back", navigate_forward: "forward", reload: "reload", tabs: "tabs",
  inspect: "inspect", snapshot: "snapshot", find: "find", click: "click", hover: "hover", scroll: "scroll",
  drag: "drag", fill: "fill", type: "type", fill_form: "fill_form", select_option: "select", press_key: "press",
  dialog: "dialog", upload: "upload", resize: "resize", wait_for: "wait", diagnostics: "diagnostics",
  evaluate: "evaluate", screenshot: "screenshot",
};

export const CHANGES: ReadonlySet<string> = new Set([
  "navigate", "navigate_back", "navigate_forward", "reload", "click", "hover", "scroll", "drag",
  "fill", "type", "fill_form", "select_option", "press_key", "dialog", "upload", "resize", "wait_for",
]);
export const MUTATING: ReadonlySet<string> = new Set([
  "click", "hover", "scroll", "drag", "fill", "type", "fill_form", "select_option", "press_key",
  "dialog", "upload", "resize", "evaluate",
]);

const REF = /^(?:f\d+)?e\d+$/;
const TAB_ID = /^[A-Za-z0-9_-]{1,96}$/;
const KEY = /^(?:(?:Control|Shift|Alt|Meta)\+){0,3}(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2])|Enter|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Space)$/;
const FIELD_TYPES = ["textbox", "checkbox", "radio", "combobox"] as const;
const MODIFIERS = ["Control", "Shift", "Alt", "Meta"] as const;
const BUTTONS = ["left", "right", "middle"] as const;

const tabId = { type: "string", maxLength: 96, description: "Optional tab ID from browser_tabs (default: the tab you are working in)." };
const ref = { type: "string", maxLength: 20, description: "Element ref such as e12 from the latest snapshot, find result or action result." };
const element = { type: "string", maxLength: 200, description: "Short human-readable description of the element, shown to the person approving the action." };
const selector = { type: "string", maxLength: 1000, description: "Playwright locator, only when no ref fits." };
const coord = (what: string) => ({ type: "number", minimum: 0, maximum: 10000, description: what });

const PARAMETERS: Record<BrowserAction, [Row, string[]]> = {
  navigate: [{ url: { type: "string", maxLength: 4096 }, tabId }, ["url"]],
  navigate_back: [{ tabId }, []],
  navigate_forward: [{ tabId }, []],
  reload: [{ tabId, ignoreCache: { type: "boolean", description: "Reload ignoring cached assets (optional)." } }, []],
  tabs: [{ op: { type: "string", enum: ["list", "new", "select", "close"] }, tabId, url: { type: "string", maxLength: 4096, description: "Optional URL when op is new." } }, ["op"]],
  inspect: [{ tabId }, []],
  snapshot: [{ tabId, interactive: { type: "boolean", description: "List only actionable elements and headings." }, ref: { ...ref, description: "Limit the tree to this element's subtree." } }, []],
  find: [{ tabId, text: { type: "string", minLength: 1, maxLength: 200, description: "Text to look for (case-insensitive)." } }, ["text"]],
  click: [{ tabId, ref, element, selector, x: coord("Viewport X coordinate fallback."), y: coord("Viewport Y coordinate fallback."),
    button: { type: "string", enum: [...BUTTONS] }, clickCount: { type: "integer", minimum: 1, maximum: 3 },
    modifiers: { type: "array", maxItems: 4, items: { type: "string", enum: [...MODIFIERS] } } }, []],
  hover: [{ tabId, ref, element, selector, x: coord("Viewport X coordinate."), y: coord("Viewport Y coordinate.") }, []],
  scroll: [{ tabId, ref, element, selector, direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "number", minimum: 0.1, maximum: 10, description: "Pages to scroll (default 0.85)." },
    deltaX: { type: "integer", minimum: -10000, maximum: 10000 }, deltaY: { type: "integer", minimum: -10000, maximum: 10000 },
    scrollIntoView: { type: "boolean", description: "Scroll the target ref directly into view." } }, []],
  drag: [{ tabId, ref, element, selector, x: coord("Start X."), y: coord("Start Y."),
    toRef: { ...ref, description: "Target element ref to drop onto." }, toSelector: selector, toX: coord("Drop X."), toY: coord("Drop Y.") }, []],
  fill: [{ tabId, ref, element, selector, text: { type: "string", maxLength: 5000 }, submit: { type: "boolean", description: "Press Enter after filling." } }, ["text"]],
  type: [{ tabId, ref, element, selector, text: { type: "string", maxLength: 5000 }, clear: { type: "boolean" },
    delayMs: { type: "integer", minimum: 0, maximum: 200 }, submit: { type: "boolean" } }, ["text"]],
  fill_form: [{ tabId, fields: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, required: ["ref", "type", "value"], properties: {
    ref, element, type: { type: "string", enum: [...FIELD_TYPES] }, value: { type: "string", maxLength: 5000, description: "Text for textbox, \"true\"/\"false\" for checkbox/radio, option label/value for combobox." },
  } } } }, ["fields"]],
  select_option: [{ tabId, ref, element, selector, values: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", maxLength: 500 }, description: "Option labels or values." } }, ["values"]],
  press_key: [{ tabId, key: { type: "string", maxLength: 40, description: "Named key (Enter, Tab, Escape, ArrowDown, PageDown, F1-F12, Space, letter/digit) with optional Control+/Shift+/Alt+/Meta+." }, ref, element }, ["key"]],
  dialog: [{ tabId, decision: { type: "string", enum: ["accept", "dismiss"] }, promptText: { type: "string", maxLength: 1000 } }, ["decision"]],
  upload: [{ tabId, ref, element, selector, paths: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1, maxLength: 500 }, description: "Workspace-relative or workspace-contained file paths." } }, ["paths"]],
  resize: [{ tabId, width: { type: "integer", minimum: 320, maximum: 3840 }, height: { type: "integer", minimum: 320, maximum: 2160 } }, ["width", "height"]],
  wait_for: [{ tabId, text: { type: "string", maxLength: 200 }, textGone: { type: "string", maxLength: 200 }, ref, selector,
    state: { type: "string", enum: ["visible", "hidden"] }, url: { type: "string", maxLength: 500 },
    seconds: { type: "number", minimum: 0.1, maximum: 20 } }, []],
  diagnostics: [{ tabId, failedOnly: { type: "boolean", description: "Return only errors/warnings and failed network requests." }, clear: { type: "boolean", description: "Clear recorded buffers after reading." } }, []],
  evaluate: [{ tabId, expression: { type: "string", minLength: 1, maxLength: 4000, description: "JavaScript expression or function body evaluated in the page (requires browser allowEvaluate policy)." } }, ["expression"]],
  screenshot: [{ tabId, annotate: { type: "boolean", description: "Label every control in view with its ref (Set-of-Mark), so that it can be clicked by that ref." },
    fullPage: { type: "boolean", description: "Capture the full scrollable page height." }, ref, selector }, []],
};

const DESCRIPTIONS: Record<BrowserAction, string> = {
  navigate: "Open an allowed URL in the browser and wait for the page to settle. Returns the HTTP status, a page check and an accessibility snapshot with element refs. Fails on HTTP 400 and up, and on this computer's own pages also on uncaught errors.",
  navigate_back: "Go back one page in tab history and return its snapshot.",
  navigate_forward: "Go forward one page in tab history and return its snapshot.",
  reload: "Reload the active page (optionally ignoring cache) and return its snapshot.",
  tabs: "Manage browser tabs (list, new, select, close). You have a tab of your own that stays yours from call to call; the user's and other conversations' tabs are listed too. Popups opened by pages are captured here.",
  inspect: "Read the current page's visible text (first 16000 chars) and first 40 links.",
  snapshot: "Accessibility tree of the current page, frames included, with element refs (e12), values (credentials show [hidden]) and viewport telemetry. Refs stay with their elements. Of a long page the part in view is listed.",
  find: "Search the whole page, also out of view, for text (case-insensitive) and return matching elements with refs.",
  click: "Click an element (by ref/selector or x/y coords; supports button, clickCount, modifiers) and return updated snapshot.",
  hover: "Move pointer over an element (by ref/selector or x/y coords) to trigger menus/tooltips and return updated snapshot.",
  scroll: "Scroll the page or a scrollable element (direction+amount, deltaX/deltaY, or scrollIntoView) and return updated telemetry and snapshot.",
  drag: "Drag from a ref/selector/point to another ref/selector/point and return updated snapshot.",
  fill: "Replace the text of one input by ref or selector; optional submit: true. Refuses credential fields.",
  type: "Type text sequentially (key-by-key) into an element or focused control; optional clear, delayMs, submit. Refuses credential fields.",
  fill_form: "Fill multiple form fields in one approved action (textbox, checkbox/radio, combobox). Refuses credential fields.",
  select_option: "Select one or more options in a select/listbox element and return updated snapshot.",
  press_key: "Press a key or modifier chord on a ref or focused element and return updated snapshot.",
  dialog: "Accept or dismiss an open JavaScript alert, confirm, or prompt dialog (with optional promptText).",
  upload: "Give files from the current workspace to a file input (ref/selector), or, without a target, to the page that has just asked for a file.",
  resize: "Resize the active tab viewport (width 320..3840, height 320..2160) for responsive checks.",
  wait_for: "Wait for text, element state, URL match, or fixed seconds (max 20s) and return updated snapshot.",
  diagnostics: "Inspect captured console logs, uncaught page errors, network requests/statuses and downloads.",
  evaluate: "Evaluate a JavaScript expression in the page (only allowed when enabled in Browser settings).",
  screenshot: "Capture a screenshot (annotate: true labels what can be used with its ref, fullPage, or one element by ref). Places in a picture of the view are viewport coordinates. A picture shows the page; the HTTP status and page check beside it say whether it opened properly.",
};

export function toolDescription(action: BrowserAction): string { return DESCRIPTIONS[action]; }
export function browserSubject(value: Row): string { return pyJsonDumps(value, { sortKeys: true, separators: [",", ":"] }); }
export function schemaOf(action: BrowserAction): JsonSchema {
  const [properties, required] = PARAMETERS[action];
  return { type: "object", properties, required, additionalProperties: false } as JsonSchema;
}

/** The fields a tool takes. */
export const fieldsOf = (action: BrowserAction): string[] => Object.keys(PARAMETERS[action][0]);

const valueError = (message: string): Error => Object.assign(new Error(message), { code: "invalid_argument" });
const optionalText = (value: unknown, max: number): boolean => value === undefined || typeof value === "string" && pyLen(value) <= max;
const validRef = (value: unknown): boolean => typeof value === "string" && value.length <= 20 && REF.test(value);
const validCoord = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10000;

function checkTarget(args: Row, required: boolean, allowCoords = false, prefix = ""): void {
  const rKey = prefix ? `${prefix}Ref` : "ref", sKey = prefix ? `${prefix}Selector` : "selector";
  const xKey = prefix ? `${prefix}X` : "x", yKey = prefix ? `${prefix}Y` : "y";
  const hasRef = args[rKey] !== undefined, hasSel = args[sKey] !== undefined;
  const hasXY = allowCoords && (args[xKey] !== undefined || args[yKey] !== undefined);
  if (hasRef && !validRef(args[rKey])) throw valueError("ref must look like e12, from the latest snapshot");
  if (hasSel && (typeof args[sKey] !== "string" || pyLen(args[sKey]) < 1 || pyLen(args[sKey]) > 1000)) throw valueError("bounded selector required");
  if (hasRef && hasSel) throw valueError("use ref or selector, not both");
  if (hasXY && (!validCoord(args[xKey]) || !validCoord(args[yKey]))) throw valueError("both x and y coordinates (0..10000) are required");
  if ((hasRef || hasSel) && hasXY) throw valueError("use ref/selector or x/y coordinates, not both");
  if (required && !hasRef && !hasSel && !hasXY) throw valueError(allowCoords ? "ref, selector or x/y coordinates required" : "ref or selector required");
  if (!prefix && !optionalText(args.element, 200)) throw valueError("element description must be at most 200 characters");
}

/** Ensures every upload path is an existing non-symlink file inside `workspaceRoot`. */
export function checkUploadPaths(paths: unknown, workspaceRoot: string): string[] {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 10) throw valueError("1-10 file paths required");
  let base: string;
  try { base = realpathSync(workspaceRoot); } catch { throw valueError("workspace root unavailable"); }
  const out: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== "string" || !raw.trim() || pyLen(raw) > 500) throw valueError("invalid upload file path");
    const candidate = isAbsolute(raw) ? resolve(raw) : resolve(join(base, raw));
    let info;
    try { info = lstatSync(candidate); } catch { throw valueError("upload file not found"); }
    if (info.isSymbolicLink()) throw valueError("upload file must not be a symbolic link");
    const real = realpathSync(candidate);
    const rel = relative(base, real);
    if (rel.startsWith("..") || isAbsolute(rel)) throw valueError("upload file must stay within the current workspace");
    if (!statSync(real).isFile()) throw valueError("upload target must be a regular file");
    out.push(real);
  }
  return out;
}

export function checkArguments(action: BrowserAction | string, args: Row, policy: Partial<BrowserRuntimePolicy> = {}): void {
  if (args.tabId !== undefined && (typeof args.tabId !== "string" || !TAB_ID.test(args.tabId))) throw valueError("invalid tabId");
  if (action === "navigate" && !allowedBrowserUrlShape(args.url, policy)) {
    throw valueError(policy.allowLocalhost ? "valid public HTTPS or localhost URL required" : "public HTTPS URL required");
  }
  if (action === "tabs") {
    if (!["list", "new", "select", "close"].includes(String(args.op))) throw valueError("tabs op must be list, new, select or close");
    if (args.op === "select" && typeof args.tabId !== "string") throw valueError("tabs select requires tabId");
    if (args.op === "new" && args.url !== undefined && args.url !== "about:blank" && !allowedBrowserUrlShape(args.url, policy)) throw valueError("invalid URL for new tab");
  }
  if (action === "click" || action === "hover") checkTarget(args, true, true);
  if (action === "drag") { checkTarget(args, true, true, ""); checkTarget(args, true, true, "to"); }
  if (action === "fill" || action === "select_option") checkTarget(args, true, false);
  // Without a target the files go to the page that has just asked for some.
  if (action === "type" || action === "press_key" || action === "upload") checkTarget(args, false, false);
  if (action === "scroll") {
    if (args.ref !== undefined || args.selector !== undefined) checkTarget(args, false, false);
    if (args.direction !== undefined && !["up", "down", "left", "right"].includes(String(args.direction))) throw valueError("direction must be up, down, left or right");
    if (args.amount !== undefined && (typeof args.amount !== "number" || !Number.isFinite(args.amount) || args.amount < 0.1 || args.amount > 10)) throw valueError("amount must be 0.1 to 10");
    if (!args.direction && !args.deltaX && !args.deltaY && args.scrollIntoView !== true) throw valueError("scroll needs direction, deltaX/deltaY or scrollIntoView");
  }
  if ((action === "fill" || action === "type") && (typeof args.text !== "string" || pyLen(args.text) > 5000)) throw valueError("bounded text required");
  if (action === "snapshot") {
    if (args.interactive !== undefined && typeof args.interactive !== "boolean") throw valueError("interactive must be true or false");
    if (args.ref !== undefined && !validRef(args.ref)) throw valueError("ref must look like e12, from the latest snapshot");
  }
  if (action === "find" && (typeof args.text !== "string" || !args.text.trim() || pyLen(args.text) > 200)) throw valueError("text of 1-200 characters required");
  if (action === "select_option" && (!Array.isArray(args.values) || args.values.length < 1 || args.values.length > 20 || args.values.some((v) => typeof v !== "string" || pyLen(v) > 500))) throw valueError("1-20 option values required");
  if (action === "press_key" && (typeof args.key !== "string" || args.key.length > 40 || !KEY.test(args.key))) throw valueError("invalid key name");
  if (action === "dialog" && args.decision !== "accept" && args.decision !== "dismiss") throw valueError("decision must be accept or dismiss");
  if (action === "resize") {
    if (!Number.isInteger(args.width) || !Number.isInteger(args.height) || (args.width as number) < 320 || (args.width as number) > 3840 || (args.height as number) < 320 || (args.height as number) > 2160) {
      throw valueError("viewport must be 320..3840 by 320..2160");
    }
  }
  if (action === "wait_for") {
    if (!optionalText(args.text, 200) || !optionalText(args.textGone, 200) || !optionalText(args.url, 500)) throw valueError("bounded wait condition required");
    if (args.seconds !== undefined && (typeof args.seconds !== "number" || !Number.isFinite(args.seconds) || args.seconds < 0.1 || args.seconds > 20)) throw valueError("seconds must be between 0.1 and 20");
    if (!args.text && !args.textGone && !args.url && args.ref === undefined && args.selector === undefined && args.seconds === undefined) throw valueError("wait_for needs a condition or seconds");
  }
  if (action === "evaluate") {
    if (!policy.allowEvaluate) throw Object.assign(new Error("browser_evaluate is disabled; enable 'Allow page script evaluation' in Browser settings."), { code: "execution_error" });
    if (typeof args.expression !== "string" || !args.expression.trim() || pyLen(args.expression) > 4000) throw valueError("bounded JavaScript expression required");
  }
  if (action === "fill_form") {
    const fields = args.fields;
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > 20) throw valueError("1-20 fields required");
    for (const field of fields) {
      if (!field || typeof field !== "object" || Array.isArray(field)) throw valueError("each field needs ref, type and value");
      const row = field as Row;
      if (Object.keys(row).some((k) => !["ref", "element", "type", "value"].includes(k))) throw valueError("unknown field property");
      if (!validRef(row.ref)) throw valueError("each field needs a ref like e12");
      if (!(FIELD_TYPES as readonly unknown[]).includes(row.type)) throw valueError("field type must be textbox, checkbox, radio or combobox");
      if (!(typeof row.value === "string" && pyLen(row.value) <= 5000 || typeof row.value === "boolean")) throw valueError("field value must be text");
      if ((row.type === "checkbox" || row.type === "radio") && !["true", "false", true, false].includes(row.value as string | boolean)) throw valueError("checkbox and radio values are \"true\" or \"false\"");
      if (!optionalText(row.element, 200)) throw valueError("element description must be at most 200 characters");
    }
  }
}
