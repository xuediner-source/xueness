/** The right mouse button in a terminal: what is marked can be taken out, and text can be put in. */
import { ClipboardPaste, Copy, Eraser, TextSelect } from 'lucide-react';
import { t as tr } from '../../i18n';
import { editBridge, menuSource } from '../../ui/contextMenu';
import { writeClipboard } from '../../ui/pictures';

type Screen = { getSelection(): string; selectAll(): void; clear(): void; focus(): void; paste(text: string): void };
const screens = new WeakMap<HTMLElement, Screen>();
let offered = false;

async function pasteInto(screen: Screen): Promise<void> {
  screen.focus();
  // The desktop window pastes like the keyboard does; a browser may ask first whether the page can read the clipboard.
  const bridge = editBridge();
  if (bridge) { await bridge.run('paste'); return; }
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { throw new Error(tr('浏览器没有允许读取剪贴板，请按 Ctrl+V 粘贴。')); }
  if (text) screen.paste(text);
}

export function offerTerminalMenu(element: HTMLElement, screen: Screen): void {
  element.dataset.menu = 'terminal'; element.dataset.menuWhole = '';
  screens.set(element, screen);
  if (offered) return;
  offered = true;
  menuSource('terminal', (_value, at) => {
    const target = screens.get(at);
    return target ? { items: [
      { label: tr('复制'), icon: <Copy size={14} />, disabled: !target.getSelection(), run: async () => { await writeClipboard(target.getSelection()); target.focus(); } },
      { label: tr('粘贴'), icon: <ClipboardPaste size={14} />, run: () => pasteInto(target) },
      { label: tr('全选'), icon: <TextSelect size={14} />, run: () => target.selectAll() },
      { label: tr('清空屏幕'), icon: <Eraser size={14} />, run: () => { target.clear(); target.focus(); } },
    ] } : null;
  });
}
