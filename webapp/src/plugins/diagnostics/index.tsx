import React, { useEffect, useRef, useState } from "react";
import { get, post } from "../../xuenessApi";
import { dateText, t as tr, tf } from "../../i18n";
import { shouldDismissModalOnEscape, useModalFocusScope } from "../shared";
import { StallRecord } from "./StallRecord";
import "../../styles/diagnostics.css";

type DiagnosticsPluginRow = { id?: unknown; effective?: unknown; version?: unknown };
type Diagnostics = { scheduler?: {running: boolean; lastSuccess: number | null; failed: boolean; cleanupPending: boolean}; runtime?: Record<string, unknown>; plugins?: unknown[]; sessions?: unknown; stalls?: unknown; storage?: Record<string, unknown> };

const STORAGE_LABELS: Record<string, string> = {
  sessions: "会话记录",
  workflows: "工作流",
  resources: "资源配置",
  "mcp-oauth": "MCP OAuth",
};

const RUNTIME_LABELS: Record<string, string> = {
  python: "运行时版本",
  node: "Node 版本",
  system: "操作系统",
  machine: "系统架构",
};

const SESSION_STATUS_LABELS: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  paused: "已暂停",
  stopped: "已停止",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
  provider_error: "供应商错误",
  awaiting_user: "等待用户",
  unknown: "未知",
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KiB", "MiB", "GiB"];
  let scaled = bytes;
  let unit = "B";
  for (const next of units) {
    scaled /= 1024;
    unit = next;
    if (scaled < 1024 || next === units[units.length - 1]) break;
  }
  return `${scaled.toFixed(1)} ${unit}`;
}

function formatStorageValue(value: unknown): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as { files?: unknown; bytes?: unknown };
    if (typeof row.files === "number" && typeof row.bytes === "number") {
      return `${tf("{0} 个文件", [row.files])} · ${formatBytes(row.bytes)}`;
    }
    return JSON.stringify(value);
  }
  return String(value ?? "—");
}

/** The diagnostics API reports sessions grouped by status, not as session rows. */
export function parseSessionStatusCounts(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const entries = Object.entries(value);
  for (const [status, count] of entries) {
    if (!status.trim() || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
  }
  return Object.fromEntries(entries) as Record<string, number>;
}

/** Return undefined for a malformed payload so the UI does not report a false zero. */
export function totalSessionCount(value: unknown): number | undefined {
  const counts = parseSessionStatusCounts(value);
  if (!counts) return undefined;
  let total = 0;
  for (const count of Object.values(counts)) {
    total += count;
    if (!Number.isSafeInteger(total)) return undefined;
  }
  return total;
}

export function DiagnosticsSessionsSummary({ sessions }: { sessions: unknown }): React.JSX.Element {
  const counts = parseSessionStatusCounts(sessions);
  const count = totalSessionCount(sessions);
  const entries = counts ? Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)) : [];
  return <details data-testid="diagnostics-session-summary">
    <summary>{tr("会话状态")} ({count ?? "—"})</summary>
    {counts ? (
      entries.length ? (
        <div className="xn-diagnostics__cards">
          {entries.map(([status, n]) => (
            <article key={status}>
              <span>{SESSION_STATUS_LABELS[status] ? tr(SESSION_STATUS_LABELS[status]) : status}</span>
              <strong>{n}</strong>
            </article>
          ))}
        </div>
      ) : (
        <p>{tr("暂无会话记录。")}</p>
      )
    ) : (
      <p>{tr("会话状态数据不可用。")}</p>
    )}
  </details>;
}
export function scheduleObjectUrlRevocation(
  url: string,
  delayMs = 1000,
  revokeFn: (url: string) => void = (u) => URL.revokeObjectURL(u),
): ReturnType<typeof setTimeout> {
  return setTimeout(() => revokeFn(url), delayMs);
}

export function createObjectUrlRevocationQueue(
  revoke: (url: string) => void = url => URL.revokeObjectURL(url),
  schedule: (url: string, delayMs: number, revokeFn: (url: string) => void) => ReturnType<typeof setTimeout> = scheduleObjectUrlRevocation,
  cancel: (timer: ReturnType<typeof setTimeout>) => void = timer => clearTimeout(timer),
) {
  let disposed = false;
  const pending = new Map<ReturnType<typeof setTimeout>, string>();
  return {
    schedule(url: string, delayMs = 1000) {
      if (disposed) { revoke(url); return undefined; }
      let timer: ReturnType<typeof setTimeout>;
      timer = schedule(url, delayMs, value => {
        pending.delete(timer);
        if (!disposed) revoke(value);
      });
      pending.set(timer, url);
      return timer;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [timer, url] of pending) {
        cancel(timer);
        revoke(url);
      }
      pending.clear();
    },
  };
}

export function cleanupConfirmMessage(days: number): string {
  return tf("将删除早于 {0} 天的日志文件。其他存储数据不会更改。", [days]);
}

/** `embedded`: inside the settings page that already shows the title; the actions stay. */
export function XuenessDiagnosticsPanel({ embedded = false }: { embedded?: boolean } = {}): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<Diagnostics | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const cleanupDialogRef = React.useRef<HTMLElement | null>(null);
  const cleanupCancelRef = React.useRef<HTMLButtonElement | null>(null);
  useModalFocusScope({ open: confirmCleanup, dialogRef: cleanupDialogRef, initialFocusRef: cleanupCancelRef });
  const mounted = useRef(false);
  const lifecycleGeneration = useRef(0);
  const refreshSequence = useRef(0);
  const revocationQueue = useRef<ReturnType<typeof createObjectUrlRevocationQueue> | null>(null);
  const isCurrent = (generation: number) => mounted.current && lifecycleGeneration.current === generation;
  const refresh = async (generation = lifecycleGeneration.current) => {
    if (!isCurrent(generation)) return;
    const sequence = ++refreshSequence.current;
    setBusy(true); setError("");
    try {
      const result = await get<Diagnostics>("/api/diagnostics/export");
      if (isCurrent(generation) && sequence === refreshSequence.current) setSnapshot(result);
    } catch (e) {
      if (isCurrent(generation) && sequence === refreshSequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrent(generation) && sequence === refreshSequence.current) setBusy(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    const generation = ++lifecycleGeneration.current;
    const queue = createObjectUrlRevocationQueue();
    revocationQueue.current = queue;
    void refresh(generation);
    return () => {
      mounted.current = false;
      lifecycleGeneration.current += 1;
      refreshSequence.current += 1;
      queue.dispose();
      if (revocationQueue.current === queue) revocationQueue.current = null;
    };
  }, []);
  const download = () => {
    if (!snapshot) return;
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "xueness-diagnostics-redacted.json"; anchor.click();
    if (revocationQueue.current) revocationQueue.current.schedule(url);
    else URL.revokeObjectURL(url);
  };
  const cleanup = async () => {
    const generation = lifecycleGeneration.current;
    if (!isCurrent(generation)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await post<{ removedLogs: number }>("/api/diagnostics/cleanup", { confirmed: true, olderThanDays: days });
      if (!isCurrent(generation)) return;
      setNotice(tf("已清理日志：{0}", [result.removedLogs])); setConfirmCleanup(false);
      await refresh(generation);
    } catch (e) {
      if (isCurrent(generation)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrent(generation)) setBusy(false);
    }
  };
  const counts = snapshot?.storage ?? {};
  const runtimeEntries = Object.entries(snapshot?.runtime ?? {});
  const pluginRows: DiagnosticsPluginRow[] = Array.isArray(snapshot?.plugins) ? snapshot.plugins as DiagnosticsPluginRow[] : [];
  return <section className="xn-diagnostics" data-testid="diagnostics-panel" data-embedded={embedded || undefined}>
    <header><div>{!embedded && <h3>{tr("诊断与维护")}</h3>}<p>{tr("导出内容已脱敏；清理只删除超过保留期的日志。")}</p></div><div><button type="button" disabled={busy} onClick={() => void refresh()}>{tr("刷新")}</button><button type="button" disabled={!snapshot} onClick={download}>{tr("导出脱敏 JSON")}</button></div></header>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {snapshot && <>
      <div className="xn-diagnostics__cards">{Object.entries(counts).map(([key, value]) => <article key={key}><span>{STORAGE_LABELS[key] ? tr(STORAGE_LABELS[key]) : key}</span><strong>{formatStorageValue(value)}</strong></article>)}</div>
      <details>
        <summary>{tr("运行环境")}</summary>
        {runtimeEntries.length ? (
          <div className="xn-diagnostics__cards">
            {runtimeEntries.map(([key, value]) => (
              <article key={key}>
                <span>{RUNTIME_LABELS[key] ? tr(RUNTIME_LABELS[key]) : key}</span>
                <strong>{typeof value === "object" && value !== null ? JSON.stringify(value) : String(value ?? "—")}</strong>
              </article>
            ))}
          </div>
        ) : <p>{tr("暂无运行环境信息。")}</p>}
      </details>
      <details>
        <summary>{tr("插件状态")} ({pluginRows.length})</summary>
        {pluginRows.length ? (
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>{tr("状态")}</th>
                <th>{tr("版本")}</th>
              </tr>
            </thead>
            <tbody>
              {pluginRows.map((row, index) => {
                const id = typeof row?.id === "string" ? row.id : `#${index + 1}`;
                const effective = row?.effective === true;
                const version = typeof row?.version === "string" && row.version ? row.version : "—";
                return (
                  <tr key={id}>
                    <td><code>{id}</code></td>
                    <td>{effective ? tr("已启用") : tr("已停用")}</td>
                    <td>{version}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p>{tr("暂无插件状态信息。")}</p>}
      </details>
      {snapshot.scheduler && <p role="status">
        {tr("自动化调度")} · {snapshot.scheduler.cleanupPending ? tr("清理待重试") : !snapshot.scheduler.running ? tr("已停用") : snapshot.scheduler.failed ? tr("调度异常，等待重试") : tr("运行中")}
        {" · "}{tr("最近成功检查")} {snapshot.scheduler.lastSuccess == null ? "—" : dateText(snapshot.scheduler.lastSuccess * 1000)}
      </p>}
      <StallRecord stalls={snapshot.stalls} />
      <DiagnosticsSessionsSummary sessions={snapshot.sessions} />
      <section className="xn-diagnostics__cleanup"><h4>{tr("清理旧日志")}</h4><label>{tr("保留天数")}<input type="number" min={1} max={3650} value={days} onChange={e => setDays(Number(e.target.value))} /></label><button type="button" disabled={busy || !Number.isInteger(days) || days < 1 || days > 3650} onClick={() => setConfirmCleanup(true)}>{tr("查看清理确认")}</button></section>
    </>}
    {confirmCleanup && <div className="xn-diagnostics__backdrop"><section
      ref={cleanupDialogRef}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="xn-diagnostics-cleanup-title"
      aria-describedby="xn-diagnostics-cleanup-description"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        if (!shouldDismissModalOnEscape(event, busy)) { event.stopPropagation(); return; }
        event.preventDefault(); event.stopPropagation(); setConfirmCleanup(false);
      }}
    ><h3 id="xn-diagnostics-cleanup-title">{tr("确认清理旧日志")}</h3><p id="xn-diagnostics-cleanup-description">{cleanupConfirmMessage(days)}</p><div><button ref={cleanupCancelRef} type="button" onClick={() => setConfirmCleanup(false)}>{tr("取消")}</button><button type="button" disabled={busy} onClick={() => void cleanup()}>{tr("确认清理")}</button></div></section></div>}
  </section>;
}
