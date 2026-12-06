/**
 * Mobile-native DZMM-grade Tavern Roleplay Stage:
 * Sticky 52px header (always-visible back button, character avatar/title, search, stories/branches,
 * story memory, story settings), optional portrait backdrop, single-scroll ZCodeConversation timeline
 * with swipe/regenerate/edit/rewind/fork, Quick RP formatting toolbar + custom phrases + quick status peek,
 * and auto-grow composer with no uninvited keyboard pop-up.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUp, Brain, ChevronDown, ChevronLeft, ChevronUp, GitBranch, MoreHorizontal, Play, Plus, Search, Sparkles, Square, X } from "lucide-react";
import { t as tr, useLocale } from "../../../i18n";
import { buildConversationFindMatches } from "../../sessions/ConversationFind";
import { ConversationTimelineViewport } from "../../sessions/ConversationTimelineViewport";
import { ZCodeConversation } from "../../sessions/ZCodeConversation";
import type { ConversationPresentation, ReplyAction } from "../../sessions/conversationTypes";
import { parseRoleplayReply } from "../../sessions/roleplayReply";
import type { SessionSummary, TimelineRow, WorkbenchSession } from "../../sessions/workbenchTypes";
import { detectPhoneAuthBlock, localizeMobileError, type ComposerCatalog, type MobileChoices, type PhoneAuthBlock } from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import {
  forkTavernSession, loadSessionForkBoundaries, loadTavernAvatar, loadTavernLibrary, readTavernQuickPhrases,
  readTavernReaderPrefs, saveTavernQuickPhrases, saveTavernReaderPrefs, type TavernLibrary, type TavernReaderPrefs,
} from "./mobileTavernApi";
import { MobileTavernBranches } from "./MobileTavernBranches";
import { MobileTavernMemory } from "./MobileTavernMemory";
import { MobileTavernSettings } from "./MobileTavernSettings";
import { MobileTavernPhrasesSheet, MobileTavernStatusSheet } from "./MobileTavernStageSheets";

export type MobileStageProps = {
  session: WorkbenchSession; rows: TimelineRow[]; presentation: ConversationPresentation; notices: ReactNode;
  effectivePluginIds: ReadonlySet<string>; pendingToolIds: ReadonlySet<string>;
  running: boolean; stopping: boolean; disabled: boolean; sendDisabled: boolean;
  modelLabel: string | null; modelId?: string | null; error: string;
  hasOlder: boolean; loadingOlder: boolean; olderError: string;
  stories?: SessionSummary[]; catalog?: ComposerCatalog | null; choices?: MobileChoices | null;
  onUpdateChoices?(next: MobileChoices): void; onRefreshSessions?(): void; onRefreshSnapshot?(): void;
  onAuthBlock?(block: PhoneAuthBlock): void; onLoadOlder(): void;
  send(text: string): Promise<boolean>; onContinue?(): Promise<boolean>; stop(): void;
  onReplyAction(action: ReplyAction, row: Extract<TimelineRow, { kind: "assistant" }>): Promise<boolean>;
  onEdit(row: Extract<TimelineRow, { kind: "user" }>, text: string, onAccepted: () => void): Promise<boolean>;
  onRewind(row: Extract<TimelineRow, { kind: "user" }>): Promise<boolean>;
  onFork?(row: Extract<TimelineRow, { kind: "assistant" }>): Promise<void> | void;
  onBack(): void; onSwitchStory(id: string, modelId?: string | null): void;
  onOpenLibrary(): void; onExitTavern(): void;
};

type StageSheet = null | "stories" | "branches" | "memory" | "settings" | "status" | "phrases";
const FORMAT_CHIPS: readonly { label: string; open: string; close: string }[] = [
  { label: "*动作*", open: "*", close: "*" },
  { label: "「对话」", open: "「", close: "」" },
  { label: "（旁白）", open: "（", close: "）" },
  { label: "\"\"", open: "\"", close: "\"" },
];

export function MobileStage(props: MobileStageProps): React.JSX.Element {
  useLocale();
  const {
    session, rows, presentation, notices, effectivePluginIds, pendingToolIds,
    running, stopping, disabled, sendDisabled, modelLabel, modelId, error,
    hasOlder, loadingOlder, olderError, stories = [], catalog = null, choices = null,
    onUpdateChoices, onRefreshSessions, onRefreshSnapshot, onAuthBlock,
    onLoadOlder, send, onContinue, stop, onReplyAction, onEdit, onRewind, onFork,
    onBack, onSwitchStory, onOpenLibrary, onExitTavern,
  } = props;

  const [draft, setDraft] = useState("");
  const [sheet, setSheet] = useState<StageSheet>(null);
  const [library, setLibrary] = useState<TavernLibrary | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [readerPrefs, setReaderPrefs] = useState<TavernReaderPrefs>(() => readTavernReaderPrefs());
  const [quickPhrases, setQuickPhrases] = useState<string[]>(() => readTavernQuickPhrases());
  const [searchOpen, setSearchOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [findRequest, setFindRequest] = useState<{ id: string; query: string; rowKey?: string; occurrence?: number } | undefined>(undefined);
  const [forkBusy, setForkBusy] = useState(false);
  const [stageError, setStageError] = useState("");

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const reqSeqRef = useRef(1);
  const mountedRef = useRef(true);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { setStageError(""); setSheet(null); setSearchOpen(false); setFindQuery(""); setFindRequest(undefined); }, [session.id]);

  useEffect(() => {
    let alive = true;
    void loadTavernAvatar(presentation.assistant.avatarUrl).then(url => { if (alive) setAvatarUrl(url); });
    return () => { alive = false; };
  }, [presentation.assistant.avatarUrl]);

  useEffect(() => {
    const controller = new AbortController();
    void loadTavernLibrary(controller.signal)
      .then(data => { if (!controller.signal.aborted && mountedRef.current) setLibrary(data); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [session.id]);

  const closeSearch = useCallback(() => { setSearchOpen(false); setFindQuery(""); setFindIndex(0); setFindRequest(undefined); }, []);
  useBackHandler(searchOpen && sheet === null, closeSearch);

  const findMatches = useMemo(() => (searchOpen && findQuery.trim() ? buildConversationFindMatches(rows, findQuery) : []), [searchOpen, rows, findQuery]);
  const jumpMatch = useCallback((nextIndex: number) => {
    if (!findMatches.length) return;
    const bounded = ((nextIndex % findMatches.length) + findMatches.length) % findMatches.length;
    setFindIndex(bounded);
    const target = findMatches[bounded]!;
    reqSeqRef.current += 1;
    setFindRequest({ id: String(reqSeqRef.current), query: findQuery, rowKey: target.rowKey, occurrence: target.occurrence });
  }, [findMatches, findQuery]);

  const updateReaderPrefs = useCallback((next: TavernReaderPrefs) => { setReaderPrefs(next); saveTavernReaderPrefs(next); }, []);
  const updateQuickPhrases = useCallback((next: string[]) => { setQuickPhrases(next); saveTavernQuickPhrases(next); }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, Math.max(40, el.scrollHeight))}px`;
  }, [draft]);

  const editDraftAtSelection = useCallback((build: (selected: string) => { text: string; caretOffset: number }) => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : draft.length;
    const end = el ? el.selectionEnd : draft.length;
    const { text, caretOffset } = build(draft.slice(start, end));
    setDraft(`${draft.slice(0, start)}${text}${draft.slice(end)}`);
    const caret = start + caretOffset;
    window.requestAnimationFrame(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(caret, caret); });
  }, [draft]);

  const wrapDraft = useCallback((open: string, close: string) => editDraftAtSelection(sel => ({
    text: `${open}${sel}${close}`, caretOffset: sel ? open.length + sel.length + close.length : open.length,
  })), [editDraftAtSelection]);

  const insertAtCaret = useCallback((snippet: string) => editDraftAtSelection(() => ({ text: snippet, caretOffset: snippet.length })), [editDraftAtSelection]);

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || running || disabled || sendDisabled) return;
    setStageError("");
    if (await send(text) && mountedRef.current) setDraft("");
  };

  const handleContinue = async () => {
    if (running || disabled || sendDisabled) return;
    setStageError("");
    if (onContinue) await onContinue();
    else await send(tr("（继续）"));
  };

  const handleForkRow = useCallback(async (row: Extract<TimelineRow, { kind: "assistant" }>) => {
    if (onFork) { await onFork(row); return; }
    if (forkBusy || running) { setStageError(tr("无法分叉：请先等待本轮完成。")); return; }
    setForkBusy(true); setStageError("");
    try {
      const list = await loadSessionForkBoundaries(session.id);
      const exact = row.messageIndex !== undefined
        ? list.boundaries.find(b => b.endIndex === row.messageIndex) ?? [...list.boundaries].reverse().find(b => b.endIndex <= row.messageIndex!)
        : list.boundaries.at(-1);
      if (!exact) { setSheet("branches"); return; }
      const created = await forkTavernSession(session.id, exact.token, list.revision);
      onRefreshSessions?.();
      onSwitchStory(created.session.id, modelId);
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setStageError(localizeMobileError(cause));
    } finally { if (mountedRef.current) setForkBusy(false); }
  }, [onFork, forkBusy, running, session.id, onRefreshSessions, onSwitchStory, modelId, onAuthBlock]);

  const latestStatus = useMemo(() => {
    if (!presentation.reply?.statusPanel) return "";
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!;
      if (row.kind !== "assistant" || row.streaming) continue;
      const text = (row.displayText ?? row.text).trim();
      if (!text) continue;
      return parseRoleplayReply(text, presentation.reply).status?.trim() ?? "";
    }
    return "";
  }, [rows, presentation.reply]);

  const presentationKey = JSON.stringify(presentation);
  const versionsKey = JSON.stringify(session.reply_versions ?? null);
  const shown = useMemo(() => presentation, [presentationKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const replyVersions = useMemo(() => session.reply_versions ?? null, [versionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const idle = !disabled && !running;
  const isSessionsEffective = useMemo(() => () => effectivePluginIds.has("sessions"), [effectivePluginIds]);

  const stageStyle = useMemo(() => ({
    "--xn-m-stage-font": `${readerPrefs.fontSize}px`, "--xn-m-stage-lh": String(readerPrefs.lineHeight),
    "--xn-m-backdrop-opacity": String(readerPrefs.backdropOpacity), "--xn-m-backdrop-blur": readerPrefs.backdropBlur ? "18px" : "0px",
  }) as CSSProperties, [readerPrefs]);

  const charName = presentation.assistant.name || session.title || tr("酒馆");
  const subtitle = [session.title && session.title !== charName ? session.title : "", session.forkParent ? tr("分支") : "", modelLabel ?? ""].filter(Boolean).join(" · ");
  const shownError = error || stageError;

  return <div className="xn-m-stage" data-testid="mobile-tavern-stage" style={stageStyle}>
    {avatarUrl && readerPrefs.backdropOpacity > 0 && <>
      <div className="xn-m-stage__backdrop" aria-hidden="true" style={{ backgroundImage: `url("${avatarUrl}")` }} />
      <div className="xn-m-stage__scrim" aria-hidden="true" />
    </>}

    <header className="xn-m-stage__bar">
      <button type="button" className="xn-m-icon" onClick={onBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
      <span className="xn-m-stage__avatar" aria-hidden="true">
        {avatarUrl ? <img src={avatarUrl} alt="" /> : (Array.from(charName.trim())[0]?.toUpperCase() ?? "?")}
      </span>
      <button type="button" className="xn-m-stage__title" onClick={() => setSheet("stories")}
        style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer" }}>
        <strong>{charName}</strong>
        {subtitle && <small>{subtitle}</small>}
      </button>
      <div className="xn-m-stage__actions">
        <button type="button" className="xn-m-icon" aria-label={tr("搜索对话")} aria-pressed={searchOpen} onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}><Search size={18} aria-hidden="true" /></button>
        <button type="button" className="xn-m-icon" aria-label={tr("故事与分支")} onClick={() => setSheet("branches")}><GitBranch size={18} aria-hidden="true" /></button>
        <button type="button" className="xn-m-icon" aria-label={tr("故事记忆")} onClick={() => setSheet("memory")}><Brain size={18} aria-hidden="true" /></button>
        <button type="button" className="xn-m-icon" aria-label={tr("对话设置")} onClick={() => setSheet("settings")}><MoreHorizontal size={20} aria-hidden="true" /></button>
      </div>
    </header>

    {searchOpen && <div className="xn-m-stage__search" role="search" aria-label={tr("搜索对话")}>
      <input type="search" value={findQuery} placeholder={tr("搜索对话")} aria-label={tr("搜索对话")}
        onChange={e => { setFindQuery(e.currentTarget.value); setFindIndex(0); setFindRequest(undefined); }}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); jumpMatch(e.shiftKey ? findIndex - 1 : findIndex + 1); } }} />
      <span>{findMatches.length ? `${findIndex + 1}/${findMatches.length}` : findQuery.trim() ? "0/0" : ""}</span>
      <button type="button" className="xn-m-icon" aria-label={tr("上一个匹配项")} disabled={!findMatches.length} onClick={() => jumpMatch(findIndex - 1)}><ChevronUp size={16} aria-hidden="true" /></button>
      <button type="button" className="xn-m-icon" aria-label={tr("下一个匹配项")} disabled={!findMatches.length} onClick={() => jumpMatch(findIndex + 1)}><ChevronDown size={16} aria-hidden="true" /></button>
      <button type="button" className="xn-m-icon" aria-label={tr("清空搜索")} onClick={closeSearch}><X size={16} aria-hidden="true" /></button>
    </div>}

    <div className="xn-m-stage__body">
      <ConversationTimelineViewport key={session.id} sessionId={session.id} autoScroll rowsVersion={rows} streamingText={session.streaming?.text} queuedMessages={session.queued_messages}>
        {hasOlder && <div className="xn-m-stage__older">
          <button type="button" className="xn-m-chip" disabled={loadingOlder} aria-busy={loadingOlder} onClick={onLoadOlder}>{tr(loadingOlder ? "正在加载更早的消息…" : "加载更早的消息")}</button>
          {olderError && <p className="xn-m-error" role="alert">{olderError}</p>}
        </div>}
        <ZCodeConversation
          sessionId={session.id} rows={rows} workActivity={session.work_segments} toolActivity={session.tool_activity}
          currentTurnId={session.active_turn_id ?? undefined} currentStreamId={session.streaming?.id}
          collapseTools showReasoning={readerPrefs.showReasoning} autoScroll
          streamingPending={running || Boolean(session.compacting)} activityPhase={session.compacting ? "compacting" : session.runtime_activity?.phase}
          pendingToolIds={pendingToolIds} effectivePluginIds={effectivePluginIds} isSessionsEffective={isSessionsEffective}
          presentation={shown} replyVersions={replyVersions}
          findQuery={searchOpen ? findQuery : ""} onFindQueryChange={searchOpen ? setFindQuery : undefined} findRequest={findRequest}
          onReplyAction={idle ? onReplyAction : undefined} onEdit={idle ? onEdit : undefined} onRewind={idle ? onRewind : undefined}
          onFork={idle && !forkBusy ? (row => void handleForkRow(row)) : undefined} onUseSuggestion={!running ? setDraft : undefined}
        />
        <div className="xn-m-stage__notices">{notices}</div>
      </ConversationTimelineViewport>
    </div>

    <footer className="xn-m-stage__footer">
      {shownError && <p className="xn-m-error" role="alert">{shownError}</p>}
      <div className="xn-m-rp-toolbar" role="toolbar" aria-label={tr("常用语")}>
        {FORMAT_CHIPS.map(chip => <button key={chip.label} type="button" className="xn-m-rp-chip" onClick={() => wrapDraft(chip.open, chip.close)}>{chip.label}</button>)}
        <button type="button" className="xn-m-rp-chip xn-m-rp-chip--accent" disabled={running || disabled || sendDisabled} onClick={() => void handleContinue()}><Play size={12} aria-hidden="true" /> {tr("续写")}</button>
        {latestStatus && <button type="button" className="xn-m-rp-chip xn-m-rp-chip--accent" onClick={() => setSheet("status")}><Sparkles size={12} aria-hidden="true" /> {tr("状态栏")}</button>}
        {quickPhrases.map(phrase => <button key={phrase} type="button" className="xn-m-rp-chip" onClick={() => insertAtCaret(phrase)}>{phrase}</button>)}
        <button type="button" className="xn-m-rp-chip" aria-label={tr("管理常用语")} onClick={() => setSheet("phrases")}><Plus size={12} aria-hidden="true" /> {tr("常用语")}</button>
      </div>
      <form className="xn-m-stage__composer" onSubmit={e => { e.preventDefault(); void handleSend(); }}>
        <textarea ref={textareaRef} rows={1} value={draft} maxLength={5000} disabled={disabled} placeholder={tr("输入你的回应…")} aria-label={tr("输入你的回应…")} onChange={e => setDraft(e.currentTarget.value)} />
        {running ? (
          <button type="button" className="xn-m-send xn-m-send--stop" disabled={stopping} aria-label={tr("停止")} onClick={stop}><Square size={16} aria-hidden="true" /></button>
        ) : (
          <button type="submit" className="xn-m-send" disabled={disabled || sendDisabled || !draft.trim()} aria-label={tr("发送")}><ArrowUp size={18} aria-hidden="true" /></button>
        )}
      </form>
    </footer>

    {sheet === "memory" && <MobileTavernMemory sessionId={session.id} running={running} onAuthBlock={onAuthBlock} onClose={() => setSheet(null)} />}
    {(sheet === "stories" || sheet === "branches") && <MobileTavernBranches session={session} stories={stories} library={library} running={running} initialTab={sheet} onSwitchStory={onSwitchStory} onRefreshSessions={onRefreshSessions} onOpenLibrary={onOpenLibrary} onExitTavern={onExitTavern} onAuthBlock={onAuthBlock} onClose={() => setSheet(null)} />}
    {sheet === "settings" && <MobileTavernSettings session={session} catalog={catalog} choices={choices} library={library} readerPrefs={readerPrefs} onReaderPrefsChange={updateReaderPrefs} onLibraryChange={setLibrary} onUpdateChoices={onUpdateChoices} onRefreshSnapshot={onRefreshSnapshot} onRefreshSessions={onRefreshSessions} onSwitchStory={onSwitchStory} onAuthBlock={onAuthBlock} onClose={() => setSheet(null)} />}
    {sheet === "status" && latestStatus && <MobileTavernStatusSheet statusMarkdown={latestStatus} onClose={() => setSheet(null)} />}
    {sheet === "phrases" && <MobileTavernPhrasesSheet phrases={quickPhrases} onChange={updateQuickPhrases} onInsert={insertAtCaret} onClose={() => setSheet(null)} />}
  </div>;
}
