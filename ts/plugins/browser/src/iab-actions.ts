/**
 * Page interaction and form-action handlers for `IabBrowserWorker`, keeping
 * input/credential-guard execution separate from tab lifecycle and framing.
 */
import {
  fillElementScript,
  selectOptionScript,
  setCheckedScript,
  waitConditionScript,
} from "./iab-scripts.ts";

type Row = Record<string, unknown>;
const enc = (id: string): string => encodeURIComponent(id);
const sleep = (ms: number): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); t.unref(); });
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

export interface IabActionHost {
  req(method: "GET" | "POST" | "DELETE", path: string, body?: Row, timeoutMs?: number): Promise<Row>;
  evalScript(tabId: string, expression: string, enforcePolicy?: boolean, timeoutMs?: number): Promise<unknown>;
  isFocusedSensitive(tabId: string): Promise<boolean>;
  resolvePoint(tabId: string, command: Row, prefix?: string, focus?: boolean): Promise<Row>;
  setIndicator(tabId: string, indicator: Row): void;
}

export function findInTree(nodes: unknown, query: string, max = 20): { matches: Row[]; total: number; truncated: boolean } {
  const needle = query.toLowerCase();
  const matches: Row[] = [];
  let total = 0, walked = 0, truncated = false;
  const stack: [unknown, string[]][] = [];
  if (Array.isArray(nodes)) for (let i = nodes.length - 1; i >= 0; i -= 1) stack.push([nodes[i], []]);
  while (stack.length) {
    if (walked++ >= 5000) { truncated = true; break; }
    const [raw, path] = stack.pop()!;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const node = raw as Row;
    const role = typeof node.role === "string" ? node.role : "";
    const name = typeof node.name === "string" ? node.name : "";
    const ref = typeof node.ref === "string" ? node.ref : "";
    if (role && name && name.toLowerCase().includes(needle)) {
      total += 1;
      if (matches.length < max) matches.push({ path: path.slice(-3), role, name, ...(ref ? { ref } : {}) });
    }
    const label = role && role !== "generic" && role !== "text" ? (name ? `${role} "${name.slice(0, 60)}"` : role) : "";
    const kids = Array.isArray(node.children) ? node.children : [];
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push([kids[i], label ? [...path, label + (ref ? ` [ref=${ref}]` : "")] : path]);
  }
  return { matches, total, truncated: truncated || total > matches.length };
}

/** Dispatches mutating/input actions on an IAB tab; returns metadata row or `null` if unhandled. */
export async function runIabPageAction(host: IabActionHost, tabId: string, action: string, command: Row): Promise<Row | null> {
  if (action === "click") {
    const pt = await host.resolvePoint(tabId, command);
    host.setIndicator(tabId, { x: pt.x, y: pt.y, type: "click", label: str(command.ref || command.selector || `${pt.x},${pt.y}`, 40), at: Date.now() });
    return await host.req("POST", `/tabs/${enc(tabId)}/input`, {
      kind: "click", x: pt.x, y: pt.y,
      ...(command.button ? { button: command.button } : {}),
      ...(command.clickCount ? { clickCount: command.clickCount } : {}),
      ...(Array.isArray(command.modifiers) ? { modifiers: command.modifiers } : {}),
    });
  }
  if (action === "hover") {
    const pt = await host.resolvePoint(tabId, command);
    host.setIndicator(tabId, { x: pt.x, y: pt.y, type: "hover", label: str(command.ref || command.selector || `${pt.x},${pt.y}`, 40), at: Date.now() });
    return await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "move", x: pt.x, y: pt.y });
  }
  if (action === "scroll") {
    let x = 400, y = 300;
    if (command.ref !== undefined || command.selector !== undefined) {
      const pt = await host.resolvePoint(tabId, command);
      x = pt.x as number; y = pt.y as number;
      if (command.scrollIntoView === true) return await host.req("GET", `/tabs/${enc(tabId)}/telemetry`);
    }
    const tel = await host.req("GET", `/tabs/${enc(tabId)}/telemetry`).catch(() => ({} as Row));
    const t = (tel.telemetry ?? {}) as Row;
    const vw = typeof t.viewportWidth === "number" ? t.viewportWidth : 1280;
    const vh = typeof t.viewportHeight === "number" ? t.viewportHeight : 800;
    let dx = typeof command.deltaX === "number" ? command.deltaX : 0;
    let dy = typeof command.deltaY === "number" ? command.deltaY : 0;
    if (typeof command.direction === "string") {
      const amt = typeof command.amount === "number" ? command.amount : 0.85;
      if (command.direction === "down") dy = Math.round(vh * amt);
      else if (command.direction === "up") dy = -Math.round(vh * amt);
      else if (command.direction === "right") dx = Math.round(vw * amt);
      else if (command.direction === "left") dx = -Math.round(vw * amt);
    }
    return await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "wheel", x, y, deltaX: dx, deltaY: dy });
  }
  if (action === "drag") {
    const from = await host.resolvePoint(tabId, command, "");
    const to = await host.resolvePoint(tabId, command, "to");
    host.setIndicator(tabId, { x: to.x, y: to.y, type: "drag", label: "drag", at: Date.now() });
    await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "down", x: from.x, y: from.y, button: "left" });
    try { await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "move", x: to.x, y: to.y }); }
    finally { await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "up", x: to.x, y: to.y, button: "left" }); }
    return {};
  }
  if (action === "fill") {
    const res = await host.evalScript(tabId, fillElementScript({
      ref: typeof command.ref === "string" ? command.ref : undefined,
      selector: typeof command.selector === "string" ? command.selector : undefined,
      text: String(command.text ?? ""), guard: command.source === "model",
    })) as Row | null;
    if (!res || res.ok !== true) throw new Error(typeof res?.error === "string" ? res.error : "browser action failed");
    if (command.submit === true) return await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "key", key: "Enter" });
    return {};
  }
  if (action === "type") {
    const hasTarget = command.ref !== undefined || command.selector !== undefined;
    if (hasTarget) {
      const pt = await host.resolvePoint(tabId, command, "", true);
      if (command.source === "model" && (pt.sensitive === true || pt.focusedSensitive === true)) {
        throw new Error("credential field: ask the user to type it themselves");
      }
      if (command.clear === true) {
        const cleared = await host.evalScript(tabId, fillElementScript({
          ref: typeof command.ref === "string" ? command.ref : undefined,
          selector: typeof command.selector === "string" ? command.selector : undefined,
          text: "", guard: command.source === "model",
        })) as Row | null;
        if (!cleared || cleared.ok !== true) throw new Error(typeof cleared?.error === "string" ? cleared.error : "browser action failed");
      } else {
        await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "click", x: pt.x, y: pt.y });
      }
      if (command.source === "model" && await host.isFocusedSensitive(tabId)) {
        throw new Error("credential field: ask the user to type it themselves");
      }
    } else if (command.source === "model" && await host.isFocusedSensitive(tabId)) {
      throw new Error("credential field: ask the user to type it themselves");
    }
    const meta = await host.req("POST", `/tabs/${enc(tabId)}/input`, {
      kind: "type", text: String(command.text ?? ""),
      delayMs: typeof command.delayMs === "number" ? Math.min(200, Math.max(0, command.delayMs)) : 12,
    });
    return command.submit === true ? await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "key", key: "Enter" }) : meta;
  }
  if (action === "fill_form") {
    const fields = Array.isArray(command.fields) ? command.fields as Row[] : [];
    if (!fields.length || fields.length > 20) throw new Error("invalid form fields");
    let done = 0;
    for (const field of fields) {
      let out: Row | null = null;
      if (field.type === "textbox") out = await host.evalScript(tabId, fillElementScript({ ref: String(field.ref), text: String(field.value ?? ""), guard: true })) as Row | null;
      else if (field.type === "checkbox" || field.type === "radio") out = await host.evalScript(tabId, setCheckedScript({ ref: String(field.ref), checked: field.value === "true" || field.value === true })) as Row | null;
      else if (field.type === "combobox") out = await host.evalScript(tabId, selectOptionScript({ ref: String(field.ref), values: [String(field.value ?? "")] })) as Row | null;
      else throw Object.assign(new Error("invalid form fields"), { filled: done });
      if (!out || out.ok !== true) throw Object.assign(new Error(typeof out?.error === "string" ? out.error : "browser action failed"), { filled: done });
      done += 1;
    }
    return {};
  }
  if (action === "select") {
    const values = Array.isArray(command.values) ? command.values.map(String) : [];
    const out = await host.evalScript(tabId, selectOptionScript({
      ref: typeof command.ref === "string" ? command.ref : undefined,
      selector: typeof command.selector === "string" ? command.selector : undefined,
      values,
    })) as Row | null;
    if (!out || out.ok !== true) throw new Error(typeof out?.error === "string" ? out.error : "option not found");
    return {};
  }
  if (action === "press") {
    if (command.ref !== undefined || command.selector !== undefined) {
      const pt = await host.resolvePoint(tabId, command, "", true);
      if (command.source === "model" && (pt.sensitive === true || pt.focusedSensitive === true)) {
        throw new Error("credential field: ask the user to type it themselves");
      }
    }
    if (command.source === "model" && await host.isFocusedSensitive(tabId)) {
      throw new Error("credential field: ask the user to type it themselves");
    }
    return await host.req("POST", `/tabs/${enc(tabId)}/input`, { kind: "key", key: String(command.key ?? "") });
  }
  if (action === "dialog") {
    await host.req("POST", `/tabs/${enc(tabId)}/cdp`, {
      method: "Page.handleJavaScriptDialog",
      params: { accept: command.decision === "accept", ...(typeof command.promptText === "string" ? { promptText: command.promptText } : {}) },
    });
    return {};
  }
  if (action === "upload") {
    const files = Array.isArray(command.paths) ? command.paths.map(String) : [];
    if (!files.length) throw new Error("invalid upload path");
    const expr = command.ref ? `globalThis.__xuenessIabRefs?.get(${JSON.stringify(command.ref)})` : `document.querySelector(${JSON.stringify(command.selector)})`;
    const evalRes = await host.req("POST", `/tabs/${enc(tabId)}/internal-eval`, { expression: expr, awaitPromise: false, returnByValue: false, timeoutMs: 4000 });
    const objectId = typeof evalRes.objectId === "string" && evalRes.objectId
      ? evalRes.objectId
      : ((evalRes.result as Row | undefined)?.objectId);
    if (typeof objectId !== "string" || !objectId) throw new Error("ref not found; take a new snapshot");
    await host.req("POST", `/tabs/${enc(tabId)}/cdp`, { method: "DOM.setFileInputFiles", params: { objectId, files } });
    return {};
  }
  if (action === "resize") {
    return await host.req("POST", `/tabs/${enc(tabId)}/resize`, { width: Math.trunc(Number(command.width)), height: Math.trunc(Number(command.height)) });
  }
  if (action === "wait") {
    const secs = typeof command.seconds === "number" && Number.isFinite(command.seconds) ? Math.min(Math.max(command.seconds, 0.1), 20) : 10;
    const hasCond = Boolean(command.text || command.textGone || command.ref || command.selector || command.url);
    if (!hasCond) { await sleep(secs * 1000); return {}; }
    const deadline = Date.now() + secs * 1000;
    while (Date.now() < deadline) {
      const hit = await host.evalScript(tabId, waitConditionScript({
        text: typeof command.text === "string" ? command.text : undefined,
        textGone: typeof command.textGone === "string" ? command.textGone : undefined,
        ref: typeof command.ref === "string" ? command.ref : undefined,
        selector: typeof command.selector === "string" ? command.selector : undefined,
        state: typeof command.state === "string" ? command.state : undefined,
        url: typeof command.url === "string" ? command.url : undefined,
      }), false, 2000).catch(() => false);
      if (hit === true) return {};
      await sleep(150);
    }
    throw new Error("text did not change in time");
  }
  return null;
}
