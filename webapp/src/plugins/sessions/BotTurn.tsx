/**
 * One exchange with a bot of the ensemble plugin (`presentation.look: "bot"`): a chat with somebody, not a worldline of
 * work. The message is a bubble, the answer plain text beside the bot's face, and what it did folds into one line. A
 * routine that starts by itself is an event in the chat; one without news is only that line.
 */
import React from 'react';
import { AlarmClock, ChevronRight } from 'lucide-react';
import { t as tr, tf, getLocale, useLocale } from '../../i18n';
import { optionalComponent } from '../extensions/optionalFrontend';
import { summarizeTurnChanges } from '../files/turnChangeSummary';
import { OpenableFile } from '../files/OpenableFile';
import { FileChip } from '../../ui/FileChip';
import { AssistantText, Reasoning } from './ConversationAnswerRows';
import { CopyAction, UserMessage } from './ConversationUserRows';
import { ToolRow } from './ConversationToolRow';
import { ToolPictures } from './ToolPictures';
import { uniquePictures } from './seenPictures';
import { SubagentRowView } from './SubagentRowView';
import { ContinuationLine } from './ContinuationLine';
import { CompactionBoundary, ContextCompactionStatus } from './ContextCompactionStatus';
import { ReferenceRowView } from './referenceRowView';
import { isReferenceTimelineRow } from './referenceRows';
import { LiveElapsed } from './SessionMotion';
import { conversationActivityLabel } from './conversationActivity';
import type { ConversationCompactionMarker } from './conversationCompaction';
import { useDisclosure } from './conversationDisclosure';
import { conversationFindRowKey } from './ConversationFind';
import { rowData, timelineRowTurnId, visibleAssistantText } from './conversationRows';
import type { Assistant, Completion, ConversationTurn, Tool, User, ZCodeConversationProps } from './conversationTypes';
import { conversationElapsedInterval, formatConversationWorkDuration } from './conversationWorkDuration';
import { toolKindLabel, toolTarget } from './toolLabels';
import { toolPathDisplay } from './toolPathDisplay';
import { turnClock } from './TurnClock';
import { assistantTextForDisplay } from './XuenessTimeline';
import './bot-chat.css';

const BotFace = optionalComponent<{ url: string | null; size: number; moving?: boolean; waiting?: boolean }>('ensemble', 'BotFace');
const BotEvents = optionalComponent<{ steps: { id: string; name: string; input: Record<string, unknown>; output: string; ok: boolean }[] }>('ensemble', 'BotEvents');
/** What a bot does for itself: told as events, not as steps. */
const OWN = new Set(['bot_remember', 'bot_routine', 'bot_ask']);
/** The message a routine starts with, as the plugin writes it, and the answer of a run without news. */
const FIRED = /^⏱ ([^\n]+)\n\n([\s\S]*)$/u, NO_NEWS = /^[\s*_"“”「」]*(?:nothing new|没有新消息|沒有新消息)[\s.。!！*_"“”「」]*$/iu;

function Fired({ title, instruction, note }: { title: string; instruction: string; note?: string }) {
  return <details className="xn-bot-fired"><summary><AlarmClock size={14} aria-hidden="true" /><strong>{title}</strong>{note && <span>{note}</span>}</summary><p>{instruction}</p></details>;
}

export function BotTurn({ turn, latest, props, activeFindRowKey, compactionMarker }: { turn: ConversationTurn; latest: boolean; props: ZCodeConversationProps; activeFindRowKey: string | null; compactionMarker?: ConversationCompactionMarker | null }) {
  useLocale();
  const { presentation, effectivePluginIds, pendingToolIds, jsonToolProtocol = false, showReasoning = true, onRetry, workspaceRoot } = props, face = presentation?.assistant.avatarUrl ?? null;
  const completion = turn.rows.find((row): row is Completion => row.kind === 'completion'), shown = (row: Assistant): string => assistantTextForDisplay(visibleAssistantText(row), row.streaming, completion?.summary, jsonToolProtocol).trim();
  const said = turn.rows.filter((row): row is Assistant => row.kind === 'assistant'), lastTool = turn.rows.findLastIndex(row => row.kind === 'tool'), final = turn.rows.slice(lastTool + 1).findLast((row): row is Assistant => row.kind === 'assistant' && shown(row) !== '');
  const running = latest && props.streamingPending === true && !props.startingTurn, starting = latest && props.startingTurn === true;
  const work = turn.rows.filter(row => row.kind === 'tool' || row.kind === 'subagent' || row.kind === 'assistant' && row !== final && (shown(row) !== '' || showReasoning && Boolean(row.reasoning)));
  const steps = work.filter((row): row is Tool => row.kind === 'tool'), count = work.filter(row => row.kind !== 'assistant').length, failed = steps.filter(row => row.status === 'error' && !pendingToolIds?.has(row.toolCallId)).length, waiting = steps.some(row => pendingToolIds?.has(row.toolCallId));
  const now = steps.findLast(row => row.status === 'running' || row.status === 'queued'), target = now && !now.inputActivity ? toolTarget(now) : null;
  const doing = waiting ? tr('等你点头') : now ? [toolKindLabel(now.name), target && (target.path ? toolPathDisplay(target.text, workspaceRoot).name : target.text.split('\n')[0]!.slice(0, 80))].filter(Boolean).join(' ') : tr(conversationActivityLabel(props.activityPhase));
  const elapsed = conversationElapsedInterval(said[0]?.startedAt, said.at(-1)?.endedAt), took = elapsed !== undefined && elapsed >= 1000 ? formatConversationWorkDuration(elapsed, getLocale()) : null;
  const found = work.some(row => conversationFindRowKey(row) === activeFindRowKey), fold = useDisclosure(`work:${turn.key}`, false), open = fold.open || found;
  const files = running ? [] : summarizeTurnChanges(steps.map(row => ({ name: row.name, ok: row.status === 'ok', input: row.input }))), own = steps.filter(row => OWN.has(row.name) && row.status === 'ok');
  const looked = uniquePictures(steps), reasoned = showReasoning && final?.reasoning ? final : null, clock = said[0]?.startedAt === undefined ? null : turnClock(said[0].startedAt), answer = final ? shown(final) : '';
  const users = turn.rows.filter((row): row is User => row.kind === 'user'), fired = users.length === 1 ? FIRED.exec(users[0]!.displayText ?? users[0]!.text) : null, time = clock ? [clock.day, clock.time].filter(Boolean).join(' ') : '';
  const frame = { className: 'xn-zc-turn xn-bot-turn', 'data-turn-key': turn.key, 'data-zcode-turn-id': turn.rows.map(timelineRowTurnId).find(Boolean) ?? turn.key, 'data-chat': true, 'data-bot': true };
  if (fired && final && !running && NO_NEWS.test(answer) && !files.length) return <section {...frame} data-quiet="true"><Fired title={fired[1]!} instruction={fired[2]!} note={[time, tr('没有新消息')].filter(Boolean).join(' · ')} /></section>;

  const references = turn.rows.filter(isReferenceTimelineRow), reply = work.length > 0 || Boolean(final) || running || starting || Boolean(reasoned);
  return <section {...frame} data-state={running ? waiting ? 'wait' : 'running' : 'settled'}>
    {compactionMarker && <CompactionBoundary marker={compactionMarker} />}
    {time && <p className="xn-bot-time">{time}</p>}
    {fired ? <Fired title={fired[1]!} instruction={fired[2]!} /> : users.map(row => row.continuation ? <ContinuationLine key={`user:${row.seq}`} value={row.continuation} /> : <div key={`user:${row.messageId ?? row.seq}`} {...rowData(row)}><UserMessage editSessionId={props.messageEditSessionId} previewTransport={props.messageEditPreviewTransport} attachmentTransport={props.messageEditTransport}
      row={row} onEdit={props.onEdit} enabled={effectivePluginIds?.has('sessions') === true} isSessionsEffective={props.isSessionsEffective} fileRewindAvailable={effectivePluginIds?.has('files') === true} /></div>)}
    {references.map(row => <ReferenceRowView key={`${row.kind}:${row.seq}`} row={row} sessionId={props.sessionId} effectivePluginIds={effectivePluginIds} />)}
    {reply && <div className="xn-bot-reply">
      <span className="xn-bot-reply__face"><React.Suspense fallback={null}><BotFace url={face} size={30} moving={running} waiting={waiting} /></React.Suspense></span>
      <div className="xn-bot-reply__body">
        {(work.length > 0 || reasoned || running || starting) && (work.length > 0 || reasoned
          ? <details className="xn-bot-work" open={open} onToggle={fold.onToggle}><summary data-running={running && !final || undefined} role={running ? 'status' : undefined}><span>{running && !final ? doing : [count ? tf('做了 {0} 步', [count]) : tr('想了想'), took, failed ? tf('{0} 步没做成', [failed]) : null].filter(Boolean).join(' · ')}</span>{running && !final && !waiting && <LiveElapsed since={said[0]?.startedAt} />}<ChevronRight size={14} aria-hidden="true" /></summary>
            {open && <div className="xn-bot-work__steps">{work.map(row => row.kind === 'tool' ? <React.Fragment key={`tool:${row.toolCallId}`}><ToolRow row={row} pending={pendingToolIds?.has(row.toolCallId) ?? false} effectivePluginIds={effectivePluginIds} defaultOpen={false} findActive={activeFindRowKey === conversationFindRowKey(row)} onRetry={onRetry} workspaceRoot={workspaceRoot} />{row.pictures && <ToolPictures pictures={row.pictures} />}</React.Fragment>
              : row.kind === 'subagent' ? <SubagentRowView key={`subagent:${row.taskId}`} row={row} sessionId={props.sessionId} effectivePluginIds={effectivePluginIds} findActive={activeFindRowKey === conversationFindRowKey(row)} />
              : row.kind === 'assistant' ? <React.Fragment key={`said:${row.seq}`}>{showReasoning && row.reasoning && <Reasoning row={row} activityPhase={props.activityPhase} findActive={activeFindRowKey === conversationFindRowKey(row)} compact />}{shown(row) && <AssistantText row={row} summary={completion?.summary} protocol={jsonToolProtocol} />}</React.Fragment> : null)}
              {reasoned && <Reasoning row={reasoned} activityPhase={props.activityPhase} findActive={activeFindRowKey === conversationFindRowKey(reasoned)} compact />}</div>}</details>
          : <p className="xn-bot-work xn-bot-work--live" role="status">{props.activityPhase === 'compacting' ? <ContextCompactionStatus /> : tr(conversationActivityLabel(starting ? 'starting' : props.activityPhase))}</p>)}
        {!open && looked.length > 0 && <ToolPictures pictures={looked} />}
        {final && <div className="xn-bot-answer"><AssistantText row={final} summary={completion?.summary} protocol={jsonToolProtocol} /></div>}
        {!running && (final ? final.interrupted : said.some(row => row.interrupted)) && <p className="xn-bot-work xn-bot-work--live">{tr('停下了')}</p>}
        {own.length > 0 && <React.Suspense fallback={null}><BotEvents steps={own.map(row => ({ id: row.toolCallId, name: row.name, input: row.input ?? {}, output: '', ok: true }))} /></React.Suspense>}
        {files.length > 0 && <ul className="xn-bot-files">{files.map(file => { const at = toolPathDisplay(file.path, workspaceRoot); return <li key={file.path}><OpenableFile path={at.full}><FileChip name={at.name} dir={at.dir} title={at.full} /></OpenableFile></li>; })}</ul>}
        {turn.rows.map(row => row.kind === 'pending_question' ? <p key={`question:${row.seq}`} {...rowData(row)} role="status" className="xn-zc-question">{tr('等待回答')} · {row.question}</p> : null)}
        {final && !running && <div className="xn-zc-actions"><CopyAction text={() => said.map(shown).filter(Boolean).join('\n\n')} /></div>}
      </div>
    </div>}
  </section>;
}
