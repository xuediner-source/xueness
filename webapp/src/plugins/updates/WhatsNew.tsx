import React, { useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { t as tr } from "../../i18n";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import { shouldDismissModalOnEscape, useModalFocusScope } from "../shared";
import { WHATS_NEW } from "./releaseNotes";
import "./whats-new.css";

export function WhatsNewList({ onOpen }: { onOpen?: (view: WorkbenchPanel) => void }): React.JSX.Element {
  return (
    <ul className="xn-whats-new__list">
      {WHATS_NEW.items.map((item) => (
        <li key={item.title}>
          <h4>{tr(item.title)}</h4>
          <p>{tr(item.detail)}</p>
          {item.view && onOpen && <button type="button" onClick={() => onOpen(item.view!)}>{tr("去看看")}</button>}
        </li>
      ))}
    </ul>
  );
}

/** One line on the start page after an update, until it has been read or put away. */
export function WhatsNewNotice({ seen, onSeen, onOpen, canOpen }: {
  /** The id of the notes that were read or put away last. */
  seen: unknown;
  onSeen: (id: string) => void;
  onOpen: (view: WorkbenchPanel) => void;
  canOpen: (view: WorkbenchPanel) => boolean;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLElement>(null), title = useId();
  useModalFocusScope({ open, dialogRef: dialog });
  const close = () => { setOpen(false); onSeen(WHATS_NEW.id); };
  if (seen === WHATS_NEW.id) return null;
  return <>
    <p className="xn-whats-new" data-testid="whats-new-notice">
      <button type="button" onClick={() => setOpen(true)}>{tr("Xueness 更新了，看看新增了什么")}</button>
      <button type="button" className="xn-whats-new__close" aria-label={tr("不再提示")} title={tr("不再提示")} onClick={() => onSeen(WHATS_NEW.id)}><X size={13} aria-hidden="true" /></button>
    </p>
    {open && <div className="xn-whats-new__backdrop" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section ref={dialog} className="xn-whats-new__dialog" role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1}
        onKeyDown={(event) => { if (shouldDismissModalOnEscape(event)) { event.preventDefault(); event.stopPropagation(); close(); } }}>
        <header><h3 id={title}>{tr("新增了什么")}</h3><button type="button" className="xn-whats-new__close" aria-label={tr("关闭")} onClick={close}><X size={15} aria-hidden="true" /></button></header>
        <WhatsNewList onOpen={(view) => { if (!canOpen(view)) return; close(); onOpen(view); }} />
      </section>
    </div>}
  </>;
}
