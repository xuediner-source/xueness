/**
 * A Tavern story on the phone, drawn by the Tavern's own ChatStage with the full desktop roleplay
 * timeline (ZCodeConversation: character/user avatars, opening greeting, collapsible status bar,
 * clickable reply suggestions, reply version swiping, regenerate, edit, rewind, and older history).
 * Lazy-loaded from MobileChat so ZCodeConversation adds zero bytes to mobile.html's initial bundle.
 */
import React, { Suspense, useMemo, useState, type ReactNode } from "react";
import { t as tr } from "../../../i18n";
import type { TimelineRow, WorkbenchSession } from "../../sessions/workbenchTypes";
import { ConversationTimelineViewport } from "../../sessions/ConversationTimelineViewport";
import { ZCodeConversation } from "../../sessions/ZCodeConversation";
import type { ConversationPresentation, ReplyAction } from "../../sessions/conversationTypes";
import { optionalComponent } from "../../extensions/optionalFrontend";

type StageProps = {
  sessionId: string;
  title: string;
  presentation: ConversationPresentation;
  timeline: ReactNode;
  notices: ReactNode;
  running: boolean;
  stopping: boolean;
  disabled: boolean;
  sendDisabled: boolean;
  modelLabel: string | null;
  modelId?: string | null;
  error: string;
  draft: string;
  setDraft(text: string): void;
  send(text: string): Promise<boolean>;
  stop(): void;
  openSession(id: string, modelId?: string | null): void;
  openLibrary(): void;
  exit(): void;
};

const ChatStage = optionalComponent<StageProps>("tavern", "ChatStage");

export type MobileStageProps = {
  session: WorkbenchSession;
  rows: TimelineRow[];
  presentation: ConversationPresentation;
  notices: ReactNode;
  effectivePluginIds: ReadonlySet<string>;
  pendingToolIds: ReadonlySet<string>;
  running: boolean;
  stopping: boolean;
  disabled: boolean;
  sendDisabled: boolean;
  modelLabel: string | null;
  modelId?: string | null;
  error: string;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderError: string;
  onLoadOlder(): void;
  send(text: string): Promise<boolean>;
  stop(): void;
  onReplyAction(action: ReplyAction, row: Extract<TimelineRow, { kind: "assistant" }>): Promise<boolean>;
  onEdit(row: Extract<TimelineRow, { kind: "user" }>, text: string, onAccepted: () => void): Promise<boolean>;
  onRewind(row: Extract<TimelineRow, { kind: "user" }>): Promise<boolean>;
  openSession(id: string, modelId?: string | null): void;
  openLibrary(): void;
  exit(): void;
  fallback: ReactNode;
};

export function MobileStage(props: MobileStageProps): React.JSX.Element {
  // Default the side drawers to closed only on first visit on this origin; keep the user's later choices.
  useState(() => {
    try {
      if (localStorage.getItem("xn-tavern:stories") === null) localStorage.setItem("xn-tavern:stories", "closed");
      if (localStorage.getItem("xn-tavern:memory") === null) localStorage.setItem("xn-tavern:memory", "closed");
    } catch { /* optional */ }
    return true;
  });

  const [draft, setDraft] = useState("");
  const {
    session, rows, presentation, notices, effectivePluginIds, pendingToolIds,
    running, stopping, disabled, sendDisabled, modelLabel, modelId, error,
    hasOlder, loadingOlder, olderError, onLoadOlder,
    send, stop, onReplyAction, onEdit, onRewind, openSession, openLibrary, exit, fallback,
  } = props;

  const presentationKey = JSON.stringify(presentation);
  const versionsKey = JSON.stringify(session.reply_versions ?? null);
  const shown = useMemo(() => presentation, [presentationKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const replyVersions = useMemo(() => session.reply_versions ?? null, [versionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const idle = !disabled && !running;
  const isSessionsEffective = useMemo(() => () => effectivePluginIds.has("sessions"), [effectivePluginIds]);

  const timeline = <ConversationTimelineViewport
    key={session.id}
    sessionId={session.id}
    autoScroll
    rowsVersion={rows}
    streamingText={session.streaming?.text}
    queuedMessages={session.queued_messages}
  >
    {hasOlder && <div className="xn-m-stage__older">
      <button type="button" className="xn-m-chip" disabled={loadingOlder} aria-busy={loadingOlder} onClick={onLoadOlder}>
        {tr(loadingOlder ? "正在加载更早的消息…" : "加载更早的消息")}
      </button>
      {olderError && <p className="xn-m-error" role="alert">{olderError}</p>}
    </div>}
    <ZCodeConversation
      sessionId={session.id}
      rows={rows}
      workActivity={session.work_segments}
      toolActivity={session.tool_activity}
      currentTurnId={session.active_turn_id ?? undefined}
      currentStreamId={session.streaming?.id}
      collapseTools
      showReasoning
      autoScroll
      streamingPending={running || Boolean(session.compacting)}
      activityPhase={session.compacting ? "compacting" : session.runtime_activity?.phase}
      pendingToolIds={pendingToolIds}
      effectivePluginIds={effectivePluginIds}
      isSessionsEffective={isSessionsEffective}
      presentation={shown}
      replyVersions={replyVersions}
      onReplyAction={idle ? onReplyAction : undefined}
      onEdit={idle ? onEdit : undefined}
      onRewind={idle ? onRewind : undefined}
      onUseSuggestion={!running ? setDraft : undefined}
    />
  </ConversationTimelineViewport>;

  return <div className="xn-m-stage" data-testid="mobile-tavern-stage">
    <Suspense fallback={fallback}>
      <ChatStage
        sessionId={session.id}
        title={session.title || session.task || ""}
        presentation={shown}
        timeline={timeline}
        notices={notices}
        running={running}
        stopping={stopping}
        disabled={disabled}
        sendDisabled={sendDisabled}
        modelLabel={modelLabel}
        modelId={modelId}
        error={error}
        draft={draft}
        setDraft={setDraft}
        send={async text => {
          const ok = await send(text);
          if (ok) setDraft("");
          return ok;
        }}
        stop={stop}
        openSession={openSession}
        openLibrary={openLibrary}
        exit={exit}
      />
    </Suspense>
  </div>;
}
