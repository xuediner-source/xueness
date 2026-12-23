/**
 * Undo and redo for what happens to tasks in the sidebar: archiving, pinning,
 * renaming and sorting into groups. Each action says how to take itself back;
 * a note offers it right away, and Ctrl+Z works while no text is being edited.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Redo2, Undo2, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { isImeComposingEvent, popupShown } from "../../xuenessShortcutDisplay";
import "./list-undo.css";

export type UndoableAction = {
  /** What was done, in the past tense: 已归档「报表」. */
  done: string;
  /** Both resolve to false when they did not go through; the action then leaves the history. */
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
};
type Note = { text: string; offer: "undo" | "redo" | null; key: number };

const KEEP = 20, SHOW_MS = 8000;
const EDITING = "input, textarea, select, [contenteditable='true'], .xterm, [role='textbox'], [role='combobox']";

export function useListUndo(enabled: boolean) {
  const past = useRef<UndoableAction[]>([]), future = useRef<UndoableAction[]>([]);
  const working = useRef(false), count = useRef(0);
  const [note, setNote] = useState<Note | null>(null);
  const show = useCallback((text: string, offer: Note["offer"]) => setNote({ text, offer, key: ++count.current }), []);

  const record = useCallback((action: UndoableAction) => {
    past.current = [...past.current.slice(1 - KEEP), action];
    future.current = [];
    show(action.done, "undo");
  }, [show]);

  const step = useCallback(async (direction: "undo" | "redo") => {
    if (working.current) return;
    const from = direction === "undo" ? past : future, to = direction === "undo" ? future : past;
    const action = from.current.at(-1);
    if (!action) return;
    working.current = true;
    try {
      from.current = from.current.slice(0, -1);
      if (!await action[direction]()) { show(direction === "undo" ? tr("没能撤销，任务可能已经被改动或删除。") : tr("没能重做，任务可能已经被改动或删除。"), null); return; }
      to.current = [...to.current, action];
      if (direction === "undo") show(tf("已撤销：{0}", [action.done]), "redo"); else show(action.done, "undo");
    } finally { working.current = false; }
  }, [show]);

  useEffect(() => {
    if (!enabled) { past.current = []; future.current = []; setNote(null); return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented || isImeComposingEvent(event)) return;
      const key = event.key.toLowerCase(), direction = key === "z" ? event.shiftKey ? "redo" : "undo" : key === "y" && !event.shiftKey ? "redo" : null;
      if (!direction || !(direction === "undo" ? past : future).current.length) return;
      // In a text field the keys belong to the text, and a dialog has its own business first.
      if ((event.target instanceof Element && event.target.closest(EDITING)) || popupShown("[aria-modal='true'], [role='menu']")) return;
      event.preventDefault();
      void step(direction);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, step]);

  return useMemo(() => ({ record, step, note, dismiss: () => setNote(null) }), [record, step, note]);
}

export type ListUndo = ReturnType<typeof useListUndo>;

/** The note after an action. It waits while the pointer or the focus is on it. */
export function ListUndoNote({ history }: { history: ListUndo }): React.JSX.Element | null {
  const { note, dismiss, step } = history;
  const [held, setHeld] = useState(false);
  useEffect(() => { setHeld(false); }, [note?.key]);
  useEffect(() => {
    if (!note || held) return;
    const timer = setTimeout(dismiss, SHOW_MS);
    return () => clearTimeout(timer);
  }, [note, held, dismiss]);
  return (
    <div className="xn-list-undo" role="status" aria-live="polite">
      {note && <div key={note.key} className="xn-list-undo__note" data-testid="list-undo-note" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
        <span title={note.text}>{note.text}</span>
        {note.offer && <button type="button" className="xn-list-undo__act" onClick={() => void step(note.offer!)}>
          {note.offer === "undo" ? <Undo2 size={13} aria-hidden="true" /> : <Redo2 size={13} aria-hidden="true" />}{note.offer === "undo" ? tr("撤销") : tr("重做")}</button>}
        <button type="button" className="xn-list-undo__close" aria-label={tr("关闭提示")} onClick={dismiss}><X size={13} aria-hidden="true" /></button>
      </div>}
    </div>
  );
}
