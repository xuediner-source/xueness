/** A model picker for forms: searchable, grouped by where each model comes from (modelOptions.ts). */
import React from 'react';
import { Check, ChevronDown, RefreshCw, Search } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import { isImeComposingEvent } from '../../xuenessShortcutDisplay';
import { formatContextWindow } from '../sessions/composerModelCatalog';
import { groupModelOptions, loadModelOptions, magpieState, modelChoiceLabel, wakeMagpie, type ModelOption } from './modelOptions';
import { KIND_NAMES, type ModelKind } from './protocols';
import { getUsualModel, type DefaultModelSelection } from './providerApi';
import './model-field.css';

/** For forms where an open model means the default one: its label, and whether there is one to fall back on (null: not known yet). */
export function useUsualModel(options: readonly ModelOption[]): { label: string; available: boolean | null } {
  const [usual, setUsual] = React.useState<DefaultModelSelection | null | undefined>(undefined);
  React.useEffect(() => {
    let live = true;
    getUsualModel().then(next => { if (live) setUsual(next); }, () => undefined);
    return () => { live = false; };
  }, []);
  if (usual === null) return { label: tr('选择模型'), available: false };
  const name = usual?.providerId ? modelChoiceLabel(options, usual.providerId, usual.model) : usual?.model;
  return { label: name ? tf('默认模型 · {0}', [name]) : tr('默认模型'), available: usual ? true : null };
}

/** Loads the pickable models while `enabled`; a failed read leaves the list empty and says why. */
export function useModelOptions(enabled = true, kinds?: readonly ModelKind[]): { options: ModelOption[]; setOptions(options: ModelOption[]): void; error: string } {
  const [options, setOptions] = React.useState<ModelOption[]>([]);
  const [error, setError] = React.useState(''), wanted = kinds?.join();
  React.useEffect(() => {
    if (!enabled) { setOptions([]); return undefined; }
    let live = true;
    loadModelOptions(wanted?.split(',') as ModelKind[] | undefined).then(next => { if (live) { setOptions(next); setError(''); } }, reason => { if (live) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
  }, [enabled, wanted]);
  return { options, setOptions, error };
}

export type ModelFieldProps = {
  /** Provider profile id; '' means the inherited choice. */
  value: string;
  model?: string | null;
  options: readonly ModelOption[];
  onChange(option: ModelOption | null): void;
  /** Shown for '' (e.g. "same as the conversation"). */
  inheritLabel: string;
  'aria-label': string;
  disabled?: boolean;
  /** A model still has to be chosen. */
  invalid?: boolean;
  /** Why the list could not be read; an empty list alone would look like "no models". */
  loadError?: string;
  /** What the list was asked for, when it is not chat models alone. */
  kinds?: readonly ModelKind[];
  /** Receives the refreshed list after magpie was started from here. */
  onOptions?(options: ModelOption[]): void;
};

export function ModelField({ value, model, options, onChange, inheritLabel, disabled = false, invalid = false, loadError = '', kinds, onOptions, 'aria-label': label }: ModelFieldProps): React.JSX.Element {
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [cursor, setCursor] = React.useState(0);
  /** Magpie's state while it is installed but has given no models; null otherwise. */
  const [idleMagpie, setIdleMagpie] = React.useState<string | null>(null);
  const [waking, setWaking] = React.useState(false);
  const [error, setError] = React.useState('');
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const groups = React.useMemo(() => groupModelOptions(options, query), [options, query]);
  const rows = React.useMemo<(ModelOption | null)[]>(() => [...(query.trim() ? [] : [null]), ...groups.flatMap(group => group.options)], [groups, query]);
  const isChosen = (option: ModelOption | null) => option === null ? value === '' : option.providerId === value && (!model || option.model === model);

  const close = (refocus: boolean) => { setOpen(false); setQuery(''); if (refocus) triggerRef.current?.focus(); };
  const choose = (option: ModelOption | null) => { onChange(option); close(true); };
  const show = () => {
    if (disabled) return;
    setOpen(true); setError(''); setCursor(Math.max(0, rows.findIndex(isChosen)));
    // Magpie lists its models only once it has run; offer to start it from here.
    if (onOptions && (!kinds || kinds.includes('chat')) && !options.some(option => option.source === 'magpie')) void magpieState().then(setIdleMagpie);
  };
  React.useEffect(() => { if (open) document.getElementById(`${id}-${cursor}`)?.scrollIntoView?.({ block: 'nearest' }); }, [open, cursor, id]);
  React.useEffect(() => { setCursor(current => Math.min(current, Math.max(0, rows.length - 1))); }, [rows.length]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposingEvent(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (rows.length) setCursor(current => (current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length); }
    else if (event.key === 'Enter') { event.preventDefault(); if (cursor < rows.length) choose(rows[cursor]!); }
  };
  // The button is not `disabled` while it waits: a disabled button loses the focus, and that would close the list.
  const wake = async () => {
    setWaking(true); setError('');
    try {
      const next = await wakeMagpie(kinds);
      onOptions?.(next);
      if (next.some(option => option.source === 'magpie')) setIdleMagpie(null);
      else { setIdleMagpie('running'); setError(tr('Magpie 里还没有可用的模型，请先在它的面板里添加供应商或账号。')); }
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setWaking(false); }
  };

  let index = query.trim() ? 0 : 1;
  const row = (option: ModelOption | null, position: number) => <li key={option ? `${option.providerId}:${option.model}` : 'inherit'} id={`${id}-${position}`} role="option" aria-selected={isChosen(option)}
    data-active={position === cursor || undefined} onPointerMove={() => { if (cursor !== position) setCursor(position); }} onClick={() => choose(option)}>
    <span className="xn-model-field__name">{option ? option.name : inheritLabel}</span>
    {option?.contextWindow ? <small>{formatContextWindow(option.contextWindow)}</small> : option?.kind ? <small>{tr(KIND_NAMES[option.kind])}</small> : null}
    {isChosen(option) && <Check size={14} aria-hidden="true" />}
  </li>;

  return <div className="xn-model-field" ref={rootRef} onBlur={event => { if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) close(false); }}>
    <button type="button" ref={triggerRef} className="xn-model-field__trigger" aria-label={label} aria-haspopup="listbox" aria-expanded={open} data-invalid={invalid || undefined} disabled={disabled}
      onClick={() => open ? close(true) : show()} onKeyDown={event => { if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); show(); } }}>
      <span>{value ? modelChoiceLabel(options, value, model) : inheritLabel}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && <div className="xn-model-field__popover" onKeyDown={onKeyDown}>
      <label className="xn-model-field__search"><Search size={14} aria-hidden="true" />
        <input autoFocus type="text" role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={rows.length ? `${id}-${cursor}` : undefined} aria-label={tr('搜索模型')} placeholder={tr('搜索模型')}
          value={query} onChange={event => { setQuery(event.target.value); setCursor(0); }} /></label>
      <ul id={`${id}-list`} role="listbox" aria-label={label}>
        {!query.trim() && row(null, 0)}
        {groups.map(group => <li key={group.id} role="presentation" className="xn-model-field__group"><span id={`${id}-${group.id}`}>{group.label}</span>
          <ul role="group" aria-labelledby={`${id}-${group.id}`}>{group.options.map(option => row(option, index++))}</ul></li>)}
        {rows.length === 0 && <li role="presentation" className="xn-model-field__empty">{tr('没有匹配的模型')}</li>}
      </ul>
      {(idleMagpie !== null || error || loadError) && <div className="xn-model-field__foot">
        {idleMagpie !== null && <button type="button" aria-disabled={waking} onClick={() => { if (!waking) void wake(); }}><RefreshCw size={13} aria-hidden="true" />{idleMagpie === 'running' ? waking ? tr('正在载入…') : tr('重新载入 Magpie 的模型')
          : waking ? tr('正在启动 Magpie…') : tr('启动 Magpie 并载入模型')}</button>}
        {(error || loadError) && <span role="alert">{error || tf('模型列表读取失败：{0}', [loadError])}</span>}
      </div>}
    </div>}
  </div>;
}
