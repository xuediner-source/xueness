import { ContinuationLine } from './ContinuationLine';
import React from 'react';
import { Check, ChevronRight, TrendingUpDown } from 'lucide-react';
import { completionPresentation, shouldHideCompletionCard } from './completionPresentation';
import { t as tr, getLocale, useLocale } from '../../i18n';
import { conversationTurnPropsEqual } from './conversationTurnPropsEqual';
import { ConversationMarkers } from './conversationMarkers';
import { assistantTextForDisplay } from './XuenessTimeline';
import type { ConversationCompactionMarker } from './conversationCompaction';
import { conversationActivityLabel } from './conversationActivity';
import { CompactionBoundary, ContextCompactionStatus } from './ContextCompactionStatus';
import { conversationWorkSegments, conversationActiveDuration, conversationWaitDuration, conversationWorkLabel } from './conversationWorkSegments';
import { formatConversationWorkDuration, conversationElapsedInterval } from './conversationWorkDuration';
import { conversationFindRowKey } from './ConversationFind';
import { ReferenceRowView } from './referenceRowView';
import { isReferenceTimelineRow } from './referenceRows';
import { SubagentRowView, SubagentSources } from './SubagentRowView';
import type { SubagentRow } from './subagentRows';
import { summarizeTurnChanges } from '../files/turnChangeSummary';
const TurnChanges = React.lazy(() => import('../files/TurnChanges'));
import { LiveElapsed } from './SessionMotion';
import { useDisclosure } from './conversationDisclosure';
import { rowData, timelineRowTurnId, visibleAssistantText } from './conversationRows';
import type { Assistant, Completion, ConversationTurn, Tool, User, ZCodeConversationProps } from './conversationTypes';
import { ToolGroup, ToolRow } from './ConversationToolRow';
import { ToolPictures } from './ToolPictures';
import { uniquePictures } from './seenPictures';
import { groupWorkRows, READ_ONLY_TOOLS } from './toolPathDisplay';
import { Reasoning, AssistantText, CompletionCheck } from './ConversationAnswerRows';
import { CopyAction, UserMessage, FeedbackActions } from './ConversationUserRows';
import { RewindHere } from './RewindHere';
import { ReplyEditor, ReplyVersionActions, RewindAction, RoleplayAnswer, SpeakerLabel } from './ConversationRoleplay';
import { parseRoleplayReply } from './roleplayReply';
import { TurnClock } from './TurnClock';
import { BotTurn } from './BotTurn';
import { spectrumLines } from './spectrumLines';
import { WorkSpectrum } from './WorkSpectrum';
import './work-spectrum.css';

/** 上下文压缩边界：归档历史与仍在模型上下文中的消息之间的浅色分隔行。
 * 纯展示、无动画；文案与计数由 sessions 插件的 compaction 记录推导。 */
function TurnView({ turn, latest, props, activeFindRowKey, compactionMarker }: { turn: ConversationTurn; latest: boolean; props: ZCodeConversationProps; activeFindRowKey: string | null; compactionMarker?: ConversationCompactionMarker | null }) {
  useLocale();
  const { showReasoning = true, jsonToolProtocol = false, pendingToolIds, effectivePluginIds, onFork, onFeedback, onEdit, onRetry, presentation, onReplyAction, onRewind, onReturnTo } = props;
  const canShowReasoning = showReasoning && (!effectivePluginIds || effectivePluginIds.has('sessions'));
  // A chat a plugin presents (Tavern roleplay): speakers are named, and the latest reply has versions.
  const chat = presentation?.chat === true && effectivePluginIds?.has('sessions') === true;
  const [editingReply, setEditingReply] = React.useState(false);
  const assistantRows: Assistant[] = [];
  let completion: Completion | undefined;
  let lastToolIndex = -1;
  for (const [index, row] of turn.rows.entries()) {
    if (row.kind === 'assistant') assistantRows.push(row);
    else if (row.kind === 'completion') completion = row;
    else if (row.kind === 'tool') lastToolIndex = index;
  }
  // Stopped partials stay in the work segment, not the final answer.
  let final: Assistant | undefined;
  for (let index = turn.rows.length - 1; index > lastToolIndex; index -= 1) {
    const row = turn.rows[index];
    if (row.kind === 'assistant' && !row.interrupted
      && assistantTextForDisplay(visibleAssistantText(row), row.streaming, completion?.summary, jsonToolProtocol).trim()) {
      final = row;
      break;
    }
  }
  const work = turn.rows.filter(row => {
    if (row.kind === 'tool') return true;
    if (row.kind === 'subagent' && effectivePluginIds?.has('sessions')) return true;
    if (row.kind === 'assistant' && row !== final) {
      const hasText = Boolean(assistantTextForDisplay(visibleAssistantText(row), row.streaming, completion?.summary, jsonToolProtocol).trim());
      const hasReasoning = Boolean(canShowReasoning && row.reasoning);
      return hasText || hasReasoning;
    }
    return false;
  });
  const workPending = work.some(row => row.kind === 'tool' && pendingToolIds?.has(row.toolCallId));
  const workFailed = work.some(row => row.kind === 'tool' && row.status === 'error' && !pendingToolIds?.has(row.toolCallId)
    || row.kind === 'subagent' && row.status === 'failed');
  const subagentRunning = work.some(row => row.kind === 'subagent' && row.status === 'running');
  const workDisclosure = useDisclosure(`work:${turn.key}`, workFailed || workPending || subagentRunning);
  const workFindActive = work.some(row => conversationFindRowKey(row) === activeFindRowKey);
  const workOpen = workDisclosure.open || workFindActive;
  const running = latest && props.streamingPending === true && !props.startingTurn;
  // The answer is there; what still runs is the check of it.
  const verifying = running && props.activityPhase === 'verifying';
  const interrupted = assistantRows.some(row => row.interrupted === true);
  const firstTime = assistantRows[0]?.startedAt;
  const lastTime = assistantRows.at(-1)?.endedAt;
  const elapsedMs = conversationElapsedInterval(firstTime, lastTime);
  const duration = elapsedMs !== undefined && elapsedMs > 0 ? formatConversationWorkDuration(elapsedMs, getLocale()) : null;
  const facts = effectivePluginIds?.has('sessions') ? conversationWorkSegments(props.workActivity, turn.rows.map(timelineRowTurnId).find(Boolean)) : [];
  const activeMs = conversationActiveDuration(facts);
  const waitMs = conversationWaitDuration(facts);
  const factualLabel = conversationWorkLabel(facts, getLocale(), activeMs === undefined ? null : formatConversationWorkDuration(activeMs, getLocale()),
    waitMs >= 1000 ? formatConversationWorkDuration(waitMs, getLocale()) : null);
  // While a step waits for the user, that is the state of the turn, whatever the last recorded segment says.
  const workLabel = running && workPending ? tr('等待批准') : verifying ? tr('正在核验') : factualLabel ?? (workPending ? tr('等待批准') : interrupted ? tr('已停止') : running || subagentRunning ? tr('工作中') : workFailed ? tr('运行失败') : duration ? (getLocale() === 'en' ? `Elapsed ${duration}` : `经过 ${duration}`) : tr('已完成'));
  const answer = final ? assistantTextForDisplay(visibleAssistantText(final), final.streaming, completion?.summary, jsonToolProtocol) : '';
  const latestReply = chat && latest && final !== undefined && !final.streaming && props.replyVersions != null && final.messageIndex === props.replyVersions.messageIndex;
  const replyFormat = chat ? presentation?.reply : null;
  const parts = replyFormat && final && !final.streaming && answer.trim() ? parseRoleplayReply(answer, replyFormat) : null;
  const splitReply = parts && (parts.status || parts.suggestions.length) ? parts : null;
  const streamingRow = props.activityPhase !== 'compacting' && assistantRows.some(row => row.streaming);
  const liveLabel = props.activityPhase === 'compacting' ? <ContextCompactionStatus /> : tr(conversationActivityLabel(props.activityPhase));
  const copyText = () => assistantRows.map(row => assistantTextForDisplay(visibleAssistantText(row), row.streaming, completion?.summary, jsonToolProtocol)).filter(text => text.trim()).join('\n\n');
  const referenceRows = turn.rows.filter(isReferenceTimelineRow);
  const userReferences = referenceRows.filter(row => row.anchorRole === 'user');
  const assistantReferences = referenceRows.filter(row => row.anchorRole !== 'user');
  // A collect step links back to the children whose results it brought in.
  const collectedFrom = (row: Tool) => {
    const ids = Array.isArray(row.input?.task_ids) ? new Set(row.input!.task_ids as unknown[]) : null;
    return work.filter((item): item is SubagentRow => item.kind === 'subagent' && item.status !== 'running' && (!ids || ids.has(item.taskId)));
  };
  const renderWork = (row: (typeof work)[number]) => row.kind === 'tool'
    ? <React.Fragment key={`tool:${row.toolActivityId ?? row.toolCallId}`}>
      <ToolRow row={row} pending={pendingToolIds?.has(row.toolCallId) ?? false} effectivePluginIds={effectivePluginIds} defaultOpen={props.collapseTools === false || row.status === 'error' && !pendingToolIds?.has(row.toolCallId)} findActive={activeFindRowKey === conversationFindRowKey(row)} onRetry={onRetry} workspaceRoot={props.workspaceRoot} />
      {row.pictures && <ToolPictures pictures={row.pictures} />}
      {row.name === 'task_collect' && row.status !== 'running' && <SubagentSources rows={collectedFrom(row)} />}
    </React.Fragment>
    : row.kind === 'subagent' ? <SubagentRowView key={`subagent:${row.toolCallId}:${row.taskId}`} row={row}
      sessionId={props.sessionId} effectivePluginIds={effectivePluginIds} findActive={activeFindRowKey === conversationFindRowKey(row)} />
    : row.kind === 'assistant' ? <React.Fragment key={`response:${row.messageId ?? row.messageIndex ?? row.seq}`}>
      {canShowReasoning && row.reasoning && <Reasoning row={row} activityPhase={props.activityPhase} findActive={activeFindRowKey === conversationFindRowKey(row)} />}
      {Boolean(assistantTextForDisplay(visibleAssistantText(row), row.streaming, completion?.summary, jsonToolProtocol).trim()) && (
        <div className="xn-zc-work-response"><AssistantText row={row} summary={completion?.summary} protocol={jsonToolProtocol} /></div>
      )}
    </React.Fragment> : null;
  // Successful read-only steps in a row fold into one line; anything that failed, waits or runs stays visible.
  const groupable = (row: (typeof work)[number]) => row.kind === 'tool' && READ_ONLY_TOOLS.has(row.name) && row.status === 'ok'
    && !row.inputActivity && !pendingToolIds?.has(row.toolCallId) && props.collapseTools !== false;
  const workRows = groupWorkRows(work, groupable).map(item => item.kind === 'row' ? renderWork(item.row)
    : <ToolGroup key={`tools:${conversationFindRowKey(item.rows[0]!)}`} rowKeys={item.rows.map(conversationFindRowKey)} groupKey={`${turn.key}:${conversationFindRowKey(item.rows[0]!)}`} rows={item.rows as Tool[]}
      forceOpen={item.rows.some(row => conversationFindRowKey(row) === activeFindRowKey)}>{item.rows.map(renderWork)}</ToolGroup>);
  // What the model looked at stays in sight when the work is folded away.
  const looked = uniquePictures(work.filter((row): row is Tool => row.kind === 'tool'));
  const stableTurnId = turn.rows.map(timelineRowTurnId).find(Boolean) ?? turn.key;
  // What this turn changed on disk (recorded edits), for the end-of-turn summary with review and undo.
  const turnChanges = summarizeTurnChanges(work.flatMap(row => row.kind === 'tool' ? [{ name: row.name, ok: row.status === 'ok', input: row.input }] : []));
  const userMessageId = turn.rows.find((row): row is User => row.kind === 'user')?.messageId;
  // A settled turn folds its process into one line: the answer's own reasoning moves inside it, and a
  // passing check becomes a mark on that line instead of a card under the answer.
  const settled = !running && !!final && (work.length > 0 || facts.length > 0);
  const checkView = completion && !shouldHideCompletionCard(completion, answer, jsonToolProtocol) ? completionPresentation(completion, jsonToolProtocol) : null;
  const foldCheck = settled && checkView?.status === 'ok';
  const passedCheck = foldCheck && checkView!.title.includes(' · ') ? checkView!.title.split(' · ').slice(1).join(' · ') : null;
  const finalReasoning = canShowReasoning && final?.reasoning ? <Reasoning row={final} activityPhase={props.activityPhase} findActive={activeFindRowKey === conversationFindRowKey(final)} compact={chat} /> : null;
  const spectrum = <WorkSpectrum running={running} lines={spectrumLines(settled && finalReasoning ? [...work, final!] : work, { pendingToolIds, showReasoning: canShowReasoning })} />;
  // The node this turn draws on the worldline: a state that is settled, still open, or waiting to be observed.
  const turnState = running ? workPending ? 'wait' : 'running' : interrupted && !final ? 'stopped' : 'settled';
  return <section className="xn-zc-turn" data-turn-key={turn.key} data-zcode-turn-id={stableTurnId} data-state={turnState} data-chat={chat || undefined}>
    {!chat && <TurnClock at={firstTime} />}
    {compactionMarker && <CompactionBoundary marker={compactionMarker} />}
    <ConversationMarkers facts={props.timelineMarkers} rows={turn.rows} placement="before_user" enabled={effectivePluginIds?.has('sessions') === true} />
    {turn.rows.filter((row): row is User => row.kind === 'user').map(row => row.continuation ? <ContinuationLine key={`user:${row.messageId ?? row.seq}`} value={row.continuation} /> : <div key={`user:${row.messageId ?? row.messageIndex ?? row.seq}`} {...rowData(row)}><UserMessage editSessionId={props.messageEditSessionId} previewTransport={props.messageEditPreviewTransport} attachmentTransport={props.messageEditTransport} row={row} onEdit={onEdit} enabled={effectivePluginIds?.has('sessions') === true} isSessionsEffective={props.isSessionsEffective}
      label={chat && presentation?.user ? <SpeakerLabel speaker={presentation.user} side="user" /> : undefined}
      extraActions={chat && onRewind && row.messageId && row.messageRevision ? <RewindAction onConfirm={() => onRewind(row)} />
        : !chat && onReturnTo && row.messageId && row.messageRevision ? <RewindHere row={row} workspaceRoot={props.workspaceRoot} filesAvailable={effectivePluginIds?.has('files') === true} onReturn={onReturnTo} /> : undefined}
      fileRewindAvailable={effectivePluginIds?.has('files') === true} /></div>)}
    {userReferences.map(row => <ReferenceRowView key={`${row.kind}:${row.seq}`} row={row} sessionId={props.sessionId} effectivePluginIds={effectivePluginIds} />)}
    {(work.length > 0 || facts.length > 0) && (running || !final ? <div className="xn-zc-work"><div className="xn-zc-work-head"><div className="xn-zc-work-status" role="status" data-running={running && !workPending || undefined}>{workLabel}{facts.length > 1 && <span> · {facts.length} {getLocale() === 'en' ? 'segments' : '段工作'}</span>}{running && !workPending && !verifying && <LiveElapsed since={firstTime} />}</div>{spectrum}</div><div className="xn-zc-work-content">{workRows}</div></div>
      : <details className="xn-zc-work" open={workOpen} onToggle={workDisclosure.onToggle}><summary className="xn-zc-work-status"><span>{workLabel}{facts.length > 1 && ` · ${facts.length} ${getLocale() === 'en' ? 'segments' : '段工作'}`}</span>
        {passedCheck && <span className="xn-zc-work-check" data-testid="work-passed-check"><Check size={13} aria-hidden="true" />{passedCheck}</span>}{spectrum}<ChevronRight size={16} className="xn-zc-chevron" /></summary>
        {workOpen && <div className="xn-zc-work-content">{workRows}{settled && finalReasoning}</div>}</details>)}
    {!running && !!final && !workOpen && looked.length > 0 && <ToolPictures pictures={looked} />}
    <ConversationMarkers facts={props.timelineMarkers} rows={turn.rows} placement="work_tail" enabled={effectivePluginIds?.has('sessions') === true} />
    {final && <div className="xn-zc-final" data-menu-mirror=".xn-zc-actions">
      {presentation && effectivePluginIds?.has('sessions') === true && <SpeakerLabel speaker={presentation.assistant} side="assistant" />}
      {!settled && finalReasoning}
      {editingReply && latestReply && onReplyAction ? <ReplyEditor row={final} text={answer} onAction={onReplyAction} onClose={() => setEditingReply(false)} />
        : splitReply ? <RoleplayAnswer row={final} parts={splitReply} onUseSuggestion={latest && !running ? props.onUseSuggestion : undefined} />
        : <AssistantText row={final} summary={completion?.summary} protocol={jsonToolProtocol} />}
      {/* While the turn runs, the action row is reserved (it is invisible until
          hover anyway); a settling turn shows its status there, so finishing
          does not add or remove a line below the answer. Distinct keys keep the
          reserved row's opacity from fading through the new buttons. */}
      {running ? <div key="reserved" className="xn-zc-actions xn-zc-actions--reserved" aria-hidden={streamingRow ? true : undefined}>
        {!streamingRow && <span className="xn-zc-live" role="status" data-testid="timeline-stream-loading">{liveLabel}</span>}
      </div>
      : <div key="actions" className="xn-zc-actions"><CopyAction text={copyText} />
        {onFeedback && final.messageRevision && final.messageIndex !== undefined && <FeedbackActions row={final} onFeedback={onFeedback} />}
        {onFork && <button type="button" className="xn-zc-action" aria-label={tr('分叉会话')} title={tr('分叉会话')} onClick={() => onFork(final)}><TrendingUpDown size={14} /></button>}
        {latestReply && onReplyAction && !editingReply && <ReplyVersionActions row={final} versions={props.replyVersions} onAction={onReplyAction} onEdit={() => setEditingReply(true)} />}
      </div>}
    </div>}
    {assistantReferences.map(row => <ReferenceRowView key={`${row.kind}:${row.seq}`} row={row} sessionId={props.sessionId} effectivePluginIds={effectivePluginIds} />)}
    {!running && turnChanges.length > 0 && effectivePluginIds?.has('files') && <React.Suspense fallback={null}><TurnChanges sessionId={props.sessionId ?? ''}
      messageId={userMessageId} changes={turnChanges} canUndo={latest && !!props.sessionId && effectivePluginIds.has('sessions')} workspaceRoot={props.workspaceRoot} /></React.Suspense>}
    {completion && !foldCheck && <CompletionCheck row={completion} answer={answer} protocol={jsonToolProtocol} findActive={activeFindRowKey === conversationFindRowKey(completion)} />}
    {turn.rows.filter(row => row.kind === 'pending_question').map(row => row.kind === 'pending_question' ? <p key={`question:${row.seq}`} {...rowData(row)} role="status" className="xn-zc-question">{tr('等待回答')} · {row.question}</p> : null)}
    {running && !streamingRow && !final && (workPending
      // Waiting on the user is not work in progress: a still line, no shimmer.
      ? <p className="xn-zc-live xn-zc-live--waiting" role="status" data-testid="timeline-stream-loading">{tr('等待你批准后继续')}</p>
      // Keyed by phase: a new phase fades in (motion.css xn-fade-in) instead of the words snapping over.
      : <p key={`live:${props.activityPhase ?? 'idle'}`} className="xn-zc-live" role="status" data-testid="timeline-stream-loading">{liveLabel}{work.length === 0 && <LiveElapsed since={firstTime} />}</p>)}
    {latest && props.startingTurn && <p className="xn-zc-live" role="status" data-testid="timeline-turn-starting">{tr(conversationActivityLabel('starting'))}</p>}
  </section>;
}

/** A bot's conversation has a look of its own while its plugin is on. */
const TurnByLook = (props: React.ComponentProps<typeof TurnView>): React.JSX.Element => props.props.presentation?.look === 'bot' && props.props.effectivePluginIds?.has('ensemble') ? <BotTurn {...props} /> : <TurnView {...props} />;
export const Turn = React.memo(TurnByLook, conversationTurnPropsEqual);
