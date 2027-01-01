/**
 * The parts round the page: the mark of a tab the model works in, the address with what goes on at its end, the line under it
 * and the page one starts from. One place says each thing once; the page gets the room.
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowRight, ArrowUpRight, Globe, Lock } from 'lucide-react';
import { t as tr } from '../../i18n';
import { normalizeAddress } from './browserPaneModel';

/** What the model does in the page, by the name the desktop gives the step (desktop/src/iab-actions.cjs). */
export function stepText(step: string | undefined): string {
  switch (step) {
    case 'navigate': return tr('模型正在打开网页');
    case 'back': case 'forward': case 'reload': return tr('模型正在换页');
    case 'click': return tr('模型正在点击');
    case 'hover': return tr('模型正在指着一处');
    case 'scroll': return tr('模型正在滚动');
    case 'drag': return tr('模型正在拖动');
    case 'fill': case 'type': case 'fill_form': return tr('模型正在输入');
    case 'select': return tr('模型正在选择');
    case 'press': return tr('模型正在按键');
    case 'dialog': return tr('模型正在回答弹窗');
    case 'upload': return tr('模型正在放文件');
    case 'wait': return tr('模型在等网页');
    default: return tr('模型正在操作');
  }
}

/** True while `on`, and a moment longer: between two steps the model thinks, and the sign should not blink. */
export function useLinger(on: boolean, ms = 2600): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) { setHeld(true); return; }
    const timer = window.setTimeout(() => setHeld(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on || held;
}

/** An atom for what belongs to the model; its electron runs while the model works. */
export function ModelMark({ working = false, size = 15 }: { working?: boolean; size?: number }) {
  return <svg className="xn-browser-mark" data-working={working || undefined} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <g transform="rotate(-24 10 10)"><ellipse cx="10" cy="10" rx="8.6" ry="3.7" /><circle className="xn-browser-mark__electron" r="1.9" /></g>
    <circle className="xn-browser-mark__core" cx="10" cy="10" r="1.7" />
  </svg>;
}

/** The address as it is read: whose page it is stands out, the rest steps back. */
function ShownAddress({ url }: { url: string }) {
  let host = url, rest = '';
  try { const parsed = new URL(url); host = parsed.host || url; rest = parsed.host ? `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}` : ''; } catch { /* shown as it is */ }
  return <span className="xn-browser-address__shown" aria-hidden="true"><b>{host}</b>{rest}</span>;
}

export function AddressBar({ inputRef, value, liveUrl, editing, disabled, invalid, placeholder, onEditing, onChange, onReset, onSubmit, children }: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  liveUrl: string;
  editing: boolean;
  disabled: boolean;
  invalid: boolean;
  placeholder: string;
  onEditing(editing: boolean): void;
  onChange(value: string): void;
  onReset(): void;
  onSubmit(value: string): void;
  /** What goes on in the page now. */
  children?: ReactNode;
}) {
  const keys = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Escape') { onReset(); event.currentTarget.blur(); } };
  return <form className="xn-browser-address" data-invalid={invalid || undefined} data-editing={editing || undefined} onSubmit={event => { event.preventDefault(); onSubmit(value); }}>
    <span className="xn-browser-address__scheme" aria-hidden="true">{liveUrl.startsWith('https://') ? <Lock size={12} /> : <Globe size={13} />}</span>
    <span className="xn-browser-address__field">
      <input ref={inputRef} value={value} maxLength={4096} spellCheck={false} autoComplete="off" disabled={disabled} aria-label={tr('网址')} title={editing ? undefined : liveUrl || undefined} placeholder={placeholder}
        onChange={event => onChange(event.target.value)} onFocus={event => { onEditing(true); event.currentTarget.select(); }} onBlur={() => onEditing(false)} onKeyDown={keys} />
      {!editing && value && <ShownAddress url={value} />}
    </span>
    {children}
  </form>;
}

/** At the end of the address: the model waits for the person, or what it does, or nothing. */
export function ModelStatus({ working, step, waiting, onOpenChat }: { working: boolean; step?: string; waiting: boolean; onOpenChat?: () => void }) {
  if (waiting) return <button type="button" className="xn-browser-now" data-kind="waiting" onClick={onOpenChat} title={tr('下一步要你批准，回到对话里决定')}>
    <span className="xn-browser-now__dot" aria-hidden="true" /><span>{tr('等你批准')}</span><ArrowUpRight size={12} aria-hidden="true" />
  </button>;
  if (!working) return null;
  return <span className="xn-browser-now" data-kind="working" role="status"><ModelMark working size={14} /><span>{stepText(step)}</span></span>;
}

/** Before the first page: an address to type, or a word to the model. */
export function BrowserStart({ allowLocalhost = false, onOpen, action, hint, waiting = false, onOpenChat }: {
  allowLocalhost?: boolean; onOpen?(url: string): void; action?: ReactNode; hint?: string; waiting?: boolean; onOpenChat?: () => void;
}) {
  const [value, setValue] = useState(''), [error, setError] = useState('');
  return <div className="xn-browser-start" data-testid="browser-start">
    <svg className="xn-browser-start__atom" viewBox="0 0 120 120" aria-hidden="true">
      {[-24, 36, 96].map(turn => <ellipse key={turn} cx="60" cy="60" rx="54" ry="20" transform={`rotate(${turn} 60 60)`} />)}
      <circle className="xn-browser-start__electron" r="3.2" /><text x="60" y="68" textAnchor="middle">ψ</text>
    </svg>
    <h2>{waiting ? tr('模型想打开一个网页') : tr('想看哪个网页？')}</h2>
    {waiting && <ModelStatus working={false} waiting onOpenChat={onOpenChat} />}
    {onOpen && !waiting && <form onSubmit={event => { event.preventDefault(); const next = normalizeAddress(value, allowLocalhost); if ('error' in next) setError(next.error); else onOpen(next.url); }}>
      <Globe size={15} aria-hidden="true" />
      <input autoFocus value={value} maxLength={4096} spellCheck={false} autoComplete="off" aria-label={tr('网址')} aria-invalid={error ? true : undefined} placeholder={allowLocalhost ? tr('输入 HTTPS 或 localhost 网址') : tr('输入 HTTPS 网址，例如 example.com')}
        onChange={event => { setValue(event.target.value); setError(''); }} />
      <button type="submit" disabled={!value.trim()} aria-label={tr('打开')} title={tr('打开')}><ArrowRight size={15} /></button>
    </form>}
    {error && <p className="xn-browser-start__error" role="alert">{error}</p>}
    <p>{waiting ? tr('在对话里批准以后，网页会出现在这里。') : hint ?? tr('也可以直接叫模型去上网，它打开的网页会出现在这里。')}</p>
    {action}
  </div>;
}
