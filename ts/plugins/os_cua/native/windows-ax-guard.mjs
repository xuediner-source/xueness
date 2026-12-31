// The native reader (ax_native.node) never says that a field is a password field. This asks Windows itself, through a small
// PowerShell process that is started once and only reads. An answer that does not come is `null`: the caller then types nothing.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./windows-ax-guard.ps1', import.meta.url));
const START_MS = 12_000, ANSWER_MS = 4_000, FIELDS_MS = 12_000, SIGHT_MS = 8_000;
/** A look at a window does not wait longer than this for its password fields; what comes later is there for the next look. */
const PATIENCE_MS = 900;
/** What was found out about a field counts this long: "show password" turns one into the other, and a page still being built says no too early. */
const SECRET_TTL_MS = 8_000, PLAIN_TTL_MS = 1_200;

/** `rt:4344:42-4981416-4-5` carries the runtime id behind the process id. */
const runtimeId = (ref) => String(ref ?? '').split(':').pop();
const MASKED = /^[\u2022\u25cf\u25cb\u2a2f*]+$/u;

export function createGuard({ start = startGuard, now = Date.now } = {}) {
  let child = null, lines = [], waiting = null, buffer = '', ready = null, queue = Promise.resolve();
  const known = new Map();
  const drop = () => { const dying = child; child = null; ready = null; buffer = ''; lines = []; waiting?.(null); waiting = null; try { dying?.kill(); } catch { /* gone */ } };
  const line = (ms) => lines.length ? Promise.resolve(lines.shift()) : new Promise((resolve) => {
    const timer = setTimeout(() => { waiting = null; resolve(null); }, ms);
    waiting = (value) => { clearTimeout(timer); waiting = null; resolve(value); };
  });
  const open = () => ready ??= (async () => {
    const started = start();
    if (!started) return false;
    child = started;
    started.stdout.setEncoding('utf8');
    started.stdout.on('data', (chunk) => {
      if (child !== started) return;
      buffer += chunk;
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const text = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
        if (!text) continue;
        if (waiting) waiting(text); else lines.push(text);
      }
    });
    for (const event of ['exit', 'error']) started.once(event, () => { if (child === started) drop(); });
    started.stdin.on('error', () => { /* the exit tells */ });
    const first = await line(START_MS);
    try { if (JSON.parse(first).ready === true) return true; } catch { /* nothing usable */ }
    drop();
    return false;
  })();
  const ask = (question, ms) => {
    const answer = queue.then(async () => {
      if (!await open() || !child) return null;
      child.stdin.write(JSON.stringify(question) + '\n');
      const text = await line(ms);
      // Late: what comes next would answer the wrong question.
      if (text === null) { drop(); return null; }
      try { const value = JSON.parse(text); return value.ok === true ? value : null; } catch { return null; }
    });
    queue = answer.catch(() => null);
    return answer.catch(() => null);
  };
  return {
    /** Begins to start it, so that the first question does not have to wait. */
    warm() { void open().catch(() => false); },
    /** Is the field that has the keyboard a password field? null: nobody could say. */
    async focusedPassword() { const answer = await ask({ ask: 'focused' }, ANSWER_MS); return typeof answer?.password === 'boolean' ? answer.password : null; },
    /** Marks the password fields among these elements. Asks only for fields it has not asked about lately. */
    async mark(windowId, fields) {
      const at = now(), open = [];
      for (const field of fields) {
        if (typeof field.value === 'string' && MASKED.test(field.value)) { field.password = true; continue; }
        const seen = known.get(field.ref);
        if (seen && at - seen.at < (seen.password ? SECRET_TTL_MS : PLAIN_TTL_MS)) { if (seen.password) field.password = true; } else open.push(field);
      }
      if (!open.length) return;
      const answered = ask({ ask: 'fields', window: String(windowId) }, FIELDS_MS).then((answer) => {
        if (!answer) return;
        const ids = new Set([answer.fields ?? []].flat()), when = now();
        if (known.size > 2000) known.clear();
        for (const field of open) { const password = ids.has(runtimeId(field.ref)); known.set(field.ref, { at: when, password }); if (password) field.password = true; }
      });
      let timer;
      await Promise.race([answered, new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE_MS); })]);
      clearTimeout(timer);
    },
    /** What can be seen of a window that lies at `frame`: `{ nodes, truncated, dialog }`, or null when nobody could say. */
    async sight(windowId, frame, most) {
      const answer = await ask({ ask: 'sight', window: String(windowId), most, ...frame }, SIGHT_MS);
      return Array.isArray(answer?.nodes) ? { nodes: answer.nodes, truncated: answer.truncated === true, dialog: answer.dialog ? String(answer.dialog) : '' } : null;
    },
    /** The screen at `frame`, no larger than `most`; null when the window (0: a whole screen) does not lie open there. */
    async picture(windowId, frame, most) {
      const answer = await ask({ ask: 'picture', window: String(windowId), most, ...frame }, SIGHT_MS);
      return typeof answer?.png === 'string' && answer.width > 0 && answer.height > 0 ? { pngBase64: answer.png, width: answer.width, height: answer.height, bounds: { ...frame } } : null;
    },
    /** An element that `sight` has read, as it is now, in the words of the native reader; null when it is gone. */
    async element(ref) {
      const found = (await ask({ ask: 'element', id: runtimeId(ref) }, ANSWER_MS))?.element;
      return found ? { ref, role: found.role, title: found.label ?? '', enabled: found.enabled !== false, focused: found.focused === true, password: found.password === true, ...(typeof found.value === 'string' ? { value: found.value } : {}), ...(typeof found.selected === 'boolean' ? { selected: found.selected } : {}) } : null;
    },
    async focus(ref) { return { ok: (await ask({ ask: 'focus', id: runtimeId(ref) }, ANSWER_MS))?.done === true }; },
    async press(ref) { return { ok: (await ask({ ask: 'press', id: runtimeId(ref) }, ANSWER_MS))?.done === true }; },
    /** Brings a minimised window back. */
    async restore(windowId) { return (await ask({ ask: 'restore', window: String(windowId) }, ANSWER_MS))?.done === true; },
    async windowClass(windowId) { const answer = await ask({ ask: 'class', window: String(windowId) }, ANSWER_MS); return typeof answer?.class === 'string' ? answer.class : ''; },
    stop: drop,
  };
}

function startGuard() {
  const root = process.env.SystemRoot ?? process.env.windir;
  if (process.platform !== 'win32' || !root) return null;
  try {
    return spawn(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  } catch { return null; }
}
