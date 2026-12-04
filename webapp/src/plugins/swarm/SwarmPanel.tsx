/**
 * The Swarm pane for the current conversation: top operational header,
 * compact attention banner, underline tab strip with live counts, and
 * cross-tab navigation across Overview (default), Board, Members, and Graph.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { t as tr, tf, useLocale } from "../../i18n";
import { ConfirmActionDialog } from "../shared";
import { SwarmBoard } from "./SwarmBoard";
import { SwarmGraph } from "./SwarmGraph";
import { COORDINATOR_GLYPH } from "./swarmGlyphs";
import { SwarmMembers } from "./SwarmMembers";
import { SwarmOverview } from "./SwarmOverview";
import {
  canResume, canStop, listSwarms, readBoard, readSwarm, resumeSwarm, stopSwarm, STATUS_LABELS,
  type BoardPost, type SwarmDetail, type SwarmSummary,
} from "./swarmApi";
import "./swarm.css";

type Tab = "overview" | "board" | "members" | "graph";
const POLL_MS = 2000;
const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const PAUSE_REASONS: Record<string, string> = {
  server_restart: "Xueness 重启或运行它的进程已结束",
  plugin_disabled: "蜂群插件被关闭",
  wall_clock: "达到总时长上限",
  idle: "全员停下且协调者没有结束",
  coordinator_quota: "协调者触及限额或速率限制",
  coordinator_error: "协调者运行出错",
  coordinator_unavailable: "协调者不可用或已达到轮次上限",
};

export function SwarmPanel({ enabled, sessionId }: { enabled: boolean; sessionId: string | null }): React.JSX.Element {
  useLocale();
  const [swarms, setSwarms] = useState<SwarmSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<SwarmDetail | null>(null);
  const [running, setRunning] = useState<string[]>([]);
  const [posts, setPosts] = useState<BoardPost[]>([]);
  const [tab, setTab] = useState<Tab>("overview");
  const [focusSeq, setFocusSeq] = useState<{ seq: number; n: number } | null>(null);
  const [focusMember, setFocusMember] = useState<{ name: string; n: number } | null>(null);
  const [boardMemberFilter, setBoardMemberFilter] = useState<{ name: string; n: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const lastSeq = useRef(0);
  const refreshInFlightRef = useRef(false);
  const shouldPollRef = useRef(true);

  useEffect(() => {
    setSelected(null);
    setDetail(null);
    setPosts([]);
    setSwarms([]);
    setLoaded(false);
    setFocusSeq(null);
    setFocusMember(null);
    setBoardMemberFilter(null);
    lastSeq.current = 0;
  }, [sessionId]);

  useEffect(() => {
    setDetail(null);
    setPosts([]);
    setFocusSeq(null);
    setFocusMember(null);
    setBoardMemberFilter(null);
    lastSeq.current = 0;
  }, [selected]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || !sessionId) return;
    try {
      const list = await listSwarms(sessionId, signal);
      setSwarms(list);
      setLoaded(true);
      const id = selected && list.some((item) => item.id === selected) ? selected : list[0]?.id ?? null;
      if (id !== selected) { setSelected(id); return; }
      if (!id) return;
      const [view, board] = await Promise.all([readSwarm(sessionId, id, signal), readBoard(sessionId, id, lastSeq.current, signal)]);
      setDetail(view.swarm);
      setRunning(view.running);
      if (board.posts.length) {
        lastSeq.current = board.posts.at(-1)!.seq;
        setPosts((current) => [...current, ...board.posts.filter((post) => post.seq > (current.at(-1)?.seq ?? 0))]);
      }
      setError("");
    } catch (cause) {
      if (!signal?.aborted) setError(message(cause));
    }
  }, [enabled, sessionId, selected]);

  const status = detail?.status ?? swarms.find((item) => item.id === selected)?.status;
  const alerts = detail?.systemAttention ?? [];
  const isTerminal = detail ? ["completed", "failed", "cancelled"].includes(detail.status) : true;
  const hasActiveSwarm = swarms.some((item) => !["completed", "failed", "cancelled"].includes(item.status));
  const shouldPoll = !loaded || (swarms.length > 0 && (!isTerminal || hasActiveSwarm));
  shouldPollRef.current = shouldPoll;

  useEffect(() => {
    if (!enabled || !sessionId) return undefined;
    let cancelled = false;
    let timer = 0;
    const controller = new AbortController();
    const run = async () => {
      if (cancelled || document.hidden || refreshInFlightRef.current) return;
      refreshInFlightRef.current = true;
      try {
        await refresh(controller.signal);
      } finally {
        refreshInFlightRef.current = false;
        if (!cancelled && !document.hidden && shouldPollRef.current) {
          timer = window.setTimeout(() => { void run(); }, POLL_MS);
        }
      }
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden && shouldPollRef.current) void run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void run();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      controller.abort();
    };
  }, [enabled, sessionId, refresh, shouldPoll]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };

  const jumpToPost = (seq: number) => {
    setFocusSeq({ seq, n: Date.now() });
    setTab("board");
  };

  const jumpToMember = (name: string) => {
    setFocusMember({ name, n: Date.now() });
    setTab("members");
  };

  const filterBoardByMember = (name: string) => {
    setBoardMemberFilter({ name, n: Date.now() });
    setTab("board");
  };

  if (!enabled) return <p className="xn-swarm-empty">{tr("蜂群插件已关闭。")}</p>;
  if (!sessionId) return <p className="xn-swarm-empty">{tr("打开一个对话后，这里显示它的蜂群。")}</p>;
  if (loaded && !swarms.length) {
    return (
      <div className="xn-swarm-empty">
        <p>{tr("这个对话还没有蜂群。")}</p>
        <p>{tr("让模型用蜂群完成可以拆开的任务时，它会用 swarm_start 提出计划：协调者、各自拥有路径的工作者、可选的验证者。你批准一次计划后，蜂群在后台工作，这里显示看板、成员和关系图。")}</p>
      </div>
    );
  }

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: tr("概览") },
    { id: "board", label: tr("看板"), count: posts.length },
    { id: "members", label: tr("成员"), count: detail?.members.length },
    { id: "graph", label: tr("关系图") },
  ];

  return (
    <section className="xn-swarm" data-testid="swarm-panel">
      <header className="xn-swarm__topbar">
        <div className="xn-swarm__identity">
          <span className="xn-swarm-mark" aria-hidden="true">{COORDINATOR_GLYPH}</span>
          <div className="xn-swarm__titlewrap">
            <div className="xn-swarm__titlerow">
              {swarms.length > 1 ? (
                <select className="xn-swarm__select" aria-label={tr("选择蜂群")} value={selected ?? ""} onChange={(e) => setSelected(e.currentTarget.value)}>
                  {swarms.map((item) => (
                    <option key={item.id} value={item.id}>
                      {`${(item.title || item.goal).slice(0, 42)} · ${tr(STATUS_LABELS[item.status])}`}
                    </option>
                  ))}
                </select>
              ) : (
                <strong className="xn-swarm__title">{detail?.title || tr("蜂群协作")}</strong>
              )}
              {status === "running" ? (
                <span className="xn-swarm-live" data-tone="running">
                  <span className="xn-swarm-live__dot" aria-hidden="true" />
                  {tr("实时")}
                </span>
              ) : status ? (
                <span className="xn-swarm-chip" data-tone={status}>{tr(STATUS_LABELS[status])}</span>
              ) : null}
            </div>
            {detail && <p className="xn-swarm__goal">{detail.goal}</p>}
          </div>
        </div>
        <div className="xn-swarm__actions">
          {detail && status && canResume(status) && (
            <button type="button" className="xn-swarm-btn xn-swarm-btn--primary" disabled={busy} onClick={() => void act(() => resumeSwarm(sessionId, detail.id))}>
              {tr("继续")}
            </button>
          )}
          {detail && status && canStop(status) && (
            <button
              type="button"
              className="xn-swarm-btn"
              disabled={busy}
              onClick={() => setConfirmStop(true)}
            >
              {tr("停止")}
            </button>
          )}
        </div>
      </header>
      <ConfirmActionDialog
        open={confirmStop && Boolean(detail)}
        title={tr("停止蜂群")}
        description={tr("停止这个蜂群？成员会在当前一步后停下。")}
        confirmLabel={tr("停止")}
        busy={busy}
        danger
        onCancel={() => setConfirmStop(false)}
        onConfirm={() => {
          const targetId = detail?.id;
          setConfirmStop(false);
          if (targetId) void act(() => stopSwarm(sessionId, targetId, tr("用户在蜂群面板中停止")));
        }}
      />

      {alerts.length > 0 && (
        <ul className="xn-swarm-attention" aria-label={tr("需要注意")}>
          {alerts.map((alert) => (
            <li key={alert.id} data-kind={alert.kind}>
              <span className="xn-swarm-chip" data-tone={alert.kind === "quota" || alert.kind === "error" ? "failed" : "paused"}>
                {alert.kind === "quota" ? tr("限额/限流") : alert.kind === "error" ? tr("错误") : tr("未回复")}
              </span>
              <span className="xn-swarm-attention__text">{alert.text}</span>
              {alert.seq ? (
                <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => jumpToPost(alert.seq!)}>
                  {tf("查看 #{0}", [alert.seq])}
                </button>
              ) : (
                <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => jumpToMember(alert.member)}>
                  {tr("处理成员")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {detail?.pauseReason && (
        <p className="xn-swarm-pause-note">
          {tf("原因：{0}", [PAUSE_REASONS[detail.pauseReason] ? tr(PAUSE_REASONS[detail.pauseReason]!) : detail.pauseReason])}
        </p>
      )}
      {error && <p className="xn-swarm-error" role="alert">{error}</p>}

      <div
        className="xn-swarm__tabs"
        role="tablist"
        aria-label={tr("蜂群视图")}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          const idx = tabs.findIndex((item) => item.id === tab);
          const next = event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (idx + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          event.preventDefault();
          const nextTab = tabs[next]!;
          setTab(nextTab.id);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            id={`swarm-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={`swarm-panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && <span className="xn-swarm__tabcount">{item.count}</span>}
          </button>
        ))}
      </div>

      <div className="xn-swarm__body" role="tabpanel" id={`swarm-panel-${tab}`} aria-labelledby={`swarm-tab-${tab}`}>
        {!detail ? (
          <p className="xn-swarm-muted" role="status">{tr("正在读取蜂群…")}</p>
        ) : tab === "overview" ? (
          <SwarmOverview
            sessionId={sessionId}
            detail={detail}
            running={running}
            posts={posts}
            active={!isTerminal}
            onChanged={() => void refresh()}
            onJumpToPost={jumpToPost}
            onJumpToMember={jumpToMember}
            onFilterBoardByMember={filterBoardByMember}
          />
        ) : tab === "board" ? (
          <SwarmBoard
            sessionId={sessionId}
            swarmId={detail.id}
            posts={posts}
            channels={detail.channels}
            members={detail.members}
            focusSeq={focusSeq}
            memberFilter={boardMemberFilter}
            canPost={!isTerminal}
            onPosted={() => void refresh()}
            onJumpToMember={jumpToMember}
          />
        ) : tab === "members" ? (
          <SwarmMembers
            sessionId={sessionId}
            swarmId={detail.id}
            members={detail.members}
            running={running}
            active={!isTerminal}
            focusMember={focusMember}
            onChanged={() => void refresh()}
            onJumpToPost={jumpToPost}
            onFilterBoard={filterBoardByMember}
          />
        ) : (
          <SwarmGraph
            members={detail.members}
            posts={posts}
            running={running}
            startedAt={detail.startedAt}
            onJumpToPost={jumpToPost}
          />
        )}
      </div>
    </section>
  );
}

export default SwarmPanel;
