import { useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { t as tr } from '../../i18n';
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';
import './ApprovalChoiceMenu.css';

/**
 * The decision list of one approval card. It is a radio group with one tab
 * stop (the selected choice): arrows and number keys move the choice, Tab
 * leaves the group, Enter confirms. Full access is never offered here; the
 * strongest choice is a one-step mode switch (`escalation`).
 */
export function ApprovalChoiceMenu({ disabled, canRemember, oneShot, onAllow, onProject, escalation, onReject, onSession }: {
  disabled: boolean; canRemember: boolean; oneShot?: boolean;
  onAllow(): void; onProject?: () => void; escalation?: { label: string; detail: string; action(): void }; onReject?: (feedback?: string) => void; onSession?: () => void;
}) {
  const [selected, setSelected] = useState('once'), [note, setNote] = useState('');
  const optionsRef = useRef<HTMLDivElement>(null), noteRef = useRef<HTMLInputElement>(null);
  const choices = [
    { id: 'once', label: tr('允许'), detail: tr('仅允许这一次'), action: onAllow },
    ...(onProject ? [{ id: 'project', label: tr('始终允许本项目'), detail: tr(canRemember ? '后续相同目标与操作不再询问' : '此操作需要单独确认，不能记住为项目规则'), action: onProject, disabled: !canRemember || oneShot }] : []),
    ...(escalation && !oneShot ? [{ id: 'switch', label: tr(escalation.label), detail: tr(escalation.detail), action: escalation.action }] : []),
    ...(onSession && !oneShot ? [{ id: 'session', label: tr('允许本会话'), detail: tr('本会话内相同调用不再询问'), action: onSession }] : []),
    ...(onReject ? [
      { id: 'reject', label: tr('拒绝'), detail: tr('这次先拒绝'), action: () => onReject() },
      { id: 'feedback', label: tr('告诉模型接下来应该怎么做…'), detail: '', action: () => onReject(note.trim()) },
    ] : []),
  ];
  const active = choices.find(choice => choice.id === selected) ?? choices[0]!;
  const focusChoice = (choiceId: string) => optionsRef.current?.querySelector<HTMLButtonElement>(`[data-choice="${choiceId}"]`)?.focus();
  const focusNote = () => {
    if (noteRef.current) noteRef.current.focus();
    else requestAnimationFrame(() => noteRef.current?.focus());
  };
  const confirm = () => {
    if (disabled || active.disabled) return;
    if (active.id === 'feedback' && !note.trim()) { focusNote(); return; }
    active.action();
  };
  return <div className="xn-permission-dialog" data-testid="approval-choice-menu" onKeyDown={event => {
    event.stopPropagation(); if (isImeComposingEvent(event)) return;
    if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement && event.target.dataset.confirm)) { event.preventDefault(); confirm(); return; }
    const enabled = choices.filter(choice => !choice.disabled), current = enabled.findIndex(choice => choice.id === selected);
    if (event.target === noteRef.current) {
      if (event.key === 'Escape') { event.preventDefault(); focusChoice('feedback'); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const choice = enabled[(current + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]!;
        setSelected(choice.id); focusChoice(choice.id);
      }
      return;
    }
    let next = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      next = (current + (event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
    } else if (/^[1-9]$/.test(event.key)) next = enabled.findIndex(choice => choice.id === choices[Number(event.key) - 1]?.id);
    if (next < 0) return;
    event.preventDefault(); const choice = enabled[next]!; setSelected(choice.id);
    focusChoice(choice.id);
  }}>
    <div ref={optionsRef} role="radiogroup" aria-label={tr('审批决定')} className="xn-permission-dialog__choices">
      {choices.map((choice, index) => <button type="button" key={choice.id} role="radio" aria-checked={selected === choice.id}
        tabIndex={choice.id === active.id ? 0 : -1}
        data-choice={choice.id} disabled={disabled || choice.disabled} onFocus={() => setSelected(choice.id)} onClick={() => { setSelected(choice.id); if (choice.id === 'feedback') focusNote(); }}>
        <span className="xn-permission-dialog__number">{index + 1}.</span><span className="xn-permission-dialog__copy"><strong>{choice.label}</strong>{choice.detail && <small>{choice.detail}</small>}</span>
      </button>)}
    </div>
    {selected === 'feedback' && <input ref={noteRef} className="xn-permission-dialog__feedback" aria-label={tr('拒绝理由（可选，会转告模型）')} placeholder={tr('告诉模型接下来应该怎么做…')} maxLength={2000} value={note} disabled={disabled} onChange={event => setNote(event.target.value)} />}
    <div className="xn-permission-dialog__footer"><span><Info size={16} aria-hidden="true" />{tr('用上下键或数字键选择，回车确认')}</span><button type="button" data-confirm="true" disabled={disabled || active.disabled || active.id === 'feedback' && !note.trim()} onClick={confirm}>{tr('确认')}</button></div>
  </div>;
}
