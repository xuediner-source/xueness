// Long-lived Windows CUA worker powered by ZCode's native N-API binary (ax_native.node).
// Falls back cleanly at startup (printing {"ready":false,"reason":"non_interactive_desktop"}) when
// invoked from a non-interactive sandbox desktop station so windows.ts can switch to windows-worker.ps1.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cropRgba, decodePngRgba, encodePngRgba, fitPng, isBlankRgba } from './windows-ax-png.mjs';
import { createGuard } from './windows-ax-guard.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const MAX_PNG_BASE64 = 1_500_000;
const MAX_NODES = 150;
const MAX_LENT_NODES = 400;
const MAX_WINDOWS = 64;
/** The longer side of a quick picture. Models look at pictures in about this size, whatever they are sent. */
const QUICK_SIDE = 1440;
/** How long the names of the Start menu are taken as they were. */
const START_MENU_MS = 10 * 60_000;
const MAX_REFS_PER_WINDOW = 500;
const MAX_TOTAL_REFS = 4000;

const TERMINALS = new Set([
  'windowsterminal', 'wt', 'openconsole', 'powershell_ise', 'mintty', 'alacritty',
  'wezterm-gui', 'conemu', 'conemu64', 'tabby', 'hyper', 'kitty', 'putty',
  'mobaxterm', 'termius', 'windterm', 'finalshell', 'xshell', 'cmd', 'conhost',
]);
const CONSOLE_HOSTS = new Set(['powershell', 'pwsh']);
const TERMINAL_CLASSES = new Set([
  'consolewindowclass', 'cascadia_hosting_window_class', 'pseudoconsolewindow',
  'virtualconsoleclass', 'mintty', 'putty',
]);
const BROWSERS = new Set([
  'msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'iexplore', 'chromium',
  'arc', 'librewolf', 'waterfox', 'browser', '360se', '360chrome', 'qqbrowser',
  'sogouexplorer', '2345explorer', 'maxthon', 'liebao',
]);
// They take a UI Automation press without acting on it, so they get real input.
const CHROMIUM = new Set([...BROWSERS].filter((stem) => !['firefox', 'iexplore', 'librewolf', 'waterfox'].includes(stem)));
const PACKAGED_ALIASES = new Map([
  ['calculator', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
  ['windows calculator', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
  ['calc', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
  ['calc.exe', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
  ['计算器', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
]);
const MODIFIER_MAP = { cmd: 'cmd', ctrl: 'ctrl', shift: 'shift', alt: 'opt' };
const INTERACTIVE_ROLES = new Set([
  'Button', 'SplitButton', 'MenuItem', 'Menu', 'MenuBar', 'Edit', 'Document', 'Password',
  'ComboBox', 'CheckBox', 'RadioButton', 'Hyperlink', 'Slider', 'ProgressBar', 'ListItem',
  'DataItem', 'TreeItem', 'TabItem', 'List', 'Tree', 'Tab',
  'AXButton', 'AXCheckBox', 'AXRadioButton', 'AXTextField', 'AXTextArea', 'AXSecureTextField',
  'AXComboBox', 'AXPopUpButton', 'AXSlider', 'AXMenuItem', 'AXLink', 'AXTab', 'AXRow',
]);
const SELECTABLE_ROLES = new Set([
  'ListItem', 'TreeItem', 'MenuItem', 'TabItem', 'DataItem', 'RadioButton',
  'AXMenuItem', 'AXRow', 'AXRadioButton', 'AXTab',
]);
const EXPANDABLE_SELECT_ROLES = new Set(['ComboBox', 'AXComboBox', 'AXPopUpButton']);
const CONTEXT_ROLES = new Set(['Text', 'StatusBar', 'Window', 'AXStaticText', 'AXWindow']);
const LAYOUT_ROLES = new Set(['Pane', 'Group', 'Custom', 'Separator', 'Thumb', 'AXGroup', 'AXSplitGroup', 'AXScrollArea', '']);

function cuaErr(code, message) {
  return Object.assign(new Error(message), { code });
}

function appStem(app) {
  const exe = app.bundle_id || app.name || '';
  return basename(exe).replace(/\.exe$/i, '').toLowerCase();
}

function boundsObj(arr) {
  const [x = 0, y = 0, w = 0, h = 0] = Array.isArray(arr) ? arr : [];
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function normPoint(pt) {
  if (Array.isArray(pt) && pt.length >= 2) return { x: Math.round(pt[0] ?? 0), y: Math.round(pt[1] ?? 0) };
  if (pt && typeof pt.x === 'number' && typeof pt.y === 'number') return { x: Math.round(pt.x), y: Math.round(pt.y) };
  return null;
}

function isPasswordElement(el) {
  if (!el || typeof el !== 'object') return false;
  const role = String(el.role || '');
  return role === 'Password' || role === 'AXSecureTextField' || el.password === true || el.isPassword === true;
}

function isCharacterKey(key, modifiers) {
  if (typeof key !== 'string' || key.length !== 1) return false;
  const mods = Array.isArray(modifiers) ? modifiers : [];
  return mods.length === 0 || (mods.length === 1 && mods[0] === 'shift');
}

function isPasteShortcut(key, modifiers) {
  if (typeof key !== 'string' || !key) return false;
  const mods = new Set(Array.isArray(modifiers) ? modifiers.map((m) => String(m).toLowerCase()) : []);
  let k = key.toLowerCase();
  if (k.length > 1 && k.includes('+')) {
    const parts = k.split('+').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      k = parts.pop();
      for (const p of parts) {
        if (p === 'control' || p === 'ctl') mods.add('ctrl');
        else if (p === 'command' || p === 'super' || p === 'meta' || p === 'win') mods.add('cmd');
        else if (p === 'option' || p === 'opt') mods.add('alt');
        else mods.add(p);
      }
    }
  }
  if (k === 'v' && (mods.has('ctrl') || mods.has('cmd')) && !mods.has('alt')) return true;
  if ((k === 'insert' || k === 'ins') && mods.has('shift') && !mods.has('ctrl') && !mods.has('alt') && !mods.has('cmd')) return true;
  return false;
}

function isTerminalWindow(win) {
  if (!win) return false;
  if (TERMINALS.has(win.stem)) return true;
  const cls = win.className ? String(win.className).trim().toLowerCase() : '';
  if (cls) return TERMINAL_CLASSES.has(cls);
  // Fail closed for PowerShell/pwsh hosts when Win32 class name is unavailable so title changes cannot bypass the guard.
  if (CONSOLE_HOSTS.has(win.stem)) return true;
  return false;
}

function elementBrief(el) {
  if (!el || typeof el !== 'object') return undefined;
  const role = String(el.role || 'Unknown');
  const label = typeof el.title === 'string' && el.title.trim() ? el.title.trim().slice(0, 120) : undefined;
  const pwd = isPasswordElement(el);
  return {
    role,
    ...(label ? { label } : {}),
    ...(pwd ? { password: true } : typeof el.value === 'string' && el.value.length > 0 ? { value: el.value.slice(0, 120) } : {}),
    ...(typeof el.selected === 'boolean' ? { selected: el.selected } : {}),
  };
}

/** Fields that take text, in the order of the tree. */
function editableFields(elements, out = [], depth = 0) {
  if (depth > 24) return out;
  for (const el of elements ?? []) {
    if (el && el.editable === true && String(el.role || '') === 'Edit' && el.ref) out.push(el);
    if (Array.isArray(el?.children)) editableFields(el.children, out, depth + 1);
  }
  return out;
}

function findFocusedElement(elements, depth = 0) {
  if (depth > 16 || !Array.isArray(elements)) return null;
  for (const el of elements) {
    if (!el) continue;
    if (el.focused === true) return el;
    if (Array.isArray(el.children) && el.children.length) {
      const hit = findFocusedElement(el.children, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findNodeByRef(elements, rawRef, depth = 0) {
  if (depth > 16 || !Array.isArray(elements)) return null;
  for (const el of elements) {
    if (!el) continue;
    if (el.ref === rawRef) return el;
    if (Array.isArray(el.children) && el.children.length) {
      const hit = findNodeByRef(el.children, rawRef, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findOptionInNodes(elements, option) {
  const wanted = option.trim().toLowerCase();
  let partial = null;
  let partials = 0;
  function walk(list, depth) {
    if (depth > 16 || !Array.isArray(list)) return null;
    for (const el of list) {
      if (!el) continue;
      const role = String(el.role || '');
      if (SELECTABLE_ROLES.has(role)) {
        const text = String(el.title ?? el.value ?? '').trim();
        const low = text.toLowerCase();
        if (low === wanted) return el;
        if (text && low.includes(wanted)) { partial = el; partials += 1; }
      }
      if (Array.isArray(el.children) && el.children.length) {
        const exact = walk(el.children, depth + 1);
        if (exact) return exact;
      }
    }
    return null;
  }
  const exact = walk(elements, 0);
  if (exact) return { found: exact, ambiguous: false };
  if (partials === 1) return { found: partial, ambiguous: false };
  return { found: null, ambiguous: partials > 1 };
}

function htmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function markdownToHtml(md) {
  const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
  return lines.map((line) => {
    if (line.startsWith('### ')) return `<h3>${htmlEscape(line.slice(4))}</h3>`;
    if (line.startsWith('## ')) return `<h2>${htmlEscape(line.slice(3))}</h2>`;
    if (line.startsWith('# ')) return `<h1>${htmlEscape(line.slice(2))}</h1>`;
    const esc = htmlEscape(line)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
    return `<p>${esc}</p>`;
  }).join('');
}

export function buildCfHtml(fragmentHtml) {
  const prefix = 'Version:0.9\r\nStartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n<html><body>\r\n<!--StartFragment-->';
  const suffix = '<!--EndFragment-->\r\n</body></html>';
  const preBytes = Buffer.byteLength(prefix, 'utf8');
  const fragBytes = Buffer.byteLength(fragmentHtml ?? '', 'utf8');
  const sufBytes = Buffer.byteLength(suffix, 'utf8');
  const startHtml = prefix.indexOf('<html>');
  const startFrag = preBytes;
  const endFrag = startFrag + fragBytes;
  const endHtml = endFrag + sufBytes;
  const pad10 = (n) => String(n).padStart(10, '0');
  const header = `Version:0.9\r\nStartHTML:${pad10(startHtml)}\r\nEndHTML:${pad10(endHtml)}\r\nStartFragment:${pad10(startFrag)}\r\nEndFragment:${pad10(endFrag)}\r\n<html><body>\r\n<!--StartFragment-->`;
  return header + (fragmentHtml ?? '') + suffix;
}

function psExecutable() {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
}

function defaultWriteHtmlClipboardSta(plainText, cfHtml) {
  const psExe = psExecutable();
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$utf8 = New-Object System.Text.UTF8Encoding($false)',
    '[Console]::InputEncoding = $utf8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$data = New-Object System.Windows.Forms.DataObject',
    '$data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $true, [string]$payload.text)',
    '$data.SetData([System.Windows.Forms.DataFormats]::Html, [string]$payload.html)',
    '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 40)',
  ].join('; ');
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectPromise(err);
      else resolvePromise();
    };
    const child = spawn(psExe, ['-STA', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let errText = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} done(new Error('STA clipboard timeout')); }, 8000);
    child.stderr.on('data', (d) => { if (errText.length < 4096) errText += d.toString('utf8'); });
    child.stdin.on('error', (err) => { if (err?.code !== 'EPIPE') done(err); });
    child.on('error', (err) => done(err));
    child.on('close', (code) => {
      if (code === 0) done(null);
      else done(new Error(errText.trim() || `STA clipboard exited ${code}`));
    });
    try {
      child.stdin.end(JSON.stringify({ text: plainText, html: cfHtml }), 'utf8');
    } catch (err) {
      done(err);
    }
  });
}

function defaultBorrowClipboardSta(plainText, cfHtml, doPaste) {
  const psExe = psExecutable();
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$utf8 = New-Object System.Text.UTF8Encoding($false)',
    '[Console]::InputEncoding = $utf8',
    '[Console]::OutputEncoding = $utf8',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$line = [Console]::In.ReadLine()',
    'if (-not $line) { exit 1 }',
    '$payload = $line | ConvertFrom-Json',
    '$saved = New-Object System.Windows.Forms.DataObject',
    '$disposables = New-Object System.Collections.ArrayList',
    '$savedCount = 0',
    '$hadAny = $false',
    'try {',
    '  $cur = [System.Windows.Forms.Clipboard]::GetDataObject()',
    '  if ($null -ne $cur) {',
    '    $fmts = $cur.GetFormats($false)',
    '    if ($null -ne $fmts -and $fmts.Length -gt 0) { $hadAny = $true }',
    '    foreach ($f in $fmts) {',
    '      try {',
    '        $v = $cur.GetData($f, $false)',
    '        if ($null -eq $v) { continue }',
    '        if ($v -is [System.Drawing.Image]) { $c = $v.Clone(); [void]$disposables.Add($c); $saved.SetData($f, $false, $c); $savedCount++ }',
    '        elseif ($v -is [System.IO.MemoryStream]) { $b = $v.ToArray(); $ms = New-Object System.IO.MemoryStream (,$b); [void]$disposables.Add($ms); $saved.SetData($f, $false, $ms); $savedCount++ }',
    '        elseif ($v -is [string] -or $v -is [string[]] -or $v -is [byte[]] -or $v -is [System.Collections.Specialized.StringCollection]) { $saved.SetData($f, $false, $v); $savedCount++ }',
    '      } catch {}',
    '    }',
    '  }',
    '} catch {}',
    'try {',
    '  $data = New-Object System.Windows.Forms.DataObject',
    '  $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $true, [string]$payload.text)',
    '  if ($payload.html) { $data.SetData([System.Windows.Forms.DataFormats]::Html, [string]$payload.html) }',
    '  [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 40)',
    '  [Console]::Out.WriteLine("READY")',
    '  [Console]::Out.Flush()',
    '  [void][Console]::In.ReadLine()',
    '} finally {',
    '  try {',
    '    if ($savedCount -gt 0) { [System.Windows.Forms.Clipboard]::SetDataObject($saved, $true, 5, 40) }',
    '    elseif (-not $hadAny) { [System.Windows.Forms.Clipboard]::Clear() }',
    '  } catch {}',
    '  foreach ($d in $disposables) { try { $d.Dispose() } catch {} }',
    '}',
  ].join('\n');
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(psExe, ['-STA', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let errText = '';
    let outBuf = '';
    let readyHandled = false;
    let pasteErr = null;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectPromise(err);
      else resolvePromise();
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(new Error('STA clipboard borrow timeout')); }, 12000);
    child.stderr.on('data', (d) => { if (errText.length < 4096) errText += d.toString('utf8'); });
    child.stdin.on('error', (err) => { if (err?.code !== 'EPIPE' && !readyHandled) finish(err); });
    child.on('error', (err) => finish(err));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      outBuf += chunk;
      if (!readyHandled && outBuf.includes('READY')) {
        readyHandled = true;
        Promise.resolve().then(() => doPaste()).catch((err) => { pasteErr = err; }).finally(() => {
          try { child.stdin.end('RESTORE\n', 'utf8'); } catch {}
        });
      }
    });
    child.on('close', (code) => {
      if (pasteErr) { finish(pasteErr); return; }
      if (!readyHandled || code !== 0) finish(new Error(errText.trim() || `STA clipboard exited ${code}`));
      else finish(null);
    });
    try {
      child.stdin.write(JSON.stringify({ text: plainText, html: cfHtml || '' }) + '\n', 'utf8');
    } catch (err) {
      finish(err);
    }
  });
}

async function probeWindowClassWin32(windowId) {
  if (!/^\d+$/.test(String(windowId || ''))) return '';
  const psCmd = [
    '$code = "using System; using System.Text; using System.Runtime.InteropServices; public static class CuaCls { [DllImport(\\"user32.dll\\", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n); public static string Get(long v) { StringBuilder s = new StringBuilder(256); GetClassName(new IntPtr(v), s, s.Capacity); return s.ToString(); } }"',
    'Add-Type -TypeDefinition $code',
    '[CuaCls]::Get([long]$env:XUENESS_CUA_HWND)',
  ].join('; ');
  try {
    const { stdout } = await execFileAsync(psExecutable(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd], {
      timeout: 4000,
      windowsHide: true,
      env: { ...process.env, XUENESS_CUA_HWND: String(windowId) },
    });
    return stdout.trim();
  } catch {
    return '';
  }
}

async function probeWindowAtPointWin32(x, y) {
  const psCmd = [
    '$code = @"',
    'using System; using System.Diagnostics; using System.Text; using System.Runtime.InteropServices;',
    'public static class CuaHit {',
    '  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
    '  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT pt);',
    '  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);',
    '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);',
    '  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);',
    '  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
    '  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);',
    '  public static string Inspect(int x, int y) {',
    '    POINT pt = new POINT(); pt.X = x; pt.Y = y;',
    '    IntPtr h = WindowFromPoint(pt);',
    '    if (h == IntPtr.Zero) return "";',
    '    IntPtr root = GetAncestor(h, 2);',
    '    if (root == IntPtr.Zero) root = h;',
    '    uint pid = 0; GetWindowThreadProcessId(root, out pid);',
    '    StringBuilder cls = new StringBuilder(256); GetClassName(root, cls, cls.Capacity);',
    '    string proc = "";',
    '    if (pid > 0) { try { using (Process p = Process.GetProcessById((int)pid)) { proc = p.ProcessName; } } catch {} }',
    '    long modalId = 0; string modalTitle = "";',
    '    if (!IsWindowEnabled(root)) {',
    '      IntPtr pop = GetWindow(root, 6);',
    '      if (pop != IntPtr.Zero && pop != root) {',
    '        modalId = pop.ToInt64();',
    '        int len = GetWindowTextLength(pop);',
    '        if (len > 0) { StringBuilder t = new StringBuilder(len + 1); GetWindowText(pop, t, t.Capacity); modalTitle = t.ToString(); }',
    '      }',
    '    }',
    '    return root.ToInt64() + "\\t" + pid + "\\t" + proc + "\\t" + cls.ToString() + "\\t" + modalId + "\\t" + modalTitle.Replace("\\r"," ").Replace("\\n"," ").Replace("\\t"," ");',
    '  }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $code',
    '[CuaHit]::Inspect([int]$env:XUENESS_CUA_X, [int]$env:XUENESS_CUA_Y)',
  ].join('\n');
  try {
    const { stdout } = await execFileAsync(psExecutable(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd], {
      timeout: 5000,
      windowsHide: true,
      env: { ...process.env, XUENESS_CUA_X: String(Math.round(x)), XUENESS_CUA_Y: String(Math.round(y)) },
    });
    const line = stdout.trim();
    if (!line) return null;
    const [hwnd, pidStr, procName, className, modalIdStr, modalTitle] = line.split('\t');
    const pid = Number(pidStr) || 0;
    const modalId = modalIdStr && modalIdStr !== '0' ? modalIdStr : '';
    return {
      windowId: hwnd || '',
      pid,
      stem: String(procName || '').replace(/\.exe$/i, '').toLowerCase(),
      className: className || '',
      modalDialog: modalId ? { id: modalId, title: modalTitle || '' } : null,
    };
  } catch {
    return null;
  }
}

function splitsUtf16SurrogatePair(text, offset) {
  if (offset <= 0 || offset >= text.length) return false;
  const a = text.charCodeAt(offset - 1), b = text.charCodeAt(offset);
  return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff;
}

function toModChord(modifiers) {
  if (!Array.isArray(modifiers) || !modifiers.length) return null;
  const parts = [];
  for (const m of modifiers) {
    const mapped = MODIFIER_MAP[m];
    if (mapped && !parts.includes(mapped)) parts.push(mapped);
  }
  return parts.length ? parts.join('+') : null;
}

function toKeyChord(key, modifiers) {
  const mods = Array.isArray(modifiers) ? modifiers.map((m) => MODIFIER_MAP[m]).filter(Boolean) : [];
  const k = key === 'escape' ? 'esc' : key === 'enter' ? 'return' : key;
  return [...new Set(mods), k].join('+');
}

function mapActions(el) {
  const raw = Array.isArray(el.actions) ? el.actions : [];
  const out = [];
  const role = String(el.role || '');
  const isPwd = isPasswordElement(el);
  for (const a of raw) {
    if (a === 'AXPress') {
      if (role === 'CheckBox' || role === 'AXCheckBox') out.push('toggle');
      else if (role === 'ListItem' || role === 'TreeItem' || role === 'DataItem' || role === 'RadioButton' || role === 'TabItem') out.push('select');
      else out.push('invoke');
    } else if (a === 'AXShowMenu') out.push('context_menu');
    else if (a === 'AXIncrement' || a === 'AXDecrement') { if (!out.includes('range_value')) out.push('range_value'); }
    else if (a === 'AXConfirm') { if (!out.includes('invoke')) out.push('invoke'); }
  }
  if (!isPwd && el.editable && !out.includes('set_value')) out.push('set_value');
  if (el.enabled !== false && role !== 'Window' && role !== 'AXWindow' && !out.includes('focus')) out.push('focus');
  return out;
}

export function createAxWorker(native, deps = {}) {
  const bootNonce = deps.bootNonce ?? randomBytes(16).toString('hex');
  const writeHtmlClipboard = deps.writeHtmlClipboard ?? defaultWriteHtmlClipboardSta;
  const borrowClipboard = deps.borrowClipboard ?? (!deps.writeHtmlClipboard && native.isInteractiveSession?.() === true ? defaultBorrowClipboardSta : null);
  /** Asks Windows about password fields; without it (tests bring their own reader) what the reader says has to do. */
  const guard = deps.guard ?? null;
  const getWindowClass = deps.getWindowClass ?? (guard ? async (id) => await guard.windowClass(id) || await probeWindowClassWin32(id) : null) ?? (native.isInteractiveSession?.() === true ? probeWindowClassWin32 : null);
  const hitTestWin32 = deps.windowFromPoint ?? (native.isInteractiveSession?.() === true ? probeWindowAtPointWin32 : null);
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const windowCache = new Map();
  const refMeta = new Map();
  const windowRefs = new Map();
  const classCache = new Map();

  function rememberRef(refKey, meta) {
    const prev = refMeta.get(refKey);
    if (prev?.windowId && prev.windowId !== meta.windowId) {
      windowRefs.get(prev.windowId)?.delete(refKey);
    }
    refMeta.delete(refKey);
    refMeta.set(refKey, meta);
    if (meta.windowId) {
      let set = windowRefs.get(meta.windowId);
      if (!set) {
        set = new Set();
        windowRefs.set(meta.windowId, set);
      }
      set.delete(refKey);
      set.add(refKey);
      while (set.size > MAX_REFS_PER_WINDOW) {
        const oldest = set.values().next().value;
        set.delete(oldest);
        refMeta.delete(oldest);
      }
    }
    while (refMeta.size > MAX_TOTAL_REFS) {
      const oldestKey = refMeta.keys().next().value;
      const oldestMeta = refMeta.get(oldestKey);
      refMeta.delete(oldestKey);
      if (oldestMeta?.windowId) windowRefs.get(oldestMeta.windowId)?.delete(oldestKey);
    }
  }

  function listDisplays() {
    return (native.displays?.() ?? []).map((d) => ({
      id: String(d.id),
      bounds: boundsObj(d.bounds),
      scaleFactor: typeof d.scale_factor === 'number' && Number.isFinite(d.scale_factor) ? d.scale_factor : 1,
      primary: Boolean(d.main),
    }));
  }

  function isSelfElevated() {
    try { return Boolean(native.isTargetElevated?.(process.pid)); } catch { return false; }
  }

  function enumerateWindows({ app = '', includeMinimized = false } = {}) {
    const needle = String(app || '').trim().toLowerCase();
    const apps = native.listApplications?.() ?? [];
    const liveIds = new Set();
    const out = [];
    for (const a of apps) {
      if (!a || !a.pid) continue;
      const label = a.name || appStem(a) || 'unknown';
      const stem = appStem(a);
      const matchesApp = !needle || label.toLowerCase().includes(needle) || stem.includes(needle);
      let wins = [];
      try { wins = native.listWindows?.(a.pid) ?? []; } catch { wins = []; }
      for (const w of wins) {
        if (!w || !w.window_id) continue;
        const b = boundsObj(w.bounds);
        const minimized = w.onscreen === false || b.w <= 0 || b.h <= 0 || b.x <= -32000 && b.y <= -32000;
        const id = String(w.window_id);
        const row = {
          id,
          title: String(w.title ?? ''),
          app: label,
          bounds: b,
          focused: Boolean(w.focused),
          ...(minimized ? { minimized: true } : {}),
        };
        liveIds.add(id);
        const cachedClass = classCache.get(id) || '';
        windowCache.set(id, {
          pid: a.pid,
          bundleId: a.bundle_id || '',
          stem,
          className: w.class_name || w.className || cachedClass,
          aumid: a.aumid || '',
          app: label,
          rawBounds: w.bounds,
          window: row,
        });
        if (matchesApp && (!minimized || includeMinimized) && out.length < MAX_WINDOWS) {
          out.push(row);
        }
      }
    }
    for (const cachedId of Array.from(windowCache.keys())) {
      if (!liveIds.has(cachedId)) {
        windowCache.delete(cachedId);
        classCache.delete(cachedId);
        const refs = windowRefs.get(cachedId);
        if (refs) {
          for (const refKey of refs) refMeta.delete(refKey);
          windowRefs.delete(cachedId);
        }
      }
    }
    for (const [refKey, meta] of Array.from(refMeta.entries())) {
      if (meta?.windowId && !liveIds.has(meta.windowId)) {
        refMeta.delete(refKey);
        windowRefs.get(meta.windowId)?.delete(refKey);
      }
    }
    for (const cachedId of Array.from(classCache.keys())) {
      if (!liveIds.has(cachedId)) classCache.delete(cachedId);
    }
    return out;
  }

  function resolveWindow(windowId) {
    const key = String(windowId || '');
    if (!key) throw cuaErr('os_cua_window_unresolved', 'A windowId from os_windows is required.');
    enumerateWindows({ includeMinimized: true });
    const hit = windowCache.get(key);
    if (!hit || hit.window.minimized) {
      throw cuaErr('os_cua_window_changed', 'That window is gone or minimized. Run os_windows to see open windows.');
    }
    return hit;
  }

  function resolveRef(rid) {
    if (typeof rid !== 'string' || !rid.startsWith(bootNonce + ':')) {
      throw cuaErr('os_cua_unknown_ref', 'Element ref is invalid or expired across worker restart. Run os_snapshot again.');
    }
    return rid.slice(bootNonce.length + 1);
  }

  function isWindowFocused(win) {
    if (!win) return false;
    try {
      const wins = native.listWindows?.(win.pid) ?? [];
      const hit = wins.find((w) => w && String(w.window_id) === win.window.id);
      if (hit) return Boolean(hit.focused);
    } catch { /* fall through */ }
    return false;
  }

  async function ensureWindowFocused(win) {
    if (!win) return;
    if (isWindowFocused(win)) return;
    try { native.activateWindow?.(Number(win.window.id)); } catch { /* ignore */ }
    if (!isWindowFocused(win)) {
      try { native.activateApplication?.(win.pid); } catch { /* ignore */ }
      try { native.activateWindow?.(Number(win.window.id)); } catch { /* ignore */ }
    }
    for (let i = 0; i < 12; i += 1) {
      if (isWindowFocused(win)) return;
      await sleep(25);
    }
    // The Start menu, the search or the notification centre stands in front and lets no window past. No ordinary window has
    // the focus then; Escape closes it, and the window is called once more.
    if (!enumerateWindows().some((row) => row.focused)) {
      try { native.pressKeyGlobal?.('escape'); } catch { /* ignore */ }
      await sleep(150);
      try { native.activateWindow?.(Number(win.window.id)); } catch { /* ignore */ }
      for (let i = 0; i < 12; i += 1) {
        if (isWindowFocused(win)) return;
        await sleep(25);
      }
    }
    throw cuaErr('os_cua_window_not_focused', 'The target window could not be focused. Check for a modal dialog or choose another visible window.');
  }

  /** Elements that the companion read are looked at, focused and pressed by it: the native library only knows its own. */
  const sighted = (rawRef) => refMeta.get(rawRef)?.sight === true;
  const readElement = async (rawRef) => sighted(rawRef) ? await guard.element(rawRef) : native.readElement?.(rawRef);
  const focusElement = async (rawRef) => sighted(rawRef) ? await guard.focus(rawRef) : native.setFocused?.(rawRef);
  const actOn = async (rawRef, action) => sighted(rawRef) ? action === 'AXPress' ? await guard.press(rawRef) : { ok: false, axError: 'unsupported' } : native.performAction(rawRef, action);

  async function isPasswordRef(rawRef, meta) {
    if (meta?.password) return true;
    if (!rawRef) return false;
    try { return isPasswordElement(await readElement(rawRef)); } catch { return false; }
  }

  /** The caret is where the text would go: this is asked right before any of it does. */
  async function refuseSecureFocus(win) {
    const secure = guard ? await guard.focusedPassword() : isFocusedPassword(win);
    if (secure === null) throw cuaErr('os_cua_secure_unknown', 'Windows did not say whether the focused field is a password field, so nothing was typed. Try again.');
    if (secure) throw cuaErr('os_cua_secure_field', 'The focused field is a password field. Ask the user to type it.');
  }

  function isFocusedPassword(win) {
    try {
      if (typeof native.focusedElement === 'function') {
        const f = native.focusedElement();
        if (f) return isPasswordElement(f);
      }
    } catch { /* fall through */ }
    let targetWin = win;
    if (!targetWin) {
      const listed = enumerateWindows();
      const activeRow = listed.find((w) => w.focused);
      if (activeRow) targetWin = windowCache.get(activeRow.id) ?? null;
    }
    if (!targetWin) return false;
    try {
      const snap = native.captureApp?.(targetWin.pid, Number(targetWin.window.id));
      const focused = findFocusedElement(snap?.elements);
      return isPasswordElement(focused);
    } catch {
      return false;
    }
  }

  async function observeAfter(win, rawRef) {
    if (!win) return undefined;
    let cur = null;
    try {
      const wins = native.listWindows?.(win.pid) ?? [];
      cur = wins.find((w) => w && String(w.window_id) === win.window.id) ?? null;
    } catch { cur = null; }
    if (!cur || cur.onscreen === false) return rawRef ? { targetGone: true } : {};
    const targetInFront = Boolean(cur.focused);
    const after = { targetInFront };
    if (!targetInFront) {
      const open = enumerateWindows();
      const front = open.find((w) => w.focused);
      if (front && front.id !== win.window.id && front.title) after.frontWindow = front.title.slice(0, 200);
    }
    if (rawRef) {
      try {
        const el = await readElement(rawRef);
        if (!el) after.targetGone = true;
        else {
          const brief = elementBrief(el);
          if (brief) after.target = brief;
        }
      } catch {
        after.targetGone = true;
      }
    }
    return after;
  }

  function withHeldModifiers(modifiers, fn) {
    const mods = Array.isArray(modifiers) ? [...new Set(modifiers.map((m) => MODIFIER_MAP[m]).filter(Boolean))] : [];
    const pressed = [];
    try {
      for (const mod of mods) {
        if (typeof native.keyDownGlobal === 'function' && !native.keyDownGlobal(mod)) {
          throw cuaErr('os_cua_input_blocked', `Windows blocked synthetic modifier press (${mod}).`);
        }
        pressed.push(mod);
      }
      return fn();
    } finally {
      for (let i = pressed.length - 1; i >= 0; i -= 1) {
        try { native.keyUpGlobal?.(pressed[i]); } catch { /* ignore */ }
      }
    }
  }

  function flattenSnapshot(elements, winEntry, filter, { boxes = false, limit = MAX_NODES } = {}) {
    const interactive = filter === 'interactive';
    const [wx, wy, ww, wh] = Array.isArray(winEntry.rawBounds)
      ? winEntry.rawBounds
      : [winEntry.window.bounds.x, winEntry.window.bounds.y, winEntry.window.bounds.w, winEntry.window.bounds.h];
    const nodes = [];
    let truncated = false;
    function walk(list, rawDepth, shownDepth) {
      for (const el of list ?? []) {
        if (nodes.length >= limit) { truncated = true; return; }
        const role = String(el.role || 'Unknown');
        const label = typeof el.title === 'string' && el.title.trim() ? el.title.trim().slice(0, 120) : undefined;
        const isInteractive = INTERACTIVE_ROLES.has(role) || (Array.isArray(el.actions) && el.actions.length > 0) || el.editable === true;
        const emit = interactive ? (rawDepth === 0 || isInteractive || (Boolean(label) && CONTEXT_ROLES.has(role))) : (rawDepth === 0 || Boolean(label) || !LAYOUT_ROLES.has(role));
        let nextShown = shownDepth;
        if (emit) {
          const isPwd = isPasswordElement(el);
          const rid = `${bootNonce}:${el.ref}`;
          const actions = mapActions(el);
          const b = Array.isArray(el.bounds) ? el.bounds : null;
          let point;
          if (b && b[2] > 0 && b[3] > 0) {
            const px = Math.round(b[0] + b[2] / 2 - wx);
            const py = Math.round(b[1] + b[3] / 2 - wy);
            if (px >= 0 && py >= 0 && px < ww && py < wh) point = { x: px, y: py };
          }
          const node = {
            depth: shownDepth,
            role,
            ref: `w${nodes.length}`,
            rid,
            ...(el.focused === true ? { focused: true } : {}),
            ...(label ? { label } : {}),
            enabled: el.enabled !== false,
            ...(point ? { point } : {}),
            ...(boxes && b && b[2] > 0 && b[3] > 0 ? { box: { x: Math.round(b[0] - wx), y: Math.round(b[1] - wy), w: Math.round(b[2]), h: Math.round(b[3]) } } : {}),
            ...(isPwd ? { password: true } : typeof el.value === 'string' && el.value.length > 0 ? { value: el.value.slice(0, 120) } : {}),
            ...(typeof el.selected === 'boolean' ? { selected: el.selected } : {}),
            ...(actions.length ? { actions } : {}),
          };
          rememberRef(el.ref, { windowId: winEntry.window.id, pid: winEntry.pid, role, password: isPwd, bounds: b, label });
          nodes.push(node);
          nextShown = shownDepth + 1;
        }
        if (rawDepth < 12 && Array.isArray(el.children) && el.children.length) walk(el.children, rawDepth + 1, nextShown);
      }
    }
    walk(elements, 0, 0);
    return { nodes, truncated };
  }

  /** What the companion saw, with refs that the native library finds again. */
  function snapshotOfSight(seen, winEntry) {
    return seen.nodes.map((node) => {
      const ref = `rt:${winEntry.pid}:${node.rid}`;
      rememberRef(ref, { windowId: winEntry.window.id, pid: winEntry.pid, role: node.role, password: node.password === true, label: node.label, sight: true });
      return { ...node, rid: `${bootNonce}:${ref}` };
    });
  }

  async function ensureWindowClass(win) {
    if (!win || win.className) return;
    const id = win.window?.id || win.windowId || '';
    if (!id) return;
    if (classCache.has(id)) {
      win.className = classCache.get(id);
      return;
    }
    if (typeof getWindowClass === 'function') {
      const cls = await Promise.resolve(getWindowClass(id)).catch(() => '');
      if (cls) {
        win.className = String(cls);
        classCache.set(id, win.className);
      }
    }
  }

  // `lent`: the request comes from the one plugin the person allowed to work browser windows (see platform.ts, AdapterScope).
  async function checkAppGuard(win, actionType, lent = false) {
    if (win.modalDialog) {
      const title = String(win.modalDialog.title || '').slice(0, 120);
      throw cuaErr('os_cua_dialog_open', `A dialog is open over this window: "${title}" windowId=${win.modalDialog.id}. The window takes no input until it closes; act on the dialog or dismiss it first.`);
    }
    if (win.pid && native.isTargetElevated?.(win.pid)) {
      throw cuaErr('os_cua_input_blocked', 'The target window runs elevated/administrator and cannot be driven.');
    }
    if (!lent && BROWSERS.has(win.stem)) {
      throw cuaErr('os_cua_app_restricted', 'Browser windows are read-only for OS Computer Use. Use the browser tools for web pages.');
    }
    const pointerOnly = actionType === 'click' || actionType === 'double_click' || actionType === 'drag'
      || actionType === 'mouse_move' || actionType === 'mouse_down' || actionType === 'mouse_up' || actionType === 'scroll';
    if (!pointerOnly && !win.className && !TERMINALS.has(win.stem)) {
      await ensureWindowClass(win);
    }
    if (isTerminalWindow(win) && !pointerOnly) {
      throw cuaErr('os_cua_app_restricted', 'Terminal windows accept pointer actions only. Use the shell tool to run commands.');
    }
  }

  async function enforceWindowlessGuard(action, lent) {
    const pt = action.x !== undefined && action.y !== undefined
      ? { x: Math.round(action.x), y: Math.round(action.y) }
      : normPoint(native.cursorPoint?.());
    if (!pt) throw cuaErr('os_cua_point_offscreen', 'Cursor position is unavailable.');
    enumerateWindows({ includeMinimized: false });

    let rawHit = null;
    if (typeof native.windowFromPoint === 'function') {
      try { rawHit = native.windowFromPoint(pt.x, pt.y); } catch { rawHit = null; }
    } else if (typeof hitTestWin32 === 'function') {
      rawHit = await Promise.resolve(hitTestWin32(pt.x, pt.y)).catch(() => null);
    }

    if (rawHit) {
      const hitId = String(rawHit.windowId ?? rawHit.window_id ?? rawHit.id ?? (typeof rawHit === 'number' || typeof rawHit === 'string' ? rawHit : ''));
      const cached = hitId ? windowCache.get(hitId) : null;
      const target = {
        pid: Number(rawHit.pid ?? cached?.pid ?? 0),
        stem: String(rawHit.stem || cached?.stem || (rawHit.app ? String(rawHit.app).replace(/\.exe$/i, '').toLowerCase() : '')),
        className: String(rawHit.className ?? rawHit.class_name ?? cached?.className ?? ''),
        window: cached?.window ?? (hitId ? { id: hitId, title: String(rawHit.title ?? '') } : undefined),
        modalDialog: rawHit.modalDialog ?? null,
      };
      await checkAppGuard(target, action.type, lent);
      return;
    }

    if (typeof native.elementAtPoint === 'function') {
      try {
        const el = native.elementAtPoint(pt.x, pt.y);
        if (el) {
          const elWinId = el.window_id ? String(el.window_id) : '';
          const byId = elWinId ? windowCache.get(elWinId) : null;
          if (byId) {
            await checkAppGuard(byId, action.type, lent);
            return;
          }
          if (el.pid) {
            for (const entry of windowCache.values()) {
              if (entry.pid === el.pid && !entry.window.minimized) {
                await checkAppGuard(entry, action.type, lent);
                return;
              }
            }
          }
        }
      } catch { /* fall through */ }
    }

    // Fallback when Win32 WindowFromPoint is unavailable (e.g. non-interactive or mocked native):
    // check any visible cached window containing the target point, focused window first.
    const hits = [];
    for (const entry of windowCache.values()) {
      if (entry.window.minimized) continue;
      const b = entry.window.bounds;
      if (pt.x >= b.x && pt.x < b.x + b.w && pt.y >= b.y && pt.y < b.y + b.h) hits.push(entry);
    }
    hits.sort((a, b) => Number(b.window.focused) - Number(a.window.focused));
    for (const entry of hits) {
      await checkAppGuard(entry, action.type, lent);
    }
  }

  async function tryMonitorWindowFallback(win, bounds) {
    if (!isWindowFocused(win) || typeof native.captureMonitorPngAsync !== 'function') return null;
    const rawDisplays = native.displays?.() ?? [];
    if (!rawDisplays.length) return null;
    const cx = bounds.x + bounds.w / 2;
    const cy = bounds.y + bounds.h / 2;
    const targetDisp = rawDisplays.find((d) => {
      const db = boundsObj(d.bounds);
      return cx >= db.x && cx < db.x + db.w && cy >= db.y && cy < db.y + db.h;
    }) ?? rawDisplays.find((d) => d.main) ?? rawDisplays[0];
    if (!targetDisp) return null;
    const mon = await native.captureMonitorPngAsync(targetDisp.bounds).catch(() => null);
    if (!mon?.ok || !mon?.data) return null;
    const db = boundsObj(targetDisp.bounds);
    const rx = Math.max(0, bounds.x - db.x);
    const ry = Math.max(0, bounds.y - db.y);
    const monBuf = Buffer.from(mon.data);
    const monDecoded = decodePngRgba(monBuf);
    if (!monDecoded) return null;
    const cropped = cropRgba(monDecoded, { x: rx, y: ry, width: bounds.w, height: bounds.h });
    if (!cropped || isBlankRgba(cropped.img)) return null;
    const png = cropped.unchanged ? monBuf : encodePngRgba(cropped.width, cropped.height, cropped.img.rgba);
    return { png, img: cropped.img };
  }

  async function handleScreenshot(req) {
    // For a model that is to act at once: off the screen and small. What does not lie open there is taken the thorough way.
    if (req.quick === true && !req.region && guard?.picture) {
      const win = req.windowId ? resolveWindow(req.windowId) : null, all = win ? [] : listDisplays(), shown = win ? win.window.bounds : (req.displayId ? all.find((d) => d.id === String(req.displayId)) : all.find((d) => d.primary) ?? all[0])?.bounds;
      const seen = shown ? await guard.picture(win ? win.window.id : 0, shown, QUICK_SIDE) : null;
      if (seen && seen.pngBase64.length <= MAX_PNG_BASE64) return seen;
    }
    let pngBuf;
    let decoded = null;
    let bounds;
    let blankFrame = false;
    if (req.windowId) {
      const win = resolveWindow(req.windowId);
      if (!native.isScreenCaptureSupported?.()) throw cuaErr('os_cua_unavailable', 'Windows Graphics Capture is unavailable on this session.');
      const cap = await native.captureWindowPngVerifiedAsync(Number(req.windowId), win.pid, win.bundleId, win.rawBounds);
      if (!cap?.ok || !cap?.data) throw cuaErr('os_cua_capture_failed', `Window capture failed (${cap?.error ?? 'unavailable'}).`);
      pngBuf = Buffer.from(cap.data);
      decoded = decodePngRgba(pngBuf);
      bounds = boundsObj(cap.bounds ?? win.rawBounds);
      if (decoded && isBlankRgba(decoded)) {
        const fallback = await tryMonitorWindowFallback(win, bounds);
        if (fallback) {
          pngBuf = fallback.png;
          decoded = fallback.img;
        } else {
          blankFrame = true;
        }
      }
    } else {
      const all = listDisplays();
      const targetDisplay = req.displayId ? all.find((d) => d.id === String(req.displayId)) : (all.find((d) => d.primary) ?? all[0]);
      if (!targetDisplay) throw cuaErr('os_cua_capture_failed', 'Requested display was not found.');
      const raw = native.displays().find((d) => String(d.id) === targetDisplay.id);
      const mon = await native.captureMonitorPngAsync(raw.bounds);
      if (!mon?.ok || !mon?.data) throw cuaErr('os_cua_capture_failed', `Monitor capture failed (${mon?.error ?? 'unavailable'}).`);
      pngBuf = Buffer.from(mon.data);
      decoded = decodePngRgba(pngBuf);
      bounds = targetDisplay.bounds;
      if (decoded && isBlankRgba(decoded)) blankFrame = true;
    }
    if (req.region) {
      const base = decoded ?? decodePngRgba(pngBuf);
      const cropped = base ? cropRgba(base, req.region) : null;
      if (!cropped) throw cuaErr('os_cua_capture_failed', 'Failed to crop PNG screenshot region.');
      decoded = cropped.img;
      if (!cropped.unchanged) pngBuf = encodePngRgba(cropped.width, cropped.height, cropped.img.rgba);
      bounds = { x: bounds.x + cropped.x, y: bounds.y + cropped.y, w: cropped.width, h: cropped.height };
    }
    const fitted = fitPng(pngBuf, MAX_PNG_BASE64, decoded);
    if (!fitted) throw cuaErr('os_cua_result_limit', 'The screenshot exceeded its byte limit even after scaling.');
    return { pngBase64: fitted.pngBase64, width: fitted.width, height: fitted.height, bounds, ...(blankFrame ? { blankFrame: true } : {}) };
  }

  /** The Start menu: name and the id Explorer opens it by. Asking takes a second, so the answer is kept for a while. */
  let startMenu = null;
  async function startApps(maxAgeMs = 0) {
    if (startMenu && Date.now() - startMenu.at <= maxAgeMs) return startMenu.apps;
    // Without this the names come in the code page of the system, and 微信 is no name any more.
    const psScript = '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; Get-StartApps | ForEach-Object { $_.Name + [char]9 + $_.AppID }';
    const { stdout } = await (deps.runPowerShell ?? ((script) => execFileAsync(psExecutable(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000, windowsHide: true, encoding: 'utf8' })))(psScript);
    const apps = stdout.split(/\r?\n/).map((row) => row.split('\t')).map(([name = '', id = '']) => ({ name: name.trim(), id: id.trim() })).filter((app) => app.name && app.id);
    startMenu = { at: Date.now(), apps };
    return apps;
  }
  async function handleStartApps() {
    return [...new Set((await startApps()).map((app) => app.name))].sort().map((name) => ({ name }));
  }
  /** Through Explorer, so that the program is no child of this helper. Explorer says 1 when all went well. */
  const launch = deps.launch ?? ((id) => new Promise((done, fail) => {
    const child = spawn(join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'explorer.exe'), [`shell:AppsFolder\\${id}`], { stdio: 'ignore', windowsHide: true, detached: true });
    child.once('error', fail); child.once('spawn', () => { child.unref(); done(); });
  }));
  /** An open window of this program, by the name of its program or the end of its title ("Untitled - Notepad"). */
  function openWindowOf(name) {
    const wanted = name.toLowerCase(), titled = (title) => title.toLowerCase() === wanted || title.toLowerCase().endsWith(` - ${wanted}`) || title.toLowerCase().endsWith(` – ${wanted}`);
    const rows = enumerateWindows({ includeMinimized: true }), fits = rows.filter((row) => row.app.toLowerCase() === wanted || windowCache.get(row.id)?.stem === wanted || titled(row.title));
    return fits.find((row) => row.focused) ?? fits.find((row) => !row.minimized) ?? fits[0] ?? null;
  }

  /** `reuse`: a program that is open already is brought to the front instead of being started once more. */
  async function handleOpenApp(name, reuse = false) {
    const wanted = String(name || '').trim(), there = reuse && wanted ? openWindowOf(wanted) : null;
    if (there) {
      if (there.minimized && await guard?.restore?.(there.id)) await sleep(150);
      try { native.activateWindow?.(Number(there.id)); } catch { /* the look below tells */ }
      for (let i = 0; i < 20; i += 1) { const now = enumerateWindows().find((row) => row.id === there.id && row.focused); if (now) return { name: wanted, windows: [now], already: true }; await sleep(50); }
      // It does not come by itself: starting it again brings most programs up.
    }
    const before = enumerateWindows({ includeMinimized: true }), beforeIds = new Set(before.filter((w) => !w.minimized).map((w) => w.id)), front = before.find((w) => w.focused)?.id;
    const alias = PACKAGED_ALIASES.get(wanted.toLowerCase()) || (/^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(wanted) ? wanted : null);
    if (alias) {
      const pid = native.activateApplicationByAumid?.(alias);
      if (!pid) throw cuaErr('os_cua_app_not_found', `Could not launch application "${wanted}".`);
    } else {
      const named = (apps) => apps.find((a) => a.name.toLowerCase() === wanted.toLowerCase());
      // Something may have been installed since the list was made.
      const hit = named(await startApps(START_MENU_MS).catch(() => [])) ?? named(await startApps(5_000).catch(() => []));
      if (!hit) throw cuaErr('os_cua_app_not_found', `No installed application named "${wanted}".`);
      await launch(hit.id);
    }
    // A new window, or one that was there and came to the front: a program that runs only once does that.
    let found = [];
    for (let i = 0; i < 64; i += 1) {
      await sleep(100);
      const now = enumerateWindows(), came = now.find((w) => w.focused && w.id !== front);
      found = now.filter((w) => !beforeIds.has(w.id));
      if (found.length || came && reuse && i > 2) { if (!found.length) found = [came]; break; }
    }
    return { name: wanted, windows: found };
  }

  async function handleSelect(win, rawRef, meta, optionRaw) {
    const option = String(optionRaw ?? '').trim();
    if (!option) throw cuaErr('os_cua_invalid_request', 'An option name is required.');
    const el = native.readElement?.(rawRef);
    const role = String(el?.role || meta?.role || '');
    if (role === 'CheckBox' || role === 'AXCheckBox') {
      const wanted = option.toLowerCase();
      const wantOn = ['true', 'on', 'checked', 'yes'].includes(wanted) ? true
        : ['false', 'off', 'unchecked', 'no'].includes(wanted) ? false : null;
      if (wantOn === null) throw cuaErr('os_cua_invalid_request', 'For a check box, select "true" or "false".');
      const curOn = typeof el?.selected === 'boolean'
        ? el.selected
        : (typeof el?.value === 'string'
          ? (['1', 'true', 'on', 'checked'].includes(el.value.trim().toLowerCase()) ? true
            : ['0', 'false', 'off', 'unchecked'].includes(el.value.trim().toLowerCase()) ? false : null)
          : null);
      if (curOn === null || curOn !== wantOn) {
        const res = native.performAction(rawRef, 'AXPress');
        if (!res?.ok) throw cuaErr('os_cua_action_failed', `CheckBox toggle failed (${res?.axError ?? 'unsupported'}).`);
      }
      return { applied: true, path: 'ui_automation', ...(win ? { after: await observeAfter(win, rawRef) } : {}) };
    }
    if (SELECTABLE_ROLES.has(role)) {
      const own = String(el?.title ?? meta?.label ?? el?.value ?? '').trim();
      if (own && own.toLowerCase().includes(option.toLowerCase())) {
        const res = native.performAction(rawRef, 'AXPress');
        if (!res?.ok) throw cuaErr('os_cua_action_failed', `Select failed (${res?.axError ?? 'unsupported'}).`);
        return { applied: true, path: 'ui_automation', ...(win ? { after: await observeAfter(win, rawRef) } : {}) };
      }
      throw cuaErr('os_cua_option_not_found', `Selected element "${own || role}" does not match option "${option}".`);
    }
    if (!win) throw cuaErr('os_cua_option_not_found', 'Window context is required to search selectable options.');
    const searchTree = (expandFirst) => {
      const snap = native.captureApp?.(win.pid, Number(win.window.id));
      if (!snap?.elements) return { found: null, ambiguous: false };
      const container = findNodeByRef(snap.elements, rawRef);
      const local = container?.children ? findOptionInNodes(container.children, option) : { found: null, ambiguous: false };
      if (local.found || local.ambiguous) return local;
      return expandFirst ? findOptionInNodes(snap.elements, option) : local;
    };
    let match = searchTree(false);
    if (!match.found && !match.ambiguous && EXPANDABLE_SELECT_ROLES.has(role)) {
      const expanded = native.performAction?.(rawRef, 'AXPress');
      if (expanded?.ok) {
        await sleep(150);
        match = searchTree(true);
      }
    }
    if (match.ambiguous || !match.found) {
      throw cuaErr('os_cua_option_not_found', 'No single item with that name is in this list. Check the names in os_snapshot.');
    }
    const res = native.performAction(match.found.ref, 'AXPress');
    if (!res?.ok) throw cuaErr('os_cua_action_failed', `Select failed (${res?.axError ?? 'unsupported'}).`);
    return { applied: true, path: 'ui_automation', after: await observeAfter(win, rawRef) };
  }

  async function handleInput(action, lent = false) {
    const win = action.windowId ? resolveWindow(action.windowId) : null;
    if (win) {
      await checkAppGuard(win, action.type, lent);
      if (action.expect) {
        const b = win.window.bounds;
        if (b.x !== action.expect.x || b.y !== action.expect.y || b.w !== action.expect.w || b.h !== action.expect.h) {
          throw cuaErr('os_cua_frame_stale', 'The window moved or resized since that screenshot. Take a new os_screenshot.');
        }
      }
    } else if (action.type === 'mouse_move' || action.type === 'mouse_down' || action.type === 'mouse_up') {
      await enforceWindowlessGuard(action, lent);
    }
    const absPt = (x, y) => win ? { x: win.window.bounds.x + x, y: win.window.bounds.y + y } : { x, y };
    const rawRef = action.rid ? resolveRef(action.rid) : null;
    const meta = rawRef ? refMeta.get(rawRef) : null;
    // What the caller judged by its name must still go by that name: a page may turn "Next" into "Pay" in between.
    if (rawRef && typeof action.label === 'string') {
      const live = await readElement(rawRef);
      if (!live) throw cuaErr('os_cua_element_changed', 'That element is no longer there. Read the window again.');
      if (typeof live.title === 'string' && live.title.trim().slice(0, 120) !== action.label) throw cuaErr('os_cua_element_changed', 'That element changed its name meanwhile. Read the window again.');
    }
    const finish = async (path, extra = {}) => {
      const after = win ? await observeAfter(win, rawRef) : undefined;
      return { applied: true, path, ...extra, ...(after ? { after } : {}) };
    };

    if (action.type === 'wait') {
      const ms = Math.max(50, Math.min(20_000, Math.round((action.seconds ?? 1) * 1000)));
      await sleep(ms);
      return finish('ui_automation');
    }
    if (action.type === 'set_value') {
      if (await isPasswordRef(rawRef, meta)) throw cuaErr('os_cua_secure_field', 'The target field is a password field. Ask the user to type it.');
      const res = native.setValue(rawRef, action.text ?? '');
      if (!res?.ok) throw cuaErr('os_cua_action_failed', `setValue failed (${res?.axError ?? 'unknown'}).`);
      const live = native.readElement?.(rawRef);
      const confirmed = live && typeof live.value === 'string' ? live.value.trim() === String(action.text ?? '').trim() : undefined;
      return finish('ui_automation', confirmed !== undefined ? { confirmed } : {});
    }
    if (action.type === 'perform_action') {
      const map = { invoke: 'AXPress', toggle: 'AXPress', select: 'AXPress', context_menu: 'AXShowMenu', expand: 'AXPress', collapse: 'AXPress' };
      if (action.action === 'focus') {
        const res = await focusElement(rawRef);
        if (!res?.ok) throw cuaErr('os_cua_action_unavailable', `Element refused focus (${res?.axError ?? 'unsupported'}).`);
        return finish('ui_automation');
      }
      const axName = map[action.action] || action.action;
      const res = await actOn(rawRef, axName);
      if (!res?.ok) throw cuaErr('os_cua_action_unavailable', `Element action '${action.action}' failed (${res?.axError ?? 'unsupported'}).`);
      return finish('ui_automation');
    }
    if (action.type === 'select_text') {
      if (await isPasswordRef(rawRef, meta)) throw cuaErr('os_cua_secure_field', 'Password fields cannot be selected.');
      const el = native.readElement(rawRef);
      const fullText = el?.value ?? el?.title ?? null;
      if (typeof fullText !== 'string') throw cuaErr('os_cua_not_selectable', 'Element does not expose text for selection.');
      const prefix = action.prefix ?? '', suffix = action.suffix ?? '', needle = prefix + action.text + suffix;
      const hits = [];
      for (let pos = fullText.indexOf(needle); pos >= 0; pos = fullText.indexOf(needle, pos + Math.max(1, needle.length))) hits.push(pos);
      if (!hits.length) throw cuaErr('os_cua_not_selectable', 'The requested text was not found in this element.');
      if (hits.length > 1) throw cuaErr('os_cua_not_selectable', `Text appears ${hits.length} times; provide prefix or suffix.`);
      const start = hits[0] + prefix.length;
      const len = action.text.length;
      const selStart = action.selectionType === 'cursor_after' ? start + len : start;
      const selLen = (action.selectionType === 'cursor_before' || action.selectionType === 'cursor_after') ? 0 : len;
      if (splitsUtf16SurrogatePair(fullText, selStart) || splitsUtf16SurrogatePair(fullText, selStart + selLen)) {
        throw cuaErr('os_cua_not_selectable', 'Selection boundary would split a UTF-16 surrogate pair.');
      }
      const res = native.selectText(rawRef, selStart, selLen);
      if (!res?.ok) throw cuaErr('os_cua_not_selectable', `selectText failed (${res?.axError ?? 'unsupported'}).`);
      return finish('ui_automation');
    }
    if (action.type === 'select') {
      return await handleSelect(win, rawRef, meta, action.option);
    }
    if (action.type === 'click' || action.type === 'double_click') {
      const button = action.type === 'double_click' ? 'left' : (action.button || 'left');
      const clicks = action.type === 'double_click' ? 2 : (action.count || 1);
      const mods = toModChord(action.modifiers);
      if (rawRef && button === 'left' && clicks === 1 && !mods && action.strategy !== 'event' && (!win || !CHROMIUM.has(win.stem))) {
        const axRes = await actOn(rawRef, 'AXPress');
        if (axRes?.ok) return finish('ui_automation');
        if (action.strategy === 'a11y') throw cuaErr('os_cua_action_unavailable', `UIA AXPress failed (${axRes?.axError ?? 'unavailable'}).`);
      }
      if (action.strategy === 'a11y') throw cuaErr('os_cua_action_unavailable', 'UI Automation offers no way to perform that pointer click.');
      if (win) await ensureWindowFocused(win);
      const pt = absPt(action.x, action.y);
      const ok = native.clickAtPoint(pt.x, pt.y, button, clicks, mods, win ? win.pid : 0, win ? Number(win.window.id) : 0);
      if (!ok) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic click (UIPI or background window restriction).');
      return finish('input');
    }
    // All remaining actions require synthetic input and must refuse strategy === 'a11y'.
    if (action.strategy === 'a11y') {
      throw cuaErr('os_cua_action_unavailable', `UI Automation offers no way to perform '${action.type}' without synthetic input. Use strategy auto or event.`);
    }
    if (action.type === 'mouse_move') {
      if (win) await ensureWindowFocused(win);
      const pt = absPt(action.x, action.y);
      withHeldModifiers(action.modifiers, () => {
        if (!native.moveTo(pt.x, pt.y)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic cursor movement.');
      });
      return finish('input');
    }
    if (action.type === 'mouse_down') {
      if (win) await ensureWindowFocused(win);
      if (action.x !== undefined && action.y !== undefined) {
        const pt = absPt(action.x, action.y);
        if (!native.moveTo(pt.x, pt.y)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic cursor movement.');
      }
      withHeldModifiers(action.modifiers, () => {
        if (!native.mouseDown(action.button || 'left')) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic mouse_down.');
      });
      return finish('input');
    }
    if (action.type === 'mouse_up') {
      if (win) await ensureWindowFocused(win);
      if (action.x !== undefined && action.y !== undefined) {
        const pt = absPt(action.x, action.y);
        if (!native.moveTo(pt.x, pt.y)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic cursor movement.');
      }
      withHeldModifiers(action.modifiers, () => {
        if (!native.mouseUp(action.button || 'left')) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic mouse_up.');
      });
      return finish('input');
    }
    if (action.type === 'scroll') {
      if (win) await ensureWindowFocused(win);
      const pt = absPt(action.x, action.y);
      const dir = action.direction || (action.deltaY < 0 ? 'up' : action.deltaY > 0 ? 'down' : action.deltaX < 0 ? 'left' : 'right');
      const amt = action.pages ? Math.max(1, Math.min(20, Math.round(action.pages * 5))) : Math.max(1, Math.min(20, Math.round(Math.abs(action.deltaY || action.deltaX || 120) / 40)));
      if (!native.moveTo(pt.x, pt.y)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic cursor movement.');
      if (!native.scrollAt(pt.x, pt.y, amt, dir)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic scroll.');
      return finish('input');
    }
    if (action.type === 'drag') {
      if (win) await ensureWindowFocused(win);
      const from = absPt(action.x, action.y), to = absPt(action.toX, action.toY);
      const mods = toModChord(action.modifiers);
      const ok = mods ? native.drag(from.x, from.y, to.x, to.y, 'left', mods) : native.drag(from.x, from.y, to.x, to.y, 'left');
      if (!ok) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic drag.');
      return finish('input');
    }
    if (action.type === 'key') {
      const sensitiveKey = isCharacterKey(action.key, action.modifiers) || isPasteShortcut(action.key, action.modifiers);
      if (sensitiveKey && await isPasswordRef(rawRef, meta)) {
        throw cuaErr('os_cua_secure_field', 'The target field is a password field. Ask the user to type it.');
      }
      if (win) await ensureWindowFocused(win);
      if (rawRef) {
        const foc = await focusElement(rawRef);
        if (!foc?.ok) throw cuaErr('os_cua_element_unfocusable', 'That element cannot take keyboard focus. Click it, then send this without a ref.');
        await sleep(60);
      }
      if (sensitiveKey) await refuseSecureFocus(win);
      const chord = toKeyChord(action.key, action.modifiers);
      if (action.holdSeconds) {
        const ok = await native.holdKeyGlobalAsync(chord, Math.round(action.holdSeconds * 1000), 'xueness');
        if (!ok) throw cuaErr('os_cua_input_blocked', 'Windows blocked key hold.');
        return finish('input');
      }
      const times = Math.max(1, Math.min(50, action.repeat || 1));
      for (let i = 0; i < times; i += 1) {
        if (i > 0 && win && !isWindowFocused(win)) {
          throw cuaErr('os_cua_typing_interrupted', `The target window lost focus after ${i} of ${times} key presses.`);
        }
        if (!native.pressKeyGlobal(chord)) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic key press.');
      }
      return finish('input');
    }
    if (action.type === 'text') {
      if (await isPasswordRef(rawRef, meta)) throw cuaErr('os_cua_secure_field', 'The target field is a password field.');
      if (win) await ensureWindowFocused(win);
      if (rawRef) {
        const foc = await focusElement(rawRef);
        if (!foc?.ok) throw cuaErr('os_cua_element_unfocusable', 'That element cannot take keyboard focus. Click it, then type without a ref.');
        await sleep(60);
      }
      await refuseSecureFocus(win);
      if (!native.typeTextGlobal(action.text ?? '')) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic typing.');
      return finish('input');
    }
    if (action.type === 'paste') {
      if (await isPasswordRef(rawRef, meta)) throw cuaErr('os_cua_secure_field', 'The target field is a password field.');
      if (win) await ensureWindowFocused(win);
      if (rawRef) {
        const foc = await focusElement(rawRef);
        if (!foc?.ok) throw cuaErr('os_cua_element_unfocusable', 'That element cannot take keyboard focus. Click it, then paste without a ref.');
        await sleep(60);
      }
      await refuseSecureFocus(win);
      const text = String(action.text ?? '');
      const fmt = action.format || 'text';
      const cfHtml = fmt === 'html' ? buildCfHtml(text) : fmt === 'md' ? buildCfHtml(markdownToHtml(text)) : null;
      if (borrowClipboard) {
        try {
          await borrowClipboard(text, cfHtml, async () => {
            if (!native.pressKeyGlobal('ctrl+v')) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic Ctrl+V paste.');
            await sleep(150);
          });
        } catch (err) {
          if (err?.code) throw err;
          throw cuaErr('os_cua_input_blocked', fmt === 'text' ? 'Clipboard paste failed.' : `Formatted (${fmt}) clipboard write failed.`);
        }
        return finish('input');
      }
      const prev = await native.readClipboardTextAsync().catch(() => null);
      try {
        if (cfHtml !== null) {
          try {
            await writeHtmlClipboard(text, cfHtml);
          } catch {
            throw cuaErr('os_cua_input_blocked', `Formatted (${fmt}) clipboard write failed.`);
          }
        } else {
          const wr = await native.writeClipboardTextAsync(text);
          if (!wr?.ok) throw cuaErr('os_cua_input_blocked', 'Clipboard write failed.');
        }
        if (!native.pressKeyGlobal('ctrl+v')) throw cuaErr('os_cua_input_blocked', 'Windows blocked synthetic Ctrl+V paste.');
        await sleep(150);
      } finally {
        if (prev?.ok && typeof prev.html === 'string' && prev.html.length > 0) {
          await writeHtmlClipboard(typeof prev.text === 'string' ? prev.text : '', prev.html).catch(() => {});
        } else if (prev?.ok && typeof prev.text === 'string' && prev.text.length > 0) {
          await native.writeClipboardTextAsync(prev.text).catch(() => {});
        }
      }
      return finish('input');
    }
    throw cuaErr('os_cua_invalid_request', `Unsupported action type: ${action.type}`);
  }

  async function dispatch(req) {
    switch (req.command) {
      case 'access': return {
        ready: true, platform: 'win32', backend: 'zcode-ax-native',
        accessibility: 'granted',
        screenRecording: native.isScreenCaptureSupported?.() ? 'granted' : 'denied',
        interactiveDesktop: native.isInteractiveSession?.() === true,
        elevated: isSelfElevated(),
        dpiAwareness: native.dpiAwarenessInfo?.() ?? null,
        displays: listDisplays(),
        cursor: normPoint(native.cursorPoint?.()),
      };
      case 'displays': return listDisplays();
      case 'cursor': { const pt = normPoint(native.cursorPoint?.()); if (!pt) throw cuaErr('os_cua_unavailable', 'Cursor position unavailable.'); return pt; }
      case 'clipboard_read': {
        const res = await native.readClipboardTextAsync();
        if (!res?.ok) throw cuaErr('os_cua_unavailable', `Clipboard unavailable (${res?.error ?? 'error'}).`);
        return { text: res.text ?? '' };
      }
      case 'clipboard_write': {
        const res = await native.writeClipboardTextAsync(req.text ?? '');
        if (!res?.ok) throw cuaErr('os_cua_unavailable', `Clipboard write failed (${res?.error ?? 'error'}).`);
        return { ok: true, characters: String(req.text ?? '').length };
      }
      case 'windows': {
        guard?.warm();
        const rows = enumerateWindows({ app: req.app, includeMinimized: req.includeMinimized === true });
        return req.exe === true ? rows.map((row) => ({ ...row, exe: windowCache.get(row.id)?.stem ?? '' })) : rows;
      }
      case 'running_apps': {
        const out = [];
        for (const a of native.listApplications?.() ?? []) {
          let count = 0;
          try { count = (native.listWindows?.(a.pid) ?? []).length; } catch { count = 0; }
          out.push({ pid: a.pid, name: a.name || appStem(a), active: Boolean(a.active), windowCount: count });
        }
        return out.slice(0, MAX_WINDOWS);
      }
      case 'apps': return await handleStartApps();
      case 'open_app': return await handleOpenApp(req.name, req.reuse === true);
      case 'snapshot': {
        const win = resolveWindow(req.windowId);
        if (native.isTargetElevated?.(win.pid)) throw cuaErr('os_cua_input_blocked', 'Elevated window cannot be inspected via UIA.');
        guard?.warm();
        // For the one that works windows for the person: all that can be seen, and nothing that cannot.
        const seen = req.boxes === true ? await guard?.sight?.(win.window.id, win.window.bounds, Math.min(MAX_LENT_NODES, Math.max(1, Number(req.maxNodes) || MAX_NODES))) : null;
        if (seen && seen.nodes.some((node) => INTERACTIVE_ROLES.has(node.role) && node.role !== 'Window')) {
          enumerateWindows();
          const dialog = seen.dialog && seen.dialog !== win.window.id ? windowCache.get(seen.dialog)?.window : null;
          return { window: { ...win.window, exe: win.stem }, nodes: snapshotOfSight(seen, win), truncated: seen.truncated, ...(dialog ? { dialog } : {}) };
        }
        const snap = native.captureApp(win.pid, Number(win.window.id));
        if (snap && guard) await guard.mark(win.window.id, editableFields(snap.elements));
        if (!snap) throw cuaErr('os_cua_window_changed', 'UI Automation returned no tree for this window.');
        const { nodes, truncated } = flattenSnapshot(snap.elements, win, req.filter || 'all', { boxes: req.boxes === true, limit: Math.min(MAX_LENT_NODES, Math.max(1, Number(req.maxNodes) || MAX_NODES)) });
        return { window: req.boxes === true ? { ...win.window, exe: win.stem } : win.window, nodes, truncated };
      }
      case 'screenshot': return await handleScreenshot(req);
      case 'input': return await handleInput(req.action, req.browsers === true);
      default: throw cuaErr('os_cua_invalid_request', `Unknown command: ${req.command}`);
    }
  }

  return { dispatch, enumerateWindows, resolveWindow, windowCache, refMeta, bootNonce };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  // Node resolves links for modules, not for the command line: compare the real files.
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  const entry = real(process.argv[1]);
  const self = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
}

if (isMainModule()) {
  process.stdin.on('error', () => { process.exit(0); });
  process.stdout.on('error', () => { process.exit(0); });
  const native = require('./ax_native.node');
  // Probe interactive session readiness cleanly before advertising {"ready":true}.
  if (native.isInteractiveSession?.() !== true || native.probeAccessibility?.() === false || !Array.isArray(native.listApplications?.())) {
    process.stdout.write(JSON.stringify({ ready: false, reason: 'non_interactive_desktop', detail: native.startupError?.() || 'ax_native inactive' }) + '\n');
    process.exit(0);
  }
  native.dpiAwarenessInfo?.();
  const guard = createGuard();
  process.once('exit', () => guard.stop());
  const worker = createAxWorker(native, { guard });
  process.stdout.write(JSON.stringify({ ready: true }) + '\n');

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('error', () => { process.exit(0); });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const req = JSON.parse(line);
      const value = await worker.dispatch(req);
      process.stdout.write(JSON.stringify({ ok: true, value }) + '\n');
    } catch (err) {
      const code = typeof err?.code === 'string' ? err.code : 'os_cua_helper_failed';
      const message = err instanceof Error ? err.message : String(err);
      process.stdout.write(JSON.stringify({ ok: false, code, message }) + '\n');
    }
  }
}
