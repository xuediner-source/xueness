/**
 * Numbers and arrows for the approval card while the focus is still in the message box.
 *
 * The card says "arrows or numbers, Enter confirms", but the person usually sits in the message box. In an empty box these
 * keys go to the card of the same conversation. Whoever meant to write after all just goes on typing: the next character
 * returns to the box together with what was typed before, so a sentence that starts with a number never confirms anything.
 */
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';

const BOX = '.xn-composer textarea, .xn-composer [contenteditable="true"]';

/** The empty message box of the card's own conversation this key was pressed in, else null. */
export function emptyMessageBox(event: KeyboardEvent, card: HTMLElement | null): HTMLElement | null {
  if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || isImeComposingEvent(event)) return null;
  const target = event.target as HTMLElement | null, box = typeof target?.closest === 'function' ? target.closest<HTMLElement>(BOX) : null;
  if (!card || !box) return null;
  const text = 'value' in box ? String((box as HTMLTextAreaElement).value) : box.textContent ?? '';
  if (text.replace(/\u200B/gu, '').trim()) return null;
  // In a split view every pane has a card and a box of its own.
  let around = card.parentElement;
  while (around && !around.querySelector('.xn-composer')) around = around.parentElement;
  return around?.contains(box) ? box : null;
}

/** Where a key leads among the choices, or null when it is not for them. `current` is -1 when none is selected. */
export function approvalChoiceFor<T extends { id: string; disabled?: boolean }>(key: string, choices: readonly T[], selected: string): T | null {
  const enabled = choices.filter(choice => !choice.disabled), current = enabled.findIndex(choice => choice.id === selected);
  const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 0;
  if (step) return enabled.length ? enabled[(current + step + enabled.length) % enabled.length]! : null;
  const numbered = /^[1-9]$/u.test(key) ? choices[Number(key) - 1] : undefined;
  return numbered && !numbered.disabled ? numbered : null;
}

/** Puts typed text into the message box as if it had been typed there. */
export function typeInto(box: HTMLElement, text: string): void {
  if (!box.isConnected) return;
  box.focus();
  if (!text) return;
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
  if (!('value' in box)) return;
  const field = box as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, field.value + text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
