/**
 * The phone page: this computer's Xueness in the hand. Three tabs share the bottom bar with the button for a new
 * task: what happens now (with the approvals that wait), every task by project, and the computer itself, where the
 * Tavern is one of the plugins to open. Every action uses the desktop's own API.
 */
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Atom, ListTree, Monitor, Plus } from "lucide-react";
import { t as tr, useLocale } from "../../../i18n";
import {
  detectPhoneAuthBlock, effectiveChoices, loadCatalog, loadDefaultModel, loadMobilePlugins,
  loadMobileSessions, loadMobileSettings, localizeMobileError, readChoices, saveChoices,
  type ComposerCatalog, type MobileChoices, type PermissionMode, type PhoneAuthBlock,
} from "./mobileApi";
import { MobileChat } from "./MobileChat";
import { MobileControls, MobileErrorBoundary, permissionLabel } from "./MobileControls";
import { MobileNow, MobileTasks } from "./MobileHome";
import { useBackHandler } from "./mobileBackStack";
import { followPageColors } from "./mobileNative";
import { useMobileNav, type HomeTab } from "./mobileNav";
import { phoneOverview, taskState, type PhoneTask, type TaskFilter } from "./mobileOverview";
import type { TavernTab } from "./phonePluginHost";

const MobileDesk = lazy(() => import("./MobileDesk"));
// The Tavern package draws the Tavern space; its host module (conversation renderer included) loads with it.
const MobileTavern = lazy(() => import("./phonePluginHost").then(host => host.loadMobileTavern()).then(component => ({ default: component })));

const TABS: readonly { id: HomeTab; label: string; title: string; icon: typeof Atom }[] = [
  { id: "now", label: "现在", title: "Xueness", icon: Atom }, { id: "tasks", label: "任务", title: "任务", icon: ListTree }, { id: "desk", label: "电脑", title: "电脑", icon: Monitor },
];

export function MobileApp({
  onHydrateSettings,
}: {
  onHydrateSettings?: (settings: Record<string, Record<string, unknown>>) => void;
} = {}): React.JSX.Element {
  useLocale();
  const nav = useMobileNav(), { route, sheet, chatNonce, routeRef, sheetRef, chatNonceRef } = nav;
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [sessions, setSessions] = useState<PhoneTask[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [catalog, setCatalog] = useState<ComposerCatalog | null>(null);
  const [choices, setChoicesState] = useState<MobileChoices | null>(null);
  const [plugins, setPlugins] = useState<Set<string>>(() => new Set());
  const [listError, setListError] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [authBlock, setAuthBlock] = useState<PhoneAuthBlock | null>(null);
  const [confirmedYolo, setConfirmedYolo] = useState<Set<string>>(() => new Set());
  const [sessionPerms, setSessionPerms] = useState<Record<string, PermissionMode>>({});

  const authBlockedRef = useRef(false);
  const sessionsRef = useRef<PhoneTask[]>([]); sessionsRef.current = sessions;
  const listInFlightRef = useRef(false);
  const listAbortRef = useRef<AbortController | null>(null);
  const metaAbortRef = useRef<AbortController | null>(null);
  const handleAuthBlock = useCallback((block: PhoneAuthBlock) => {
    authBlockedRef.current = true;
    listAbortRef.current?.abort(); metaAbortRef.current?.abort();
    setAuthBlock(block);
  }, []);

  const { push, replace, settle, pop, home, tavernTab } = nav;
  const openTask = useCallback((id: string | null) => push({ view: "chat", id }, false, chatNonceRef.current + 1), [push, chatNonceRef]);
  const openTavern = useCallback((tab: TavernTab = tavernTab()) => {
    const at = routeRef.current.view;
    if (at === "home") push({ view: "tavern", tab }, false);
    else if (at === "tavern") replace({ view: "tavern", tab });
    // From a story the library lies one page above home, wherever the story was opened from.
    else settle({ view: "tavern", tab }, 1);
  }, [push, replace, settle, tavernTab, routeRef]);
  const openStory = useCallback((id: string, modelId?: string | null) => {
    const picked = modelId ? catalog?.models.find(item => item.configured && item.id === modelId) : undefined;
    if (picked) setChoicesState(current => current ? { ...current, providerId: picked.id, model: picked.model } : current);
    const at = routeRef.current, nonce = chatNonceRef.current + 1;
    if (at.view === "tavern-chat" && at.id === id) return;
    if (at.view === "tavern-chat") replace({ view: "tavern-chat", id }, false, nonce); else push({ view: "tavern-chat", id }, false, nonce);
  }, [catalog, push, replace, routeRef, chatNonceRef]);
  const showTab = useCallback((tab: HomeTab) => { if (routeRef.current.view === "home") replace({ view: "home", tab }); else home(tab); }, [replace, home, routeRef]);
  const leaveTask = useCallback(() => {
    if (routeRef.current.view === "chat" && routeRef.current.id === null) {
      setConfirmedYolo(current => { if (!current.has("new")) return current; const next = new Set(current); next.delete("new"); return next; });
    }
    pop(() => replace({ view: "home", tab: "now" }));
  }, [pop, replace, routeRef]);
  const openSheet = useCallback(() => { if (!sheetRef.current) push(routeRef.current, true); }, [push, routeRef, sheetRef]);
  const closeSheet = useCallback(() => { if (sheetRef.current) pop(() => replace(routeRef.current)); }, [pop, replace, routeRef, sheetRef]);

  useBackHandler(true, () => {
    const at = routeRef.current;
    if (sheetRef.current) closeSheet();
    else if (at.view !== "home") leaveTask();
    else if (at.tab !== "now") showTab("now");
    else return false;
    return true;
  });

  const handleCreated = useCallback((id: string) => {
    setConfirmedYolo(current => {
      if (!current.has("new")) return current;
      const next = new Set(current);
      next.delete("new");
      next.add(id);
      setSessionPerms(perms => ({ ...perms, [id]: "yolo" }));
      return next;
    });
    replace({ view: "chat", id }, false, chatNonceRef.current);
  }, [replace, chatNonceRef]);

  const loadMeta = useCallback(async () => {
    if (authBlockedRef.current) return;
    metaAbortRef.current?.abort();
    const controller = new AbortController();
    metaAbortRef.current = controller;
    const [catalogRes, defaultRes, pluginsRes, settingsRes] = await Promise.allSettled([
      loadCatalog(undefined, undefined, controller.signal),
      loadDefaultModel(controller.signal),
      loadMobilePlugins(controller.signal),
      loadMobileSettings(controller.signal),
    ]);
    if (controller.signal.aborted || authBlockedRef.current) return;
    for (const outcome of [catalogRes, defaultRes, pluginsRes, settingsRes]) {
      if (outcome.status === "rejected") {
        const block = detectPhoneAuthBlock(outcome.reason);
        if (block) { handleAuthBlock(block); return; }
      }
    }
    if (settingsRes.status === "fulfilled") onHydrateSettings?.(settingsRes.value);
    if (pluginsRes.status === "fulfilled") setPlugins(pluginsRes.value);
    if (catalogRes.status === "fulfilled") {
      const defaultSelection = defaultRes.status === "fulfilled" ? defaultRes.value : null;
      setCatalog(catalogRes.value);
      setCatalogError("");
      setChoicesState(current => current ?? effectiveChoices(catalogRes.value, readChoices(), defaultSelection));
    } else {
      setCatalogError(localizeMobileError(catalogRes.reason));
    }
  }, [handleAuthBlock, onHydrateSettings]);

  const refreshSessions = useCallback(async () => {
    if (authBlockedRef.current || listInFlightRef.current) return;
    listInFlightRef.current = true;
    const controller = new AbortController();
    listAbortRef.current = controller;
    try {
      const result = await loadMobileSessions(sessionsRef.current, controller.signal);
      if (controller.signal.aborted || authBlockedRef.current) return;
      if (result.ok) {
        setSessions(result.value);
        setSessionsLoaded(true);
        setListError("");
      } else {
        const block = detectPhoneAuthBlock(result.error);
        if (block) { handleAuthBlock(block); return; }
        setListError(localizeMobileError(result.error));
      }
    } catch (cause) {
      if (controller.signal.aborted || authBlockedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block) { handleAuthBlock(block); return; }
      setListError(localizeMobileError(cause));
    } finally {
      if (listAbortRef.current === controller) listAbortRef.current = null;
      listInFlightRef.current = false;
    }
  }, [handleAuthBlock]);

  useEffect(() => {
    void loadMeta();
    return () => { metaAbortRef.current?.abort(); listAbortRef.current?.abort(); };
  }, [loadMeta]);

  const page = useRef<HTMLDivElement>(null);
  useEffect(() => page.current ? followPageColors(page.current) : undefined, []);

  const onTopList = route.view === "home" || route.view === "tavern";
  useEffect(() => {
    if (authBlock || !onTopList) return undefined;
    void refreshSessions();
    const timer = setInterval(() => {
      if (!authBlockedRef.current && document.visibilityState === "visible") void refreshSessions();
    }, 5000);
    const onResume = () => {
      if (authBlockedRef.current || document.visibilityState !== "visible") return;
      void refreshSessions();
      if (!catalog || catalogError) void loadMeta();
    };
    window.addEventListener("online", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onResume);
      document.removeEventListener("visibilitychange", onResume);
      listAbortRef.current?.abort();
    };
  }, [authBlock, onTopList, refreshSessions, catalog, catalogError, loadMeta]);

  useEffect(() => {
    if (sheet && (!catalog || catalogError) && !authBlockedRef.current) void loadMeta();
  }, [sheet, catalog, catalogError, loadMeta]);

  const tavernEffective = plugins.has("tavern");
  useEffect(() => {
    if (plugins.size && !tavernEffective && (route.view === "tavern" || route.view === "tavern-chat")) home();
  }, [plugins, tavernEffective, route.view, home]);

  // Stories are listed in the Tavern; one that waits for the user still belongs on the first page.
  const tasks = useMemo(() => tavernEffective ? sessions.filter(item => item.plugin !== "tavern" || taskState(item) === "waiting") : sessions, [sessions, tavernEffective]);
  const waiting = useMemo(() => phoneOverview(tasks).waiting.length, [tasks]);
  const tavernSessions = useMemo(() => (tavernEffective ? sessions.filter(item => item.plugin === "tavern") : []), [sessions, tavernEffective]);

  const activeSessionId = route.view === "chat" ? route.id : route.view === "tavern-chat" ? route.id : null;
  const activeScopeKey = activeSessionId ?? "new";
  const activeSessionPerm = activeSessionId ? sessionPerms[activeSessionId] : undefined;
  const scopedPermission: PermissionMode = activeSessionId
    ? (activeSessionPerm ?? (confirmedYolo.has(activeSessionId) ? "yolo" : (choices?.permission === "yolo" ? "build" : choices?.permission ?? "build")))
    : (confirmedYolo.has("new") ? "yolo" : (choices?.permission === "yolo" ? "build" : choices?.permission ?? "build"));
  const scopedChoices: MobileChoices | null = choices ? { ...choices, permission: scopedPermission } : null;

  const updateChoices = useCallback((next: MobileChoices, isConfirmedYolo = false) => {
    const scopeKey = routeRef.current.view === "chat" && routeRef.current.id ? routeRef.current.id : "new";
    setChoicesState(current => ({
      ...next,
      permission: next.permission === "yolo" ? (current?.permission && current.permission !== "yolo" ? current.permission : "build") : next.permission,
    }));
    saveChoices(next);
    setConfirmedYolo(current => {
      const updated = new Set(current);
      if (next.permission === "yolo" && isConfirmedYolo) updated.add(scopeKey);
      else if (next.permission !== "yolo") updated.delete(scopeKey);
      return updated;
    });
    if (routeRef.current.view === "chat" && routeRef.current.id) {
      const sid = routeRef.current.id;
      setSessionPerms(current => ({ ...current, [sid]: next.permission }));
    }
  }, [routeRef]);

  const syncSessionPermission = useCallback((id: string, mode: PermissionMode) => {
    setSessionPerms(current => (current[id] === mode ? current : { ...current, [id]: mode }));
  }, []);

  if (authBlock) {
    const heading = authBlock.kind === "revoked" ? tr("手机连接已失效") : authBlock.kind === "paused" ? tr("连接已暂时暂停") : tr("手机遥控已关闭");
    const description = authBlock.kind === "revoked"
      ? tr("这台手机尚未配对或已在电脑端被移除。请点击下方按钮重新配对。")
      : authBlock.kind === "paused"
        ? tr("尝试失败次数过多，电脑端已暂停此来源 10 分钟。请稍候再重新连接。")
        : tr("电脑端已关闭手机遥控或会话功能。请在电脑的「设置 → 插件」重新启用后再试。");
    return <div className="xn-m-app">
      <header className="xn-m-bar"><strong className="xn-m-bar__title">Xueness</strong></header>
      <main className="xn-m-recovery">
        <section className="xn-m-recovery__card" role="alert">
          <strong>{heading}</strong>
          <p className="xn-m-note">{description}</p>
          <div className="xn-m-card__actions">
            <button type="button" className="xn-m-primary" onClick={() => window.location.reload()}>
              {authBlock.kind === "revoked" ? tr("重新配对") : tr("重新连接")}
            </button>
          </div>
        </section>
      </main>
    </div>;
  }

  const model = catalog?.models.find(item => item.id === choices?.providerId && item.model === choices?.model);
  const open = (item: PhoneTask) => item.plugin === "tavern" && tavernEffective ? openStory(item.id) : openTask(item.id);
  const tab = route.view === "home" ? route.tab : null, offline = Boolean(listError);

  return <div ref={page} className={`xn-m-app${onTopList ? " xn-m-app--with-nav" : ""}`}>
    {tab && <>
      <header className="xn-m-bar">
        <h1 className="xn-m-bar__title">{tr(TABS.find(item => item.id === tab)!.title, "tab")}</h1>
        {scopedPermission === "yolo" && <span className="xn-m-yolo-badge" role="status">{tr("完全访问")}</span>}
      </header>
      {listError && <p className="xn-m-error" role="alert">{listError}</p>}
      {catalogError && !listError && <p className="xn-m-error" role="alert">{catalogError}</p>}
      {tab === "now" ? <MobileNow tasks={tasks} loaded={sessionsLoaded} offline={offline} modelName={model?.name ?? null} choices={scopedChoices} onOpen={open}
          onNew={() => openTask(null)} onAll={next => { setFilter(next); showTab("tasks"); }} onAnswered={() => void refreshSessions()} onAuthBlock={handleAuthBlock} />
        : tab === "tasks" ? <MobileTasks tasks={tasks} loaded={sessionsLoaded} filter={filter} onFilter={setFilter} onOpen={open} />
        : <Suspense fallback={<p className="xn-m-muted" role="status">{tr("正在加载…")}</p>}><MobileDesk plugins={plugins} modelName={model?.name ?? null} permission={permissionLabel(scopedPermission)}
            stories={tavernSessions.length} onModel={openSheet} onTavern={() => openTavern()} onAuthBlock={handleAuthBlock} /></Suspense>}
    </>}

    {(route.view === "chat" || (route.view === "tavern-chat" && tavernEffective)) && <MobileErrorBoundary resetKey={`${route.view}-${chatNonce}`} onBack={leaveTask}>
      <MobileChat key={chatNonce} space={route.view === "tavern-chat" ? "tavern" : "work"} sessionId={route.id}
        catalog={catalog} choices={scopedChoices} yoloConfirmed={route.view === "chat" && confirmedYolo.has(activeScopeKey)}
        modelLabel={model?.name ?? null} effectivePluginIds={plugins} stories={tavernSessions}
        onBack={leaveTask} onCreated={route.view === "tavern-chat" ? id => openStory(id) : handleCreated}
        onControls={openSheet} onOpenTavernSession={openStory} onTavernLibrary={() => openTavern("lobby")} onExitTavern={() => home()}
        onSessionPermission={syncSessionPermission} onUpdateChoices={updateChoices}
        onRefreshSessions={() => void refreshSessions()} onAuthBlock={handleAuthBlock} />
    </MobileErrorBoundary>}

    {route.view === "tavern" && tavernEffective && <MobileErrorBoundary resetKey="tavern-space" onBack={() => home()}>
      <Suspense fallback={<div className="xn-m-chat"><p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p></div>}>
      <MobileTavern tab={route.tab} onTabChange={next => replace({ view: "tavern", tab: next })}
        sessions={tavernSessions} sessionsLoaded={sessionsLoaded} catalog={catalog} choices={scopedChoices}
        onExitWork={() => home()} onOpenSession={openStory} onRefreshSessions={() => void refreshSessions()} onAuthBlock={handleAuthBlock} />
      </Suspense>
    </MobileErrorBoundary>}

    {onTopList && <nav className="xn-m-nav" aria-label={tr("导航")} data-testid="mobile-nav">
      {TABS.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-current={tab === id ? "page" : undefined} onClick={() => showTab(id)}>
        <Icon size={20} aria-hidden="true" /><span>{tr(label, "tab")}</span>{id === "now" && waiting > 0 && <small aria-label={`${tr("等你")} ${waiting}`}>{waiting}</small>}
      </button>)}
      <button type="button" className="xn-m-nav__new" onClick={() => openTask(null)} aria-label={tr("新任务")}><Plus size={22} aria-hidden="true" /></button>
    </nav>}

    {sheet && <MobileControls catalog={catalog} choices={scopedChoices} sessionId={activeSessionId}
      sessionPermission={activeSessionPerm ?? null} catalogError={catalogError} onRetryCatalog={() => void loadMeta()}
      onChange={updateChoices} onAuthBlock={handleAuthBlock} onClose={closeSheet} />}
  </div>;
}
