/** Hooks that did not do their work in the last run. Without this a broken hook looks like one that passed. */
import React from 'react';
import { Anchor } from 'lucide-react';
import { t as tr } from '../../i18n';
import { hookProblemText, type HookProblem } from './hookProblems';
import '../../ui/notice.css';

export function HookNotice({ problems, onOpenSettings }: { problems: readonly HookProblem[]; onOpenSettings: () => void }): React.JSX.Element | null {
  const [closed, setClosed] = React.useState('');
  const key = JSON.stringify(problems);
  if (!problems.length || closed === key) return null;
  return <section className="xn-notice-row" role="note" aria-label={tr('没有正常运行的钩子')} data-testid="hook-notice">
    <Anchor size={15} aria-hidden="true" />
    <ul>{problems.map(item => <li key={`${item.id}:${item.event}:${item.problem}`}>{hookProblemText(item)}</li>)}</ul>
    <div><button type="button" onClick={onOpenSettings}>{tr('检查钩子')}</button><button type="button" onClick={() => setClosed(key)}>{tr('知道了')}</button></div>
  </section>;
}
