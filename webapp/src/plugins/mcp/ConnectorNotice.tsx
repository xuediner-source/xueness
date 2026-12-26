/** Connectors that the last run wanted and did not get: which ones, why, and the way to their settings. */
import React from 'react';
import { Unplug } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import { connectorProblemText, type ConnectorFailure } from './connectorProblems';
import '../../ui/notice.css';

export function ConnectorNotice({ failures, onOpenSettings }: { failures: readonly ConnectorFailure[]; onOpenSettings: () => void }): React.JSX.Element | null {
  const [closed, setClosed] = React.useState('');
  const key = failures.map(item => `${item.id}:${item.problem}`).join('|');
  if (!failures.length || closed === key) return null;
  return <section className="xn-notice-row" role="note" aria-label={tr('没连上的连接器')} data-testid="connector-notice">
    <Unplug size={15} aria-hidden="true" />
    <ul>{failures.map(item => <li key={item.id}><strong>{tf('连接器「{0}」没连上', [item.id])}</strong><span>{connectorProblemText(item.problem)}</span></li>)}</ul>
    <div><button type="button" onClick={onOpenSettings}>{tr('检查连接器')}</button><button type="button" onClick={() => setClosed(key)}>{tr('知道了')}</button></div>
  </section>;
}
