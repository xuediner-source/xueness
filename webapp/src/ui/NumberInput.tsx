import React, { useState } from "react";

/**
 * A whole number typed freely. It counts as soon as it is within its range and is brought into it when the field is
 * left: correcting every key press would make it impossible to clear the field or to type past a smaller number.
 */
export function NumberInput({ value, min, max, disabled, label, onChange }: {
  value: number; min: number; max: number; disabled?: boolean; label?: string; onChange(value: number): void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const read = (text: string): number | null => { const number = Math.round(Number(text)); return !text.trim() || !Number.isFinite(number) ? null : number; };
  const leave = (): void => {
    if (draft === null) return;
    setDraft(null);
    const typed = read(draft), next = typed === null ? value : Math.max(min, Math.min(max, typed));
    if (next !== value) onChange(next);
  };
  return <input type="number" inputMode="numeric" min={min} max={max} step={1} value={draft ?? value} disabled={disabled} aria-label={label} onBlur={leave}
    onChange={(event) => {
      const typed = read(event.currentTarget.value);
      setDraft(event.currentTarget.value);
      if (typed !== null && typed !== value && typed >= min && typed <= max) onChange(typed);
    }} />;
}
