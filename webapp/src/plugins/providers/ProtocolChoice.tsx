/** What every form for a model service shares: the protocols to choose from, and the services known to speak the chosen one. */
import React from 'react';
import { t as tr } from '../../i18n';
import { byKind, KIND_NAMES, said, type KnownService, type ModelKind, type ProtocolInfo } from './protocols';
import './model-source.css';

/** The options of a `Select`; under headings when there is more than one kind. */
export function protocolOptions(rows: readonly ProtocolInfo[], kinds?: readonly ModelKind[]): React.ReactNode {
  const groups = byKind(rows, kinds), options = (list: readonly ProtocolInfo[]) => list.map(row => <option key={row.id} value={row.id}>{said(row.name)}</option>);
  return groups.length > 1 ? groups.map(group => <optgroup key={group.kind} label={tr(KIND_NAMES[group.kind])}>{options(group.rows)}</optgroup>) : options(groups[0]?.rows ?? []);
}

export function ServiceChips({ services, address, disabled, onPick }: { services: readonly KnownService[]; address: string; disabled: boolean; onPick(service: KnownService): void }): React.JSX.Element | null {
  return services.length ? <div className="xn-fields__chips" role="group" aria-label={tr('常用地址')}>{services.map(item => <button key={item.baseUrl} type="button" aria-pressed={address.trim() === item.baseUrl} title={item.model ? `${item.baseUrl} · ${item.model}` : item.baseUrl}
    disabled={disabled} onClick={() => onPick(item)}>{said(item.label)}</button>)}</div> : null;
}
