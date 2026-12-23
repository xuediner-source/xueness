/**
 * The computer itself, seen from the phone: the model for new tasks, this week's use, its automations, and the plugins
 * that have something to open or to say. The Tavern is one of them.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Bird, BookHeart, ChevronRight, Cpu, Link2, Play, SlidersHorizontal } from "lucide-react";
import { dateText, t as tr, tf } from "../../../i18n";
import { listAutomations, runAutomation, type AutomationRecord } from "../../automation/automationApi";
import { describeCronSchedule } from "../../automation/automationModel";
import { requestGet, requestPost } from "../../sessions/sessionHttp";
import { detectPhoneAuthBlock, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { hasConnectionMenu, nativeConnection, showConnectionMenu } from "./mobileNative";

type Usage = { totals?: { sessions?: number }; tokens?: { total?: number }; dailyUsage?: { date?: string; totalTokens?: number }[] };
type Magpie = { state: string; version: string | null; bundledVersion: string; source?: "own" | "system" };
type Colab = { auth?: { authenticated?: boolean }; deployments?: { tunnelState?: string }[]; sessions?: unknown[] };
type Desk = { usage?: Usage; automations?: AutomationRecord[]; magpie?: Magpie; colab?: Colab };

const compact = (value: number): string => value >= 1_000_000 ? `${+(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}K` : String(value);
const MAGPIE: Record<string, string> = { running: "运行中", stopped: "已停止", starting: "启动中", stopping: "停止中", failed: "失败" };

function Bars({ days }: { days: readonly { date?: string; totalTokens?: number }[] }): React.JSX.Element {
  const most = Math.max(1, ...days.map(day => day.totalTokens ?? 0));
  return <div className="xn-m-bars" aria-hidden="true">{days.map((day, index) => <i key={day.date ?? index} style={{ height: `${Math.max(4, ((day.totalTokens ?? 0) / most) * 100)}%` }} data-none={day.totalTokens ? undefined : ""} />)}</div>;
}

export default function MobileDesk({ plugins, modelName, permission, stories, onModel, onTavern, onAuthBlock }: {
  plugins: ReadonlySet<string>; modelName: string | null; permission: string; stories: number;
  onModel(): void; onTavern(): void; onAuthBlock(block: PhoneAuthBlock): void;
}): React.JSX.Element {
  const [desk, setDesk] = useState<Desk>({}), [note, setNote] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState("");
  const alive = useRef(true), block = useRef(onAuthBlock);
  block.current = onAuthBlock;
  const refused = useCallback((cause: unknown) => {
    const why = detectPhoneAuthBlock(cause);
    if (why) block.current(why); else if (alive.current) setError(localizeMobileError(cause));
  }, []);
  // Each part is read on its own, so one that does not answer leaves the others standing.
  const has = (id: string): boolean => plugins.has(id), usageOn = has("usage"), automationOn = has("automation"), magpieOn = has("magpie"), colabOn = has("colab");
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController(), { signal } = controller;
    const read = <T,>(on: boolean, work: () => Promise<T>, take: (value: T) => Desk) => {
      if (on) void work().then(value => { if (!signal.aborted) setDesk(current => ({ ...current, ...take(value) })); }, cause => { if (!signal.aborted && detectPhoneAuthBlock(cause)) refused(cause); });
    };
    read(usageOn, () => requestGet<Usage>("/api/usage?range=7d", signal), usage => ({ usage }));
    read(automationOn, () => listAutomations(signal), value => ({ automations: value.automations }));
    read(magpieOn, () => requestGet<Magpie>("/api/magpie/status", signal), magpie => ({ magpie }));
    read(colabOn, () => requestGet<Colab>("/api/colab/status", signal), colab => ({ colab }));
    return () => { alive.current = false; controller.abort(); };
  }, [usageOn, automationOn, magpieOn, colabOn, refused]);

  const act = async (key: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(key); setError(""); setNote("");
    try { await work(); } catch (cause) { refused(cause); } finally { if (alive.current) setBusy(""); }
  };
  const connection = nativeConnection();
  const { usage, automations, magpie, colab } = desk, online = (colab?.deployments ?? []).filter(item => item.tunnelState === "connected").length;
  return <main className="xn-m-page" aria-label={tr("电脑")} data-testid="mobile-desk">
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    {note && <p className="xn-m-ok" role="status">{note}</p>}
    <section className="xn-m-group" aria-label={tr("新任务怎么跑")}>
      <h2>{tr("新任务怎么跑")}</h2>
      <ul><li><button type="button" className="xn-m-entry" onClick={onModel}>
        <span className="xn-m-entry__icon" aria-hidden="true"><SlidersHorizontal size={18} /></span>
        <span className="xn-m-entry__text"><strong>{modelName ?? tr("选择模型")}</strong><small>{permission}</small></span><ChevronRight size={18} aria-hidden="true" />
      </button></li></ul>
    </section>
    {usage && <section className="xn-m-group" aria-label={tr("这 7 天")}>
      <h2>{tr("这 7 天")}</h2>
      <div className="xn-m-usage"><span><strong>{compact(usage.tokens?.total ?? 0)}</strong><small>tokens</small></span><span><strong>{usage.totals?.sessions ?? 0}</strong><small>{tr("任务", "tab")}</small></span>
        {(usage.dailyUsage?.length ?? 0) > 1 && <Bars days={usage.dailyUsage!.slice(-7)} />}</div>
    </section>}
    {(has("tavern") || magpie || colab) && <section className="xn-m-group" aria-label={tr("插件")}>
      <h2>{tr("插件")}</h2>
      <ul>
        {has("tavern") && <li><button type="button" className="xn-m-entry" onClick={onTavern} data-testid="mobile-open-tavern">
          <span className="xn-m-entry__icon" aria-hidden="true"><BookHeart size={18} /></span>
          <span className="xn-m-entry__text"><strong>{tr("酒馆")}</strong><small>{stories ? tf("{0} 个故事", [stories]) : tr("和角色对话")}</small></span><ChevronRight size={18} aria-hidden="true" />
        </button></li>}
        {magpie && <li className="xn-m-entry">
          <span className="xn-m-entry__icon" aria-hidden="true"><Bird size={18} /></span>
          <span className="xn-m-entry__text"><strong>Magpie</strong><small>{[tr(MAGPIE[magpie.state] ?? magpie.state), magpie.version ?? magpie.bundledVersion].join(" · ")}</small></span>
          {magpie.source !== "system" && ["stopped", "failed"].includes(magpie.state) && <button type="button" className="xn-m-small" disabled={busy !== ""} onClick={() => void act("magpie", async () => {
            const next = await requestPost<Magpie>("/api/magpie/start", {});
            if (alive.current) setDesk(current => ({ ...current, magpie: next }));
          })}>{busy === "magpie" ? tr("启动中") : tr("启动")}</button>}
        </li>}
        {colab && <li className="xn-m-entry">
          <span className="xn-m-entry__icon" aria-hidden="true"><Cpu size={18} /></span>
          <span className="xn-m-entry__text"><strong>Google Colab</strong><small>{!colab.auth?.authenticated ? tr("未登录") : online ? tf("{0} 个模型在线", [online]) : colab.sessions?.length ? tf("{0} 个运行时", [colab.sessions.length]) : tr("空闲")}</small></span>
        </li>}
      </ul>
    </section>}
    {automations && automations.length > 0 && <section className="xn-m-group" aria-label={tr("自动化")}>
      <h2>{tr("自动化")}<small>{automations.length}</small></h2>
      <ul>{automations.slice(0, 12).map(item => <li key={item.id} className="xn-m-entry" data-off={item.enabled ? undefined : ""}>
        <span className="xn-m-entry__text"><strong>{item.name}</strong><small>{[item.enabled ? describeCronSchedule(item.schedule, tr, tf) : tr("已暂停"), item.enabled && item.nextRunAt ? tf("下次 {0}", [dateText(item.nextRunAt > 1e12 ? item.nextRunAt : item.nextRunAt * 1000, "full")]) : ""].filter(Boolean).join(" · ")}</small></span>
        {item.approved && <button type="button" className="xn-m-small" disabled={busy !== ""} aria-label={`${tr("现在运行")} · ${item.name}`} onClick={() => void act(item.id, async () => { await runAutomation(item.id); if (alive.current) setNote(tf("已开始运行「{0}」。", [item.name])); })}><Play size={14} aria-hidden="true" />{tr("运行")}</button>}
      </li>)}</ul>
    </section>}
    {hasConnectionMenu() ? <section className="xn-m-group" aria-label={tr("连接")}>
      <h2>{tr("连接")}</h2>
      <ul><li><button type="button" className="xn-m-entry" onClick={showConnectionMenu}>
        <span className="xn-m-entry__icon" aria-hidden="true"><Link2 size={18} /></span>
        <span className="xn-m-entry__text"><strong>{connection?.name ?? window.location.hostname}</strong>
          <small>{connection ? [connection.network, connection.update ? tf("新版本 {0}", [connection.update]) : `v${connection.app}`].filter(Boolean).join(" · ") : window.location.hostname}</small></span>
        <ChevronRight size={18} aria-hidden="true" />
      </button></li></ul>
    </section> : <p className="xn-m-host">{tf("已连接到 {0}", [window.location.hostname])}</p>}
  </main>;
}
