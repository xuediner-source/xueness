/**
 * The phone page: the desktop's conversations as a list, one conversation at a time, a sheet for the model,
 * thinking effort and permission mode, and the Tavern when that plugin is installed. Every action is the
 * desktop's own API, so the phone sees exactly what the desktop sees.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { t as tr, tf, useLocale } from "../../../i18n";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import {
  detectPhoneAuthBlock,
  effectiveChoices,
  loadCatalog,
  loadDefaultModel,
  loadMobilePlugins,
  loadMobileSessions,
  loadMobileSettings,
  localizeMobileError,
  readChoices,
  saveChoices,
  type ComposerCatalog,
  type MobileChoices,
  type PermissionMode,
  type PhoneAuthBlock,
} from "./mobileApi";
import { MobileChat } from "./MobileChat";
import { MobileControls, MobileErrorBoundary } from "./MobileControls";
import { MobileTavern } from "./MobileTavern";

type Route = { view: "list" } | { view: "chat"; id: string | null } | { view: "tavern" };
type NavState = { xnMobile: true; depth: number; route: Route; sheet: boolean; chatNonce: number };

const STATUS: Record<string, string> = {
  running: "运行中", pending: "等待中", stopping: "正在停止", queued: "已排队", completed: "已完成",
  interrupted: "已中断", failed: "失败", stopped: "已停止", paused: "已暂停", idle: "空闲",
  waiting: "等待你", awaiting_user: "等待你", provider_error: "连接失败", needs_review: "需要复核",
  cancelled: "已取消", unknown: "未知",
};

function ago(iso?: string): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const seconds = Math.max(0, (Date.now() - parsed) / 1000);
  if (seconds < 60) return tr("刚刚");
  if (seconds < 3600) return tf("{0} 分钟前", [Math.floor(seconds / 60)]);
  if (seconds < 86400) return tf("{0} 小时前", [Math.floor(seconds / 3600)]);
  return new Date(parsed).toLocaleDateString();
}

export function MobileApp({
  onHydrateSettings,
}: {
  onHydrateSettings?: (settings: Record<string, Record<string, unknown>>) => void;
} = {}): React.JSX.Element {
  useLocale();
  const [route, setRoute] = useState<Route>({ view: "list" });
  const [chatNonce, setChatNonce] = useState(0);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [catalog, setCatalog] = useState<ComposerCatalog | null>(null);
  const [choices, setChoicesState] = useState<MobileChoices | null>(null);
  const [plugins, setPlugins] = useState<Set<string>>(() => new Set());
  const [listError, setListError] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [sheet, setSheet] = useState(false);
  const [authBlock, setAuthBlock] = useState<PhoneAuthBlock | null>(null);
  const [confirmedYolo, setConfirmedYolo] = useState<Set<string>>(() => new Set());
  const [sessionPerms, setSessionPerms] = useState<Record<string, PermissionMode>>({});

  const authBlockedRef = useRef(false);
  const sessionsRef = useRef<SessionSummary[]>([]);
  sessionsRef.current = sessions;
  const listInFlightRef = useRef(false);
  const listAbortRef = useRef<AbortController | null>(null);
  const metaAbortRef = useRef<AbortController | null>(null);
  const depthRef = useRef(0);
  const routeRef = useRef<Route>(route);
  routeRef.current = route;
  const chatNonceRef = useRef(chatNonce);
  chatNonceRef.current = chatNonce;

  const handleAuthBlock = useCallback((block: PhoneAuthBlock) => {
    authBlockedRef.current = true;
    listAbortRef.current?.abort();
    metaAbortRef.current?.abort();
    setAuthBlock(block);
    setSheet(false);
  }, []);

  // Sync route and sheet with browser history so Android Back closes sheet first, then returns to list.
  useEffect(() => {
    const initial: NavState = { xnMobile: true, depth: 0, route: { view: "list" }, sheet: false, chatNonce: 0 };
    try { window.history.replaceState(initial, ""); } catch { /* ignore */ }
    const onPop = (event: PopStateEvent) => {
      const state = event.state as Partial<NavState> | null;
      if (state && state.xnMobile && state.route) {
        depthRef.current = typeof state.depth === "number" ? state.depth : 0;
        setRoute(state.route);
        setSheet(Boolean(state.sheet));
        if (typeof state.chatNonce === "number") setChatNonce(state.chatNonce);
      } else {
        depthRef.current = 0;
        setSheet(false);
        setRoute({ view: "list" });
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const pushNav = useCallback((nextRoute: Route, nextSheet: boolean, nextNonce = chatNonceRef.current) => {
    const nextDepth = depthRef.current + 1;
    depthRef.current = nextDepth;
    setRoute(nextRoute);
    setSheet(nextSheet);
    setChatNonce(nextNonce);
    try {
      window.history.pushState({ xnMobile: true, depth: nextDepth, route: nextRoute, sheet: nextSheet, chatNonce: nextNonce } satisfies NavState, "");
    } catch { /* ignore */ }
  }, []);

  const popNav = useCallback((fallback: () => void) => {
    if (depthRef.current > 0) {
      window.history.back();
    } else {
      fallback();
    }
  }, []);

  const openChat = useCallback((id: string | null) => {
    const nextNonce = chatNonceRef.current + 1;
    pushNav({ view: "chat", id }, false, nextNonce);
  }, [pushNav]);

  const openTavern = useCallback(() => pushNav({ view: "tavern" }, false), [pushNav]);
  const goBackFromSubscreen = useCallback(() => {
    if (routeRef.current.view === "chat" && routeRef.current.id === null) {
      setConfirmedYolo(current => { if (!current.has("new")) return current; const next = new Set(current); next.delete("new"); return next; });
    }
    popNav(() => { setSheet(false); setRoute({ view: "list" }); });
  }, [popNav]);

  const openSheet = useCallback(() => {
    if (sheet) return;
    pushNav(routeRef.current, true);
  }, [pushNav, sheet]);

  const closeSheet = useCallback(() => {
    if (!sheet) return;
    popNav(() => setSheet(false));
  }, [popNav, sheet]);

  // Transitioning a new chat to its server-assigned ID keeps the same MobileChat instance mounted.
  const handleCreated = useCallback((id: string) => {
    setConfirmedYolo(current => {
      if (!current.has("new")) return current;
      const next = new Set(current);
      next.delete("new");
      next.add(id);
      setSessionPerms(perms => ({ ...perms, [id]: "yolo" }));
      return next;
    });
    const nextRoute: Route = { view: "chat", id };
    setRoute(nextRoute);
    try {
      window.history.replaceState({ xnMobile: true, depth: depthRef.current, route: nextRoute, sheet: false, chatNonce: chatNonceRef.current } satisfies NavState, "");
    } catch { /* ignore */ }
  }, []);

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

  useEffect(() => {
    if (authBlock || route.view !== "list") return undefined;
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
  }, [authBlock, route.view, refreshSessions, catalog, catalogError, loadMeta]);

  useEffect(() => {
    if (sheet && (!catalog || catalogError) && !authBlockedRef.current) void loadMeta();
  }, [sheet, catalog, catalogError, loadMeta]);

  const activeSessionId = route.view === "chat" ? route.id : null;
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
  }, []);

  const syncSessionPermission = useCallback((id: string, mode: PermissionMode) => {
    setSessionPerms(current => (current[id] === mode ? current : { ...current, [id]: mode }));
  }, []);

  if (authBlock) {
    const heading = authBlock.kind === "revoked"
      ? tr("手机连接已失效")
      : authBlock.kind === "paused"
        ? tr("连接已暂时暂停")
        : tr("手机遥控已关闭");
    const description = authBlock.kind === "revoked"
      ? tr("这台手机尚未配对或已在电脑端被移除。请点击下方按钮重新配对。")
      : authBlock.kind === "paused"
        ? tr("尝试失败次数过多，电脑端已暂停此来源 10 分钟。请稍候再重新连接。")
        : tr("电脑端已关闭手机遥控或会话功能。请在电脑的「设置 → 插件」重新启用后再试。");
    const actionLabel = authBlock.kind === "revoked" ? tr("重新配对") : tr("重新连接");
    return <div className="xn-m-app">
      <header className="xn-m-bar"><strong className="xn-m-bar__title">Xueness</strong></header>
      <main className="xn-m-recovery">
        <section className="xn-m-recovery__card" role="alert">
          <strong>{heading}</strong>
          <p className="xn-m-note">{description}</p>
          <div className="xn-m-card__actions">
            <button type="button" className="xn-m-primary" onClick={() => window.location.reload()}>{actionLabel}</button>
          </div>
        </section>
      </main>
    </div>;
  }

  const model = catalog?.models.find(item => item.id === choices?.providerId && item.model === choices?.model);
  const modelButton = <button type="button" className="xn-m-chip" onClick={openSheet} aria-label={tr("模型与权限")}>
    {model ? model.name : tr("选择模型")}{scopedPermission === "yolo" ? ` · ${tr("完全访问")}` : ""}
  </button>;

  return <div className="xn-m-app">
    {route.view === "list" && <>
      <header className="xn-m-bar">
        <strong className="xn-m-bar__title">Xueness</strong>
        <div className="xn-m-bar__actions">
          {modelButton}
          {plugins.has("tavern") && <button type="button" className="xn-m-chip" onClick={openTavern}>{tr("酒馆")}</button>}
        </div>
      </header>
      {listError && <p className="xn-m-error" role="alert">{listError}</p>}
      {catalogError && !listError && <p className="xn-m-error" role="alert">{catalogError}</p>}
      <main className="xn-m-list" aria-label={tr("会话")}>
        <button type="button" className="xn-m-new" onClick={() => openChat(null)}>＋ {tr("新对话")}</button>
        {sessionsLoaded && !listError && sessions.length === 0 && <p className="xn-m-muted">{tr("电脑上还没有会话。")}</p>}
        <ul>
          {sessions.map(item => <li key={item.id}>
            <button type="button" onClick={() => openChat(item.id)}>
              <span className="xn-m-list__title">{item.title || item.task || tr("未命名会话")}</span>
              <span className="xn-m-list__meta">
                {item.plugin === "tavern" && <span className="xn-m-tag">{tr("酒馆")}</span>}
                <span data-status={item.status}>{tr(STATUS[item.status] ?? item.status)}</span>
                <span>{ago(item.updatedAt)}</span>
              </span>
            </button>
          </li>)}
        </ul>
      </main>
    </>}
    {route.view === "chat" && <MobileErrorBoundary resetKey={`chat-${chatNonce}`} onBack={goBackFromSubscreen}>
      <MobileChat
        key={chatNonce}
        sessionId={route.id}
        catalog={catalog}
        choices={scopedChoices}
        yoloConfirmed={confirmedYolo.has(activeScopeKey)}
        modelLabel={model?.name ?? null}
        tavernEffective={plugins.has("tavern")}
        filesEffective={plugins.has("files")}
        onBack={goBackFromSubscreen}
        onCreated={handleCreated}
        onControls={openSheet}
        onTavern={openTavern}
        onSessionPermission={syncSessionPermission}
        onAuthBlock={handleAuthBlock}
      />
    </MobileErrorBoundary>}
    {route.view === "tavern" && <MobileErrorBoundary resetKey="tavern-view" onBack={goBackFromSubscreen}>
      <MobileTavern
        catalog={catalog}
        choices={scopedChoices}
        onBack={goBackFromSubscreen}
        onOpenSession={id => openChat(id)}
        onAuthBlock={handleAuthBlock}
      />
    </MobileErrorBoundary>}
    {sheet && <MobileControls
      catalog={catalog}
      choices={scopedChoices}
      sessionId={activeSessionId}
      sessionPermission={activeSessionPerm ?? null}
      catalogError={catalogError}
      onRetryCatalog={() => void loadMeta()}
      onChange={updateChoices}
      onAuthBlock={handleAuthBlock}
      onClose={closeSheet}
    />}
  </div>;
}
