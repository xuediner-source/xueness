import { ChevronDown, Eye, FilePlus2, Globe, ListChecks, Pencil, Plug, ShieldQuestion, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { PendingApproval } from './approvalTypes';
import type { ApprovalImpactKind } from './approvalImpact';
import { ApprovalItemPreview } from './ApprovalPreview';
import { formatSubject, parseDiffPreview } from './diffPreview';
import { FileChip } from '../../ui/FileChip';
import { CommandText } from './CommandText';
import { isPlainCommand, visibleText } from './commandLines';
import { guardedReason } from './guardedReasons';
import { t as tr, tf } from '../../i18n';

/** One icon per kind of operation, so a command never wears the edit pencil. */
const KIND_ICONS: Record<ApprovalImpactKind, LucideIcon> = {
  read: Eye, write: FilePlus2, edit: Pencil, execute: SquareTerminal, network: Globe, external: Plug, plan: ListChecks, other: ShieldQuestion,
};

export function ApprovalRequestPreview({ pending, operation, impact, impactKind = 'other' }: { pending: PendingApproval; operation: string; impact: string; impactKind?: ApprovalImpactKind }) {
  const subject = formatSubject(pending.kind ?? pending.name, pending.subject), diff = parseDiffPreview(pending.preview);
  const file = ['write', 'edit', 'read'].includes(pending.kind ?? pending.name), slash = Math.max(subject.lastIndexOf('/'), subject.lastIndexOf('\\'));
  const KindIcon = KIND_ICONS[impactKind], reason = guardedReason(pending.guardedRule);
  // A plan has its own view below; anything else that does not fit on one row is shown with its own lines.
  const block = !file && pending.kind !== 'plan_exit' && !isPlainCommand(subject);
  return <><details className="xn-permission-request" data-impact={impactKind} open={pending.kind === 'plan_exit'}>
    <summary><KindIcon size={15} aria-hidden="true" /><small>{operation}</small>
      {file ? <FileChip className="xn-permission-request__target" name={subject.slice(slash + 1)} dir={slash >= 0 ? subject.slice(0, slash) : undefined} title={subject} added={diff.added} removed={diff.removed} />
        : !block && <span className="xn-permission-request__target">{pending.kind === 'plan_exit' ? subject : visibleText(subject)}</span>}
      <ChevronDown size={13} aria-hidden="true" />
    </summary>
    <div className="xn-permission-request__detail"><p>{impact}</p>{pending.kind === 'plan_exit' ? <div className="xn-approval-plan" data-testid={`approval-plan-${pending.tool_call_id}`}>{pending.subject}</div> : !block && <pre>{visibleText(subject)}</pre>}
      {pending.preview && <ApprovalItemPreview preview={pending.preview} toolCallId={pending.tool_call_id} />}
    </div>
  </details>
  {block && <CommandText text={subject} />}
  {reason && <p className="xn-permission-request__reason" role="note">{tf('守护执行要你确认：{0}', [tr(reason)])}</p>}</>;
}
