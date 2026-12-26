/** A message of the person's: a very long one shows its beginning until it is opened. */
import React from 'react';
import { t as tr, tf } from '../../i18n';
import './long-text.css';

const MANY_CHARS = 1600, MANY_LINES = 28;
export function isVeryLong(text: string): boolean {
  if (text.length > MANY_CHARS) return true;
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) if ((lines += 1) > MANY_LINES) return true;
  return false;
}
export function LongText({ text, className, long }: { text: string; className: string; long?: boolean }): React.JSX.Element {
  const veryLong = isVeryLong(text), [open, setOpen] = React.useState(false), id = React.useId();
  if (!veryLong) return <div className={className} data-long={long || undefined}>{text}</div>;
  return <div className={`${className} xn-long-text`} data-long={long || undefined} data-open={open || undefined}>
    <div id={id} className="xn-long-text__body">{text}</div>
    <button type="button" className="xn-long-text__toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      {open ? tr('收起') : tf('展开全文（{0} 字）', [Array.from(text).length])}
    </button>
  </div>;
}
