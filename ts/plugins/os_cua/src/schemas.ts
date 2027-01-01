/** Strict JSON schemas for OS Computer Use tools. */
import type { JsonSchema } from "@xueness/contracts";
import { MAX_COORD, MAX_KEY_REPEAT, MAX_TEXT_CHARS } from "./actions.ts";
import { KEY_MODIFIERS } from "./platform.ts";

export const idProperty = { type: "string", minLength: 1, maxLength: 256, description: "Window ID returned by os_windows." };
const refProperty = { type: "string", maxLength: 8, description: "Element ref such as w7 from this window's latest view (os_snapshot or an os_input result)." };

export const windowSchema = (required: boolean): JsonSchema => ({
  type: "object", properties: { windowId: idProperty }, required: required ? ["windowId"] : [], additionalProperties: false,
}) as JsonSchema;

export const screenshotSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    windowId: idProperty,
    displayId: { type: "string", minLength: 1, maxLength: 128, description: "Optional display ID from os_control displays to capture a specific monitor." },
    region: {
      type: "object",
      required: ["x", "y", "width", "height"],
      additionalProperties: false,
      description: "Optional pixel crop region within the captured window or display.",
      properties: {
        x: { type: "integer", minimum: 0, maximum: MAX_COORD },
        y: { type: "integer", minimum: 0, maximum: MAX_COORD },
        width: { type: "integer", minimum: 1, maximum: MAX_COORD },
        height: { type: "integer", minimum: 1, maximum: MAX_COORD },
      },
    },
  },
} as JsonSchema;

export const windowsSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    app: { type: "string", minLength: 1, maxLength: 120, description: "Optional case-insensitive filter matching the application process name." },
    includeMinimized: { type: "boolean", description: "Include minimized windows (marked minimized: true; default false)." },
  },
} as JsonSchema;

export const snapshotSchema: JsonSchema = {
  type: "object",
  required: ["windowId"],
  additionalProperties: false,
  properties: {
    windowId: idProperty,
    filter: { type: "string", enum: ["all", "interactive"], description: "interactive lists only controls and named text (default all)." },
    diff: { type: "boolean", description: "Return only changes since the last tree shown for this window when compact (default false)." },
    query: { type: "string", minLength: 1, maxLength: 200, description: "Only elements with this text in their name or value (or of this role), also out of view. Quicker to read than a whole large window." },
    ref: { ...refProperty, description: "Only this element and what is in it, with the full text of a field or document." },
    words: { type: "boolean", description: "Also read the words in the window's picture, with points to click them at. Done by itself for a program that names almost nothing; ask for it when something you expect to see is missing from the tree (a canvas, a game, a remote screen)." },
    includeScreenshot: { type: "boolean", description: "Attach a screenshot image of the window alongside the accessibility tree (vision-capable models only)." },
  },
} as JsonSchema;

const point = (what: string) => ({ type: "integer", minimum: 0, maximum: MAX_COORD, description: what });
const modifiers = { type: "array", maxItems: KEY_MODIFIERS.length, items: { type: "string", enum: KEY_MODIFIERS } };

export const inputSchema: JsonSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    windowId: { ...idProperty, description: "Window ID from os_windows (may also be given inside action)." },
    returnState: { type: "string", enum: ["changes", "full", "none"], description: "What the result shows of the window afterwards: changes since your last view (default), the full tree, or nothing." },
    element: { type: "string", maxLength: 200, description: "Same as action.element." },
    action: {
      type: "object",
      required: ["type"],
      additionalProperties: false,
      properties: {
        type: { type: "string", enum: ["click", "double_click", "scroll", "drag", "mouse_move", "mouse_down", "mouse_up", "key", "text", "set_value", "select", "paste", "select_text", "perform_action", "wait"] },
        windowId: idProperty,
        returnState: { type: "string", enum: ["changes", "full", "none"], description: "Same as the returnState beside action." },
        ref: { ...refProperty, description: "Element ref (w7) from this window's latest view." },
        element: { type: "string", maxLength: 200, description: "Short description of the target, shown to the person approving the action." },
        x: point("Window-relative horizontal point, from the left edge (or a pixel of an os_screenshot with coords: image)."),
        y: point("Window-relative vertical point, from the top edge (or a pixel of an os_screenshot with coords: image)."),
        coords: { type: "string", enum: ["window", "image"], description: "image: x/y (and toX/toY) are pixels of the window os_screenshot (optionally named by frameId)." },
        frameId: { type: "string", pattern: "^f[0-9]+$", maxLength: 16, description: "Optional screenshot frameId returned by os_screenshot / os_snapshot(includeScreenshot: true) for coords: image." },
        strategy: { type: "string", enum: ["auto", "a11y", "event"], description: "auto (default) acts on a ref through UI Automation where it can, without taking the foreground; event forces real input; a11y forbids it." },
        button: { type: "string", enum: ["left", "right", "middle"] },
        count: { type: "integer", minimum: 1, maximum: 3, description: "click: number of clicks (3 selects a line)." },
        modifiers: { ...modifiers, description: "Keys held during a click, drag or key press (ctrl+click adds to a selection)." },
        deltaY: { type: "integer", minimum: -10000, maximum: 10000, description: "Vertical scroll in points. Positive scrolls down." },
        deltaX: { type: "integer", minimum: -10000, maximum: 10000, description: "Horizontal scroll in points. Positive scrolls right." },
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "scroll: scroll direction (alternative to deltaY/deltaX)." },
        pages: { type: "number", minimum: 0.1, maximum: 20, description: "scroll: approximate pages to scroll with direction (default 1)." },
        toRef: { ...refProperty, description: "drag: the element to drop on." },
        toX: point("drag: where to drop, horizontal."), toY: point("drag: where to drop, vertical."),
        key: { type: "string", description: "One named key (enter, tab, escape, arrows, f5, apps …), one character, or a chord like ctrl+shift+s." },
        repeat: { type: "integer", minimum: 1, maximum: MAX_KEY_REPEAT, description: "key: press it this many times." },
        holdSeconds: { type: "number", minimum: 0.05, maximum: 10, description: "key: hold the key or chord for this many seconds instead of tapping." },
        seconds: { type: "number", minimum: 0.05, maximum: 20, description: "wait: how long (default 1), or at most how long for text or textGone (default 10)." },
        text: { type: "string", maxLength: MAX_TEXT_CHARS, description: "Unicode text for text/set_value/paste, substring to select for select_text, or for wait the text that has to appear in the window." },
        textGone: { type: "string", maxLength: 200, description: "wait: text that has to disappear from the window." },
        value: { type: "string", maxLength: MAX_TEXT_CHARS, description: "Same as text, for set_value." },
        option: { type: "string", maxLength: 300, description: "select: the item to choose in the ref's combo box or list (or the ref may be the item itself); for a check box, \"true\" or \"false\"." },
        format: { type: "string", enum: ["text", "md", "html"], description: "paste: clipboard format (text default; md or html adds formatted HTML alongside plain text)." },
        prefix: { type: "string", maxLength: 300, description: "select_text: text immediately preceding the match to disambiguate repeated text." },
        suffix: { type: "string", maxLength: 300, description: "select_text: text immediately following the match to disambiguate repeated text." },
        selectionType: { type: "string", enum: ["text", "cursor_before", "cursor_after"], description: "select_text: select the text (default) or place the caret before/after it." },
        action: { type: "string", minLength: 1, maxLength: 64, description: "perform_action: advertised action name from the element's [actions=...] list (e.g. invoke, toggle, expand, collapse, focus, context_menu)." },
      },
    },
  },
} as JsonSchema;

const step = (inputSchema as { properties: { action: JsonSchema } }).properties.action;
export const MAX_STEPS = 20;
export const batchSchema: JsonSchema = {
  type: "object",
  required: ["windowId", "steps"],
  additionalProperties: false,
  properties: {
    windowId: idProperty,
    returnState: { type: "string", enum: ["changes", "full", "none"], description: "What the result shows of the window after the last step (default changes)." },
    steps: { type: "array", minItems: 1, maxItems: MAX_STEPS, items: step, description: "In order; each is an action of os_input. Example: [{\"type\":\"set_value\",\"ref\":\"w5\",\"text\":\"Ann\"},{\"type\":\"select\",\"ref\":\"w8\",\"option\":\"Pro\"},{\"type\":\"click\",\"ref\":\"w12\"},{\"type\":\"wait\",\"text\":\"Saved\"}]" },
  },
} as JsonSchema;

export const appsSchema: JsonSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["list", "running", "open"] },
    name: { type: "string", minLength: 1, maxLength: 200, description: "open: the application's exact Start-menu name." },
  },
} as JsonSchema;

export const controlSchema: JsonSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["access", "displays", "cursor", "stop", "resume"] },
    reason: { type: "string", maxLength: 300, description: "Optional reason recorded when stopping computer control." },
  },
} as JsonSchema;

export const clipboardSchema: JsonSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["read", "write"] },
    text: { type: "string", maxLength: MAX_TEXT_CHARS, description: "Plain text written to the OS clipboard when action is write." },
  },
} as JsonSchema;
