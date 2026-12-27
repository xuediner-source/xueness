/**
 * The right mouse button, once for the whole page. What lies under the mouse says what can be done with it: every element
 * between the click and the page may carry a mark, and each mark adds a group, the innermost first.
 *
 *   data-menu="file" data-menu-value="src/a.ts"   a kind somebody has registered a source for (`menuSource`)
 *   data-menu-mirror=".xn-zc-actions"             the buttons in there, by their own names: nothing is written twice
 *   data-menu-whole                               one thing for the person, although a text field works inside (a terminal)
 *
 * Selected text, links and pictures need no mark. With Shift, or where nothing applies, the browser's own menu appears.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardPaste, Copy, Download, ExternalLink, Image, Link2, Maximize2, Scissors, TextSelect, Undo2 } from 'lucide-react';
import { t as tr } from '../i18n';
import { copyPicture, openPicture, savePicture, writeClipboard } from './pictures';
import './context-menu.css';

export type MenuItem = { label: string; hint?: string; icon?: React.ReactNode | SVGElement; danger?: boolean; disabled?: boolean; run: () => unknown };
export type MenuGroup = { title?: string; items: MenuItem[] };
export type MenuSource = (value: string, element: HTMLElement) => MenuGroup | null;

const sources = new Map<string, MenuSource>();
/** Says what can be done with elements marked `data-menu="kind"`. The answer takes it back. */
export function menuSource(kind: string, source: MenuSource): () => void {
  sources.set(kind, source);
  return () => { if (sources.get(kind) === source) sources.delete(kind); };
}

type EditBridge = { run(command: string): Promise<boolean> };
export const editBridge = (): EditBridge | undefined => (globalThis as { xuenessDesktopEdit?: EditBridge }).xuenessDesktopEdit;
const MODIFIER = typeof navigator !== 'undefined' && /mac/iu.test(navigator.platform ?? '') ? '⌘' : 'Ctrl+';

const editable = (element: HTMLElement): HTMLElement | null => {
  const field = element.closest<HTMLElement>('textarea, input, [contenteditable=""], [contenteditable=true]');
  return field?.closest('[data-menu-whole]') || field instanceof HTMLInputElement && !/^(?:text|search|url|email|tel|password|number|)$/u.test(field.type) ? null : field;
};
/** Text fields: the browser has a full menu for them, the desktop window has none. */
function fieldGroup(field: HTMLElement, bridge: EditBridge): MenuGroup {
  const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
  const marked = input ? (input.selectionStart ?? 0) !== (input.selectionEnd ?? 0) : !window.getSelection()?.isCollapsed, locked = input ? input.readOnly || input.disabled : false, filled = input ? input.value.length > 0 : (field.textContent ?? '').length > 0;
  const command = (label: string, name: string, key: string, icon: React.ReactNode, disabled: boolean): MenuItem => ({ label, icon, hint: MODIFIER + key, disabled, run: () => { field.focus({ preventScroll: true }); return bridge.run(name); } });
  return { items: [command(tr('撤销'), 'undo', 'Z', <Undo2 size={14} />, locked), command(tr('剪切'), 'cut', 'X', <Scissors size={14} />, locked || !marked), command(tr('复制'), 'copy', 'C', <Copy size={14} />, !marked), command(tr('粘贴'), 'paste', 'V', <ClipboardPaste size={14} />, locked), command(tr('全选'), 'selectAll', 'A', <TextSelect size={14} />, !filled)] };
}

function selectionGroup(target: HTMLElement): MenuGroup | null {
  const selection = window.getSelection(), text = selection && !selection.isCollapsed ? selection.toString() : '';
  if (!text.trim() || !selection!.containsNode(target, true)) return null;
  // The bar above the selection knows more; it is there already, so its buttons are taken over.
  const bar = document.querySelector<HTMLElement>('[data-conversation-selection-tooltip]');
  return { items: [{ label: tr('复制'), icon: <Copy size={14} />, hint: `${MODIFIER}C`, run: () => writeClipboard(text) }, ...bar ? mirrored(bar, 'button') : []] };
}

/** The buttons of a bar, as entries: the name a screen reader hears, the same picture, the same click. A thumb up is for a passing hand, not for a menu. */
export function mirrored(root: HTMLElement, selector: string): MenuItem[] {
  return [...root.querySelectorAll<HTMLButtonElement>(selector)].filter(button => !button.closest('[aria-hidden=true]') && button.tagName === 'BUTTON' && !button.dataset.feedback).map(button => ({
    label: (button.dataset.menuLabel || button.getAttribute('aria-label') || button.textContent || button.title).trim(), icon: button.querySelector('svg') ?? undefined, disabled: button.disabled,
    run: () => button.click(),
  })).filter(item => item.label);
}

function linkGroup(link: HTMLAnchorElement): MenuGroup | null {
  if (!/^(?:https?|mailto):/iu.test(link.href) || link.origin === window.location.origin) return null;
  return { items: [{ label: tr('打开链接'), icon: <ExternalLink size={14} />, run: () => link.click() }, { label: tr('复制链接'), icon: <Link2 size={14} />, run: () => writeClipboard(link.href) }] };
}
function pictureGroup(picture: HTMLImageElement): MenuGroup | null {
  if (!picture.complete || picture.naturalWidth < 32 || picture.closest('[aria-hidden=true]')) return null;
  return { items: [...picture.closest('[data-picture-viewer]') ? [] : [{ label: tr('查看大图'), icon: <Maximize2 size={14} />, run: () => openPicture(picture) }], { label: tr('复制图片'), icon: <Image size={14} />, run: () => copyPicture(picture) }, { label: tr('图片另存为…'), icon: <Download size={14} />, run: () => savePicture(picture) }] };
}

/** Everything that applies at this place; the innermost first, each entry only once. */
export function menuAt(target: HTMLElement): MenuGroup[] {
  const field = editable(target), bridge = editBridge(), groups: MenuGroup[] = [];
  if (field) return bridge ? [fieldGroup(field, bridge)] : [];
  const add = (group: MenuGroup | null): void => { if (group?.items.length) groups.push(group); };
  add(selectionGroup(target));
  for (let element: HTMLElement | null = target; element && element !== document.body; element = element.parentElement) {
    if (element instanceof HTMLAnchorElement) add(linkGroup(element));
    if (element instanceof HTMLImageElement) add(pictureGroup(element));
    const { menu, menuValue = '', menuMirror } = element.dataset;
    if (menu) add(sources.get(menu)?.(menuValue, element) ?? null);
    if (menuMirror) add({ items: mirrored(element, menuMirror.split(',').map(part => `${part.trim()} button`).join(', ')) });
  }
  const seen = new Set<string>();
  return groups.map(group => ({ ...group, items: group.items.filter(item => !seen.has(item.label) && seen.add(item.label)) })).filter(group => group.items.length);
}

type Shown = { groups: MenuGroup[]; x: number; y: number; from: HTMLElement | null; keyboard: boolean };
const ROWS = '[role=menuitem]:not([aria-disabled=true])';

function Picture({ icon }: { icon: MenuItem['icon'] }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { if (icon instanceof SVGElement) { const copy = icon.cloneNode(true) as SVGElement; copy.removeAttribute('class'); copy.setAttribute('width', '14'); copy.setAttribute('height', '14'); box.current?.replaceChildren(copy); } }, [icon]);
  return <span ref={box} className="xn-menu__icon" aria-hidden="true">{icon instanceof SVGElement ? null : icon as React.ReactNode}</span>;
}

/** Listens on the page and draws the menu. Mounted once. */
export function ContextMenuHost() {
  const [shown, setShown] = useState<Shown | null>(null), [at, setAt] = useState<{ left: number; top: number } | null>(null), [problem, setProblem] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = (event: MouseEvent): void => {
      // A menu of a plugin or a list has answered already; Shift asks for the browser's.
      if (event.defaultPrevented || event.shiftKey || !(event.target instanceof Element)) return;
      const target = event.target instanceof HTMLElement ? event.target : event.target.closest<HTMLElement>('*:not(svg):not(svg *)');
      if (!target || target.closest('.xn-menu')) { if (target) event.preventDefault(); return; }
      const groups = menuAt(target);
      if (!groups.length) { setShown(null); return; }
      event.preventDefault();
      // The menu key and Shift+F10 are no button of the mouse; on a Mac, Ctrl with the left button is.
      const keyboard = event.button !== 2 && !event.ctrlKey, rect = target.getBoundingClientRect();
      setAt(null); setProblem('');
      setShown({ groups, x: keyboard ? rect.left + 8 : event.clientX, y: keyboard ? rect.bottom : event.clientY, from: document.activeElement instanceof HTMLElement ? document.activeElement : null, keyboard });
    };
    document.addEventListener('contextmenu', open);
    return () => document.removeEventListener('contextmenu', open);
  }, []);
  useLayoutEffect(() => {
    const menu = box.current;
    if (!shown || !menu) return;
    const { width, height } = menu.getBoundingClientRect(), room = { w: window.innerWidth - 6, h: window.innerHeight - 6 };
    setAt({ left: Math.max(6, shown.x + width > room.w ? shown.x - width : shown.x), top: Math.max(6, shown.y + height > room.h ? Math.min(shown.y - height, room.h - height) < 6 ? room.h - height : shown.y - height : shown.y) });
  }, [shown]);
  // Only once it has its place: before that it is hidden, and nothing hidden takes the focus.
  useLayoutEffect(() => { if (at && shown?.keyboard) box.current?.querySelector<HTMLElement>(ROWS)?.focus({ preventScroll: true }); }, [at, shown]);
  useEffect(() => {
    if (!shown) return;
    const close = (): void => setShown(null), rows = (): HTMLElement[] => [...box.current?.querySelectorAll<HTMLElement>(ROWS) ?? []];
    const outside = (event: Event): void => { if (!box.current?.contains(event.target as Node)) close(); };
    // The focus stays where it was, so a selection in a field keeps its colour; the keys come here first.
    const key = (event: KeyboardEvent): void => {
      const list = rows(), now = list.indexOf(document.activeElement as HTMLElement), move = (to: number): void => list[(to + list.length) % list.length]?.focus({ preventScroll: true });
      if (event.key === 'Escape' || event.key === 'Tab') { close(); if (now >= 0) shown.from?.focus({ preventScroll: true }); }
      else if (event.key === 'ArrowDown') move(now + 1); else if (event.key === 'ArrowUp') move(now < 0 ? list.length - 1 : now - 1);
      else if (event.key === 'Home') move(0); else if (event.key === 'End') move(list.length - 1);
      else if ((event.key === 'Enter' || event.key === ' ') && now >= 0) list[now]!.click();
      else if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return;
      else { close(); return; }
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener('pointerdown', outside, true); document.addEventListener('wheel', outside, { capture: true, passive: true }); document.addEventListener('keydown', key, true);
    window.addEventListener('blur', close); window.addEventListener('resize', close);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('wheel', outside, true); document.removeEventListener('keydown', key, true); window.removeEventListener('blur', close); window.removeEventListener('resize', close); };
  }, [shown]);
  useEffect(() => { if (!problem) return; const timer = setTimeout(() => setProblem(''), 5000); return () => clearTimeout(timer); }, [problem]);
  const choose = (item: MenuItem): void => {
    if (item.disabled) return;
    setShown(null);
    void Promise.resolve().then(() => item.run()).catch((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  };
  return createPortal(<>
    {shown && <div ref={box} className="xn-menu" role="menu" aria-label={tr('可以做的事')} data-testid="context-menu" style={at ?? { left: 0, top: 0, visibility: 'hidden' }} onMouseDown={event => event.preventDefault()} onContextMenu={event => event.preventDefault()}>
      {shown.groups.map((group, index) => <div key={index} role="group" aria-label={group.title} className="xn-menu__group">
        {group.title && <p className="xn-menu__title" title={group.title}>{group.title}</p>}
        {group.items.map(item => <div key={item.label} role="menuitem" tabIndex={-1} className="xn-menu__item" aria-disabled={item.disabled || undefined} data-danger={item.danger || undefined} onClick={() => choose(item)}>
          <Picture icon={item.icon} /><span>{item.label}</span>{item.hint && <kbd>{item.hint}</kbd>}
        </div>)}
      </div>)}
    </div>}
    {problem && <p className="xn-menu-problem" role="alert">{problem}</p>}
  </>, document.body);
}
