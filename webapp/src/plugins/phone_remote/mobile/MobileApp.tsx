/**
 * The phone page: the desktop's conversations as a list, one conversation at a time, a sheet for the model,
 * thinking effort and permission mode, and the Tavern when that plugin is installed. Every action is the
 * desktop's own API, so the phone sees exactly what the desktop sees.
 */
import React, { useCallback, useEffect, useState } from "react";
import { t as tr, tf } from "../../../i18n";
import { loadSidebarSessions } from "../../sessions/sessionsIndex";
import { requestGet } from "../../sessions/sessionHttp";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import { effectiveChoices, loadCatalog, readChoices, saveChoices, type ComposerCatalog, type MobileChoices } from "./mobileApi";
import { MobileChat } from "./MobileChat";
import { MobileControls } from "./MobileControls";
import { MobileTavern } from "./MobileTavern";

type Route = { view: "list" } | { view: "chat"; id: string | null } | { view: "tavern" };
const STATUS: Record<string, string> = { running: "运行中", pending: "等待中", completed: "已完成", interrupted: "已中断", failed: "失败", stopped: "已停止",
  paused: "已暂停", idle: "空闲", waiting: "等待你", cancelled: "已取消" };

function ago(iso?: string): string {
  if (!iso) return "";
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return tr("刚刚");
  if (seconds < 3600) return tf("{0} 分钟前", [Math.floor(seconds / 60)]);
  if (seconds < 86400) return tf("{0} 小时前", [Math.floor(seconds / 3600)]);
  return new Date(iso).toLocaleDateString();
}

export function MobileApp(): React.JSX.Element {
  const [route, setRoute] = useState<Route>({ view: "list" });
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [catalog, setCatalog] = useState<ComposerCatalog | null>(null);
  const [choices, setChoicesState] = useState<MobileChoices | null>(null);
  const [plugins, setPlugins] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState(false);

  const setChoices = (next: MobileChoices) => { setChoicesState(next); saveChoices(next); };
  const refreshSessions = useCallback(async () => {
    const result = await loadSidebarSessions([]);
    if (result.ok) { setSessions(result.value); setError(""); } else setError(result.error);
  }, []);
  useEffect(() => {
    void loadCatalog().then(value => { setCatalog(value); setChoicesState(effectiveChoices(value, readChoices())); }).catch(cause => setError(String(cause instanceof Error ? cause.message : cause)));
    void requestGet<{ plugins?: { id: string; effective?: boolean }[] }>("/api/plugins").then(value => setPlugins(new Set((value.plugins ?? []).filter(item => item.effective).map(item => item.id)))).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (route.view !== "list") return undefined;
    void refreshSessions();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refreshSessions(); }, 5000);
    return () => clearInterval(timer);
  }, [route.view, refreshSessions]);

  const model = catalog?.models.find(item => item.id === choices?.providerId && item.model === choices?.model);
  const modelButton = <button type="button" className="xn-m-chip" onClick={() => setSheet(true)} aria-label={tr("模型与权限")}>
    {model ? model.name : tr("选择模型")}{choices?.permission === "yolo" ? " · " + tr("完全访问") : ""}
  </button>;

  return <div className="xn-m-app">
    {route.view === "list" && <>
      <header className="xn-m-bar">
        <strong className="xn-m-bar__title">Xueness</strong>
        <div className="xn-m-bar__actions">
          {modelButton}
          {plugins.has("tavern") && <button type="button" className="xn-m-chip" onClick={() => setRoute({ view: "tavern" })}>{tr("酒馆")}</button>}
        </div>
      </header>
      {error && <p className="xn-m-error" role="alert">{error}</p>}
      <main className="xn-m-list" aria-label={tr("会话")}>
        <button type="button" className="xn-m-new" onClick={() => setRoute({ view: "chat", id: null })}>＋ {tr("新对话")}</button>
        {sessions.length === 0 && <p className="xn-m-muted">{tr("电脑上还没有会话。")}</p>}
        <ul>
          {sessions.map(item => <li key={item.id}>
            <button type="button" onClick={() => setRoute({ view: "chat", id: item.id })}>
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
    {route.view === "chat" && <MobileChat key={route.id ?? "new"} sessionId={route.id} catalog={catalog} choices={choices}
      onBack={() => setRoute({ view: "list" })} onCreated={id => setRoute({ view: "chat", id })} onControls={() => setSheet(true)} modelLabel={model?.name ?? null}
      onTavern={() => setRoute({ view: "tavern" })} />}
    {route.view === "tavern" && <MobileTavern catalog={catalog} choices={choices} onBack={() => setRoute({ view: "list" })} onOpenSession={id => setRoute({ view: "chat", id })} />}
    {sheet && <MobileControls catalog={catalog} choices={choices} sessionId={route.view === "chat" ? route.id : null}
      onChange={setChoices} onClose={() => setSheet(false)} />}
  </div>;
}
