/**
 * Standalone Mobile Tavern Space: completely separated from Work sessions, with its own visual theme,
 * dedicated Story session list, full desktop TavernPanel lobby (characters, worldbooks, presets, personas),
 * and a dedicated mobile Import/Export hub for Character Cards (PNG/JSON), Worldbooks (JSON), and Presets (JSON).
 */
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, BookOpen, Compass, MessageSquareHeart, Play, Sparkles, UserRound } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { optionalComponent } from "../../extensions/optionalFrontend";
import { createSession } from "../../sessions/sessionWriteApi";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import {
  detectPhoneAuthBlock,
  formatMobileAgo,
  localizeMobileError,
  runChoices,
  type ComposerCatalog,
  type MobileChoices,
  type PhoneAuthBlock,
} from "./mobileApi";
import { MobileErrorBoundary } from "./MobileControls";
import { useBackHandler } from "./mobileBackStack";
import { loadTavernLibrary, type TavernLibrary } from "./mobileTavernApi";
import { MobileTavernTransfer } from "./MobileTavernTransfer";

export type TavernTab = "stories" | "lobby" | "transfer";

type TavernRef = { plugin: "tavern"; id: string };
const TavernPanel = optionalComponent<{
  onStart(text: string): void;
  onStartSession?(text: string, ref: TavernRef, modelId?: string | null): Promise<boolean>;
  onOpenSession?(id: string, modelId?: string | null): void;
  onExit?(): void;
}>("tavern", "TavernPanel");

const STATUS_LABELS: Record<string, string> = {
  running: "演艺中", pending: "等待中", stopping: "正在停止", queued: "已排队", completed: "已完成",
  interrupted: "已中断", failed: "失败", stopped: "已停止", paused: "已暂停", idle: "空闲",
  waiting: "等你回应", awaiting_user: "等你回应", provider_error: "连接失败", needs_review: "需要复核",
  cancelled: "已取消", unknown: "未知",
};

export function MobileTavern({
  tab,
  onTabChange,
  sessions,
  sessionsLoaded,
  catalog,
  choices,
  onExitWork,
  onOpenSession,
  onRefreshSessions,
  onAuthBlock,
}: {
  tab: TavernTab;
  onTabChange(next: TavernTab): void;
  sessions: SessionSummary[];
  sessionsLoaded: boolean;
  catalog: ComposerCatalog | null;
  choices: MobileChoices | null;
  onExitWork(): void;
  onOpenSession(id: string, modelId?: string | null): void;
  onRefreshSessions?: () => void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
}): React.JSX.Element {
  useLocale();
  const [library, setLibrary] = useState<TavernLibrary | null>(null);
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [panelVersion, setPanelVersion] = useState(0);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const syncTimerRef = useRef<number | null>(null);

  const refreshLibrary = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const data = await loadTavernLibrary(controller.signal);
      if (controller.signal.aborted) return;
      setLibrary(data);
      setLibraryLoaded(true);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setLibraryLoaded(true);
    }
  }, [onAuthBlock]);

  useEffect(() => {
    void refreshLibrary();
    const onVisible = () => { if (document.visibilityState === "visible") void refreshLibrary(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      abortRef.current?.abort();
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, [refreshLibrary, tab]);

  const scheduleLobbySync = useCallback(() => {
    if (tab !== "lobby") return;
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void refreshLibrary();
    }, 900);
  }, [refreshLibrary, tab]);

  useBackHandler(tab !== "stories", () => {
    if (tab === "lobby" && bodyRef.current) {
      const subBack = bodyRef.current.querySelector<HTMLButtonElement>(".xn-tavern-editor__head > .xn-tavern-icon, .xn-tavern-back");
      if (subBack && !subBack.disabled) {
        subBack.click();
        return true;
      }
    }
    onTabChange("stories");
    return true;
  });

  // Merge live Tavern sessions with Tavern playthrough metadata (character avatar, name, playthrough title).
  const storyItems = useMemo(() => {
    const bySessionId = new Map<string, SessionSummary>();
    for (const s of sessions) bySessionId.set(s.id, s);
    const charById = new Map((library?.characters ?? []).map(c => [c.id, c]));
    const seen = new Set<string>();
    const list: {
      sessionId: string; title: string; characterName: string; avatar: string | null;
      status: string; updatedAt?: string; modelId?: string | null;
    }[] = [];

    for (const pt of library?.playthroughs ?? []) {
      if (!pt.sessionId) continue;
      const live = bySessionId.get(pt.sessionId);
      const char = charById.get(pt.characterId);
      seen.add(pt.sessionId);
      list.push({
        sessionId: pt.sessionId,
        title: pt.title || live?.title || live?.task || tr("未命名故事"),
        characterName: char?.name ?? "",
        avatar: char?.avatar ?? null,
        status: live?.status ?? "idle",
        updatedAt: live?.updatedAt ?? pt.lastUsedAt,
        modelId: pt.modelId ?? null,
      });
    }
    for (const s of sessions) {
      if (seen.has(s.id)) continue;
      list.push({
        sessionId: s.id,
        title: s.title || s.task || tr("未命名故事"),
        characterName: "",
        avatar: null,
        status: s.status,
        updatedAt: s.updatedAt,
        modelId: null,
      });
    }
    list.sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0));
    return list;
  }, [sessions, library]);

  // A story starts in the desktop's default workspace with the model its save chose (else the phone's choice).
  const startStory = async (text: string, ref: TavernRef, modelId?: string | null): Promise<boolean> => {
    setError("");
    const root = catalog?.root;
    if (!root) { setError(tr("电脑上还没有选择工作区。")); return false; }
    const chosen = catalog?.models.find(model => model.configured && model.id === modelId);
    const base = chosen && choices ? { ...choices, providerId: chosen.id, model: chosen.model, effort: "" } : choices;
    if (!base) { setError(tr("电脑上还没有可用的模型，请先在电脑上配置模型。")); return false; }
    const safeBase: MobileChoices = base.permission === "yolo" ? { ...base, permission: "build" } : base;
    try {
      const result = await createSession(text, runChoices(safeBase, false), { root, plugin_ref: ref }, id => onOpenSession(id, modelId));
      if (!result.ok) {
        const block = detectPhoneAuthBlock(result.error);
        if (block && onAuthBlock) { onAuthBlock(block); return false; }
        setError(localizeMobileError(result.error));
      } else {
        void refreshLibrary();
        onRefreshSessions?.();
      }
      return result.ok;
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return false; }
      setError(localizeMobileError(cause));
      return false;
    }
  };

  const handleTransferLibraryChange = (next: TavernLibrary) => {
    setLibrary(next);
    setPanelVersion(v => v + 1);
  };

  return <div className="xn-m-tavern xn-m-tavern-space" data-testid="mobile-tavern-space">
    <header className="xn-m-bar xn-m-tavern-bar">
      <div className="xn-m-tavern-bar__brand">
        <span className="xn-m-tavern-bar__emblem" aria-hidden="true"><Sparkles size={16} /></span>
        <div className="xn-m-bar__title">
          <strong>{tr("酒馆")}</strong>
          <small>{library ? tf("{0} 角色 · {1} 世界书 · {2} 预设", [library.characters.length, library.worldbooks.length, library.presets.length]) : tr("独立角色扮演空间")}</small>
        </div>
      </div>
    </header>

    <nav className="xn-m-tavern-tabs" role="tablist" aria-label={tr("酒馆导航")}>
      <button type="button" role="tab" aria-selected={tab === "stories"} onClick={() => onTabChange("stories")}>
        <MessageSquareHeart size={15} aria-hidden="true" />
        <span>{tr("故事")}</span>
        <small>{storyItems.length}</small>
      </button>
      <button type="button" role="tab" aria-selected={tab === "lobby"} onClick={() => onTabChange("lobby")}>
        <Compass size={15} aria-hidden="true" />
        <span>{tr("大厅")}</span>
      </button>
      <button type="button" role="tab" aria-selected={tab === "transfer"} onClick={() => onTabChange("transfer")}>
        <ArrowLeftRight size={15} aria-hidden="true" />
        <span>{tr("导入导出")}</span>
      </button>
    </nav>

    {error && <p className="xn-m-error" role="alert">{error}</p>}

    <div
      ref={bodyRef}
      className="xn-m-tavern__body"
      onClickCapture={event => {
        if (tab === "lobby" && (event.target as Element | null)?.closest(".xn-tavern-button, .xn-tavern-icon, .xn-tavern-tile__star")) {
          scheduleLobbySync();
        }
      }}
      onSubmitCapture={scheduleLobbySync}
    >
      {tab === "stories" && <div className="xn-m-stories" data-testid="mobile-tavern-stories">
        <div className="xn-m-stories__quick">
          <button type="button" className="xn-m-stories__cta" onClick={() => onTabChange("lobby")}>
            <BookOpen size={16} aria-hidden="true" />
            <span>{tr("去大厅挑角色开新故事")}</span>
          </button>
          <button type="button" className="xn-m-stories__cta xn-m-stories__cta--ghost" onClick={() => onTabChange("transfer")}>
            <ArrowLeftRight size={16} aria-hidden="true" />
            <span>{tr("导入 / 导出卡与预设")}</span>
          </button>
        </div>
        {sessionsLoaded && libraryLoaded && storyItems.length === 0 ? (
          <section className="xn-m-stories__empty">
            <span className="xn-m-stories__empty-icon" aria-hidden="true"><Sparkles size={22} /></span>
            <strong>{tr("酒馆里还没有故事")}</strong>
            <p>{tr("在「大厅」挑选或新建角色开始一段角色扮演，或到「导入导出」导入你的角色卡、世界书与预设。")}</p>
          </section>
        ) : (
          <ul className="xn-m-stories__list">
            {storyItems.map(item => <li key={item.sessionId}>
              <button type="button" className="xn-m-story-card" onClick={() => onOpenSession(item.sessionId, item.modelId)}>
                <span className="xn-m-story-card__avatar" aria-hidden="true">
                  {item.avatar ? <img src={item.avatar} alt="" /> : <UserRound size={20} />}
                </span>
                <span className="xn-m-story-card__text">
                  <strong>{item.title}</strong>
                  <small>
                    {item.characterName && <span>{item.characterName}</span>}
                    <span data-status={item.status}>{tr(STATUS_LABELS[item.status] ?? item.status)}</span>
                    {item.updatedAt && <span>{formatMobileAgo(item.updatedAt)}</span>}
                  </small>
                </span>
                <Play size={16} className="xn-m-story-card__play" aria-hidden="true" />
              </button>
            </li>)}
          </ul>
        )}
      </div>}

      {tab === "lobby" && <MobileErrorBoundary resetKey={`tavern-panel-${panelVersion}`} onBack={() => onTabChange("stories")}>
        <Suspense fallback={<p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p>}>
          <TavernPanel
            key={panelVersion}
            onStart={() => onTabChange("stories")}
            onStartSession={startStory}
            onOpenSession={(id, modelId) => onOpenSession(id, modelId)}
            onExit={onExitWork}
          />
        </Suspense>
      </MobileErrorBoundary>}

      {tab === "transfer" && <MobileErrorBoundary resetKey="tavern-transfer" onBack={() => onTabChange("stories")}>
        <MobileTavernTransfer
          library={library}
          sessions={sessions}
          onLibraryChange={handleTransferLibraryChange}
          onAuthBlock={onAuthBlock}
        />
      </MobileErrorBoundary>}
    </div>
  </div>;
}
