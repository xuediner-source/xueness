import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronDown, Cpu, HardDrive, MemoryStick, Pause, Play, RefreshCw } from 'lucide-react';
import { startRuntimeSampling } from './runtimeSampling';
import { dateText, t } from '../../i18n';
import '../../styles/local-runtime-monitor.css';

/** providers.model_fit: GPU card and the entry to the model fit check, loaded when the details open. */
const ModelFitGpuCard = lazy(() => import('./modelFit/ModelFitGpuCard'));

export type RuntimeActivity = {
  phase: string;
  startedAt?: string;
  requestStep?: number;
  outputChars?: number;
  reasoningChars?: number;
  firstOutputSeconds?: number;
  firstReasoningSeconds?: number;
  requestSeconds?: number;
  queuedMs?: number;
  charactersPerSecond?: number;
  reportedOutputTokens?: number;
  tokensPerSecond?: number;
  reportedInputTokens?: number;
  reportedCachedTokens?: number;
  reportedReasoningTokens?: number;
  terminationReason?: string;
  retryCount?: number;
  waitingSeconds?: number;
  thinkingSeconds?: number;
  generatingSeconds?: number;
  toolSeconds?: number;
};

export type LocalRuntimeSession = {
  status?: string | null;
  runtime_profile?: string | null;
  runtime_budget?: {
    profile?: string;
    contextWindow?: number;
    inputBudgetTokens?: number;
    estimatedInputTokens?: number;
    reservedOutputTokens?: number;
    safetyReserveTokens?: number;
    previousEstimatedTokens?: number;
    omittedMessages?: number;
    activeTools?: number;
    calibrationFactor?: number;
    prefixRequestChars?: number; prefixSharedChars?: number; prefixRequests?: number; prefixBreaks?: number; prefixTotalSharedChars?: number; prefixTotalChars?: number;
  } | null;
  runtime_activity?: RuntimeActivity | null;
  runtime_activity_history?: RuntimeActivity[] | null;
  tool_timings?: { step: number; name: string; tool_call_id: string; seconds: number; ok: boolean }[];
};

/** Inert footprint of the collapsed request telemetry bar (no text, not focusable). */
export function RequestTimingPlaceholder() {
  return <div className="xn-request-telemetry-placeholder" aria-hidden="true" />;
}

export function RequestTiming({ session }: { session: LocalRuntimeSession | null }) {
  const rows = (session?.runtime_activity_history ?? []).slice(-24);
  const activity = session?.runtime_activity ?? null;
  const status = currentRequestStatus(session);
  const startedAt = activeRequestStartedAt(session);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => startRequestElapsedClock(session, setNow), [session?.status, activity?.phase, activity?.startedAt]);

  const elapsedSeconds = startedAt === null ? null : Math.max(0, Math.floor((now - startedAt) / 1000));
  const showDetailsLabel = status.phase !== 'completed';
  // The lightweight footer already reports a normal completed turn. Keep the
  // request timing panel for errors/stalls, where its details are actionable.
  // A hidden panel still keeps its collapsed footprint, so starting or
  // finishing a run does not push the conversation by one bar height.
  // A finished turn already says how it ended in its folded summary; step timing stays in the context lens.
  if (status.phase === 'completed') return <RequestTimingPlaceholder />;
  return <details className="xn-request-telemetry" data-testid="request-telemetry" open={status.phase === 'provider_error' || status.phase === 'stalled'}>
    <summary className="xn-request-telemetry__summary" title={t('本轮用时与用量')}>
      <Activity size={13} aria-hidden="true" />
      <span>{status.label}</span>
      {showDetailsLabel && <span className="xn-request-telemetry__label">{t('本轮用时与用量')}</span>}
      {elapsedSeconds !== null && <span className="xn-request-telemetry__elapsed">{t('已运行')} {formatRate(elapsedSeconds, '秒')}</span>}
      <ChevronDown size={13} className="xn-request-telemetry__chevron" aria-hidden="true" />
    </summary>
    <section className="xn-runtime-monitor__request-summary" aria-label={t('当前模型请求状态')}>
      <header className="xn-runtime-monitor__request-heading">
        <strong className={`xn-runtime-monitor__request-phase xn-runtime-monitor__request-phase--${status.phase}`}>
          <span aria-hidden="true" />{status.label}
        </strong>
        <div className="xn-runtime-monitor__request-meta">
          {Number.isInteger(activity?.requestStep) && (activity?.requestStep as number) >= 0 &&
            <span>{t('请求轮次')} #{activity?.requestStep}</span>}
          {elapsedSeconds !== null && <span><span>{t('已运行')}</span> {formatRate(elapsedSeconds, '秒')}</span>}
          {finite(activity?.queuedMs) && <span>{t('排队耗时')} {formatRate(activity.queuedMs / 1000, '秒')}</span>}
        </div>
      </header>
      <dl className="xn-runtime-monitor__request-usage" aria-label={t('已报告 Token 用量')}>
        {[
          [t('输入 Token'), activity?.reportedInputTokens],
          [t('缓存 Token'), activity?.reportedCachedTokens],
          [t('输出 Token'), activity?.reportedOutputTokens],
        ].map(([label, count]) => <div key={label as string}>
          <dt>{label}</dt><dd>{formatCount(count as number | undefined)}</dd>
        </div>)}
      </dl>
    </section>
    <details className="xn-runtime-monitor__timings">
      <summary>{t('本轮用时与用量')}</summary>
      <p>{t('等待、思考和生成按收到流数据的时段计时，包含传输等待；非流式请求无法拆分思考与生成。缺失 Token 和重试信息显示 —。')}</p>
      {rows.length ? <div className="xn-runtime-monitor__timings-table"><table><thead><tr>{['步骤', '模型请求', '排队耗时', '等待', '思考流', '生成流', '工具', '输入 Token', '缓存 Token', '输出 Token', '失败重试'].map(label => <th key={label}>{t(label)}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={row.startedAt ?? index}><td>#{row.requestStep ?? index + 1}</td>
          <td>{finite(row.requestSeconds) ? `${row.requestSeconds.toFixed(2)} s` : '—'}</td>
          <td>{finite(row.queuedMs) ? formatRate(row.queuedMs / 1000, '秒') : '—'}</td>
          {[row.waitingSeconds, row.thinkingSeconds, row.generatingSeconds, row.toolSeconds].map((seconds, i) => <td key={i}>{finite(seconds) ? `${seconds.toFixed(2)} s` : '—'}</td>)}
          {[row.reportedInputTokens, row.reportedCachedTokens, row.reportedOutputTokens, row.retryCount].map((count, i) => <td key={i}>{formatCount(count)}</td>)}
        </tr>)}</tbody></table></div> : <p className="xn-runtime-monitor__timings-empty">{t('尚无已完成请求耗时记录')}</p>}
      {session?.tool_timings?.length ? <ul>{session.tool_timings.slice(-30).map((tool, i) => <li key={`${tool.tool_call_id}-${i}`}>#{tool.step} · {tool.name} · {tool.seconds.toFixed(3)} s · {t(tool.ok ? '执行成功' : '执行未成功')}</li>)}</ul> : null}
    </details>
  </details>;
}

export type RuntimeMetrics = {
  schema: 'xueness.runtime-metrics.v1';
  sampledAtISO: string;
  samplingSeconds: number;
  cpu: {
    logicalCores: number | null;
    loadAverage: [number | null, number | null, number | null];
    processPercent: number | null;
  };
  memory: {
    totalBytes: number | null;
    availableBytes: number | null;
    availableKind: 'kernel_estimate' | 'free_plus_reclaimable_estimate' | null;
    processRssBytes: number | null;
  };
  disk: { totalBytes: number | null; availableBytes: number | null };
  gpu: { available: false; reason: string };
};

const PHASE_LABELS: Record<string, string> = {
  waiting_model: '等待模型', queued_model: '等待并发名额', retrying: '自动重试', restarting: '重新生成', thinking: '思考', generating: '生成', tools: '工具调用',
  repairing: '修复', completed: '已完成', needs_review: '需要审核', paused: '已暂停',
  stopped: '已停止', stalled: '运行停滞', awaiting_user: '等待用户', provider_error: '供应商错误',
  interrupted: '已中断', running: '运行中', pending: '等待启动', failed: '失败',
  cancelled: '已取消', closed: '已关闭', unknown: '未知',
};

const LIVE_REQUEST_PHASES = new Set(['waiting_model', 'queued_model', 'retrying', 'restarting', 'thinking', 'generating', 'tools', 'repairing', 'stalled']);

function currentRequestStatus(session: LocalRuntimeSession | null): { phase: string; label: string; running: boolean } {
  const sessionStatus = typeof session?.status === 'string' ? session.status.trim() : '';
  if (sessionStatus === 'running') {
    const activityPhase = session?.runtime_activity?.phase;
    const phase = activityPhase && LIVE_REQUEST_PHASES.has(activityPhase) ? activityPhase : 'running';
    return { phase, label: t(PHASE_LABELS[phase]), running: true };
  }
  const phase = sessionStatus && Object.hasOwn(PHASE_LABELS, sessionStatus) ? sessionStatus : 'unknown';
  return { phase, label: t(PHASE_LABELS[phase]), running: false };
}

function validStartedAt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

type IntervalScheduler = (callback: () => void, delayMs: number) => () => void;

function scheduleBrowserInterval(callback: () => void, delayMs: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const start = () => { if (timer === undefined) timer = globalThis.setInterval(callback, delayMs); };
  const stop = () => { if (timer !== undefined) { globalThis.clearInterval(timer); timer = undefined; } };
  const onVisibility = () => { if (document.visibilityState === 'hidden') stop(); else { callback(); start(); } };
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') start();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return () => { stop(); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility); };
}

/** Start a one-second elapsed clock only for a running session with a valid server start time. */
export function startRequestElapsedClock(
  session: LocalRuntimeSession | null,
  onTick: (now: number) => void,
  schedule: IntervalScheduler = scheduleBrowserInterval,
): () => void {
  if (activeRequestStartedAt(session) === null) return () => {};
  onTick(Date.now());
  return schedule(() => onTick(Date.now()), 1000);
}

function activeRequestStartedAt(session: LocalRuntimeSession | null): number | null {
  const activity = session?.runtime_activity;
  if (!currentRequestStatus(session).running || !activity || !LIVE_REQUEST_PHASES.has(activity.phase)) return null;
  return validStartedAt(activity.startedAt);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function formatRuntimeBytes(value: number | null | undefined): string {
  if (!finite(value)) return '—';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let scaled = value;
  let unit = 'B';
  for (const next of units) {
    scaled /= 1024;
    unit = next;
    if (scaled < 1024 || next === units[units.length - 1]) break;
  }
  return `${scaled.toFixed(1)} ${unit}`;
}

function formatCount(value: number | null | undefined): string {
  return finite(value) ? Math.round(value).toLocaleString() : '—';
}

function formatRate(value: number | null | undefined, suffix: string): string {
  return finite(value) ? `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${t(suffix)}` : '—';
}

function percentage(numerator: number | null | undefined, denominator: number | null | undefined): number | null {
  if (!finite(numerator) || !finite(denominator) || denominator <= 0) return null;
  return Math.max(0, Math.min(100, (numerator / denominator) * 100));
}

export function estimatedMemoryUsedBytes(totalBytes: number | null | undefined, availableBytes: number | null | undefined): number | null {
  return finite(totalBytes) && finite(availableBytes) ? Math.max(0, totalBytes - availableBytes) : null;
}

export function memoryAvailabilityExplanation(kind: RuntimeMetrics['memory']['availableKind']): string {
  if (kind === 'kernel_estimate') return t('可用内存为内核估计');
  if (kind === 'free_plus_reclaimable_estimate') return t('可用内存含可回收估算');
  return '';
}

type TrendPoint = { x: number; y: number; title: string };

export function runtimeCharacterTrend(history: RuntimeActivity[] | null | undefined): TrendPoint[] {
  const recent = (Array.isArray(history) ? history : []).slice(-24).filter(item => finite(item.charactersPerSecond));
  if (!recent.length) return [];
  const max = Math.max(1, ...recent.map(item => item.charactersPerSecond as number));
  return recent.map((item, index) => ({
    x: recent.length === 1 ? 120 : 8 + (index * 224) / (recent.length - 1),
    y: 42 - ((item.charactersPerSecond as number) / max) * 34,
    title: [
      item.requestStep === undefined ? '' : `#${item.requestStep}`,
      `${formatRate(item.charactersPerSecond, '字符/秒')}`,
      item.outputChars === undefined ? '' : `${formatCount(item.outputChars)} ${t('输出字符')}`,
      finite(item.reportedOutputTokens) ? `${formatCount(item.reportedOutputTokens)} ${t('输出 Token')} · ${formatRate(item.tokensPerSecond, 'Token/秒')}` : '',
    ].filter(Boolean).join(' · '),
  }));
}

function Meter({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <div className="xn-runtime-monitor__meter xn-runtime-monitor__meter--empty" aria-label={`${label}: —`} />;
  return <div className="xn-runtime-monitor__meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
    <span style={{ width: `${value}%` }} />
  </div>;
}

function MetricCard({ icon, label, value, detail, percent }: {
  icon: React.ReactNode; label: string; value: string; detail?: string; percent?: number | null;
}) {
  return <article className="xn-runtime-monitor__metric">
    <header>{icon}<span>{label}</span></header>
    <strong>{value}</strong>
    {detail && <small>{detail}</small>}
    {percent !== undefined && <Meter value={percent} label={label} />}
  </article>;
}

function dateLabel(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateText(date, 'time');
}

function RuntimeActivityView({ session }: { session: LocalRuntimeSession | null }) {
  const activity = session?.runtime_activity ?? null;
  const history = session?.runtime_activity_history ?? [];
  const budget = session?.runtime_budget ?? null;
  const trend = useMemo(() => runtimeCharacterTrend(history), [history]);
  const inputPercent = percentage(budget?.estimatedInputTokens, budget?.inputBudgetTokens);
  const phase = activity?.phase;
  const phaseLabel = phase ? t(PHASE_LABELS[phase] ?? phase) : t('暂无输出活动数据');

  return <section className="xn-runtime-monitor__activity" aria-label={t('轻量输出状态')}>
    <header className="xn-runtime-monitor__section-heading"><Activity size={15} /><h3>{t('轻量输出状态')}</h3></header>
    {activity ? <>
      <div className="xn-runtime-monitor__activity-head">
        <strong className={`xn-runtime-monitor__phase xn-runtime-monitor__phase--${phase ?? 'unknown'}`}>{phaseLabel}</strong>
        <span>{activity.startedAt ? `${t('开始时间')} ${dateLabel(activity.startedAt)}` : ''}</span>
        {finite(activity.requestStep) && <span>{t('请求轮次')} #{activity.requestStep}</span>}
      </div>
      <div className="xn-runtime-monitor__activity-grid">
        <div><span>{t('输出字符')}</span><strong>{formatCount(activity.outputChars)}</strong></div>
        <div><span>{t('思考字符')}</span><strong>{formatCount(activity.reasoningChars)}</strong></div>
        <div><span>{t('已报告输出 Token')}</span><strong>
          {finite(activity.reportedOutputTokens) ? formatCount(activity.reportedOutputTokens) : t('本轮未报告输出 Token')}
        </strong></div>
        <div><span>{t('首次输出')}</span><strong>{formatRate(activity.firstOutputSeconds, '秒')}</strong></div>
        <div><span>{t('首次思考')}</span><strong>{formatRate(activity.firstReasoningSeconds, '秒')}</strong></div>
        <div><span>{t('请求耗时')}</span><strong>{formatRate(activity.requestSeconds, '秒')}</strong></div>
        <div><span>{t('平均字符速率')}</span><strong>{formatRate(activity.charactersPerSecond, '字符/秒')}</strong></div>
        <div><span>{t('按整个请求耗时计算的平均输出 Token 速率')}</span><strong>
          {finite(activity.reportedOutputTokens) ? formatRate(activity.tokensPerSecond, 'Token/秒') : t('本轮未报告输出 Token')}
        </strong></div>
      </div>
      <p className="xn-runtime-monitor__rate-note">{t('字符与 Token 速率按整个请求耗时计算，不代表逐字解码速度。')}</p>
    </> : <p className="xn-runtime-monitor__empty">{t('暂无输出活动数据')}</p>}
    {budget && <div className="xn-runtime-monitor__budget">
      <div><span>{t('输入预算估算')}</span><strong>
        {`${formatCount(budget.estimatedInputTokens)} / ${formatCount(budget.inputBudgetTokens)} ${t('Token')}`}
      </strong></div>
      <Meter value={inputPercent} label={t('输入预算估算')} />
      <small>{t('估算输入')} · {t('预留输出')} {formatCount(budget.reservedOutputTokens)} · {t('安全预留')} {formatCount(budget.safetyReserveTokens)}</small>
      {finite(budget.calibrationFactor) && budget.calibrationFactor > 1 && <small>
        {t('已按实际输入用量校准估算')} ×{budget.calibrationFactor.toFixed(2)} · {t('缓存 Token 仍占上下文')}
      </small>}
      {finite(budget.prefixSharedChars) && finite(budget.prefixRequestChars) && budget.prefixRequestChars > 0 && <small data-testid="prefix-reuse" title={t('按发送内容测得：与上一次请求相同的开头部分，本地推理服务可以直接复用缓存。')}>
        {t('提示前缀复用')} {Math.floor(100 * budget.prefixSharedChars / budget.prefixRequestChars)}% · {t('会话累计')} {finite(budget.prefixTotalChars) && budget.prefixTotalChars > 0 ? Math.floor(100 * (budget.prefixTotalSharedChars ?? 0) / budget.prefixTotalChars) : 0}%（{formatCount(budget.prefixRequests)} {t('次请求')}） · {t('前缀中断')} {formatCount(budget.prefixBreaks)}{activity && finite(activity.reportedCachedTokens) && finite(activity.reportedInputTokens) && activity.reportedInputTokens > 0 ? ` · ${t('服务端报告缓存')} ${Math.floor(100 * activity.reportedCachedTokens / activity.reportedInputTokens)}%` : ''}
      </small>}
    </div>}
    <div className="xn-runtime-monitor__trend-wrap">
      <div className="xn-runtime-monitor__trend-title">{t('按请求统计的字符速率趋势')}</div>
      {trend.length ? <svg className="xn-runtime-monitor__trend" viewBox="0 0 240 50" role="img" aria-label={t('按请求统计的字符速率趋势')}>
        {trend.length > 1 && <polyline points={trend.map(point => `${point.x},${point.y}`).join(' ')} />}
        {trend.map((point, index) => <circle key={`${index}-${point.x}`} cx={point.x} cy={point.y} r="2.5"><title>{point.title}</title></circle>)}
      </svg> : <p className="xn-runtime-monitor__empty">{t('暂无输出活动数据')}</p>}
    </div>
  </section>;
}

export function RuntimeMonitorDetails({ lightweight, session }: {
  lightweight: boolean;
  session: LocalRuntimeSession | null;
}) {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const [paused, setPaused] = useState(false);
  const [manualRefresh, setManualRefresh] = useState(0);
  const lastManualRefresh = useRef(0);
  const [metrics, setMetrics] = useState<RuntimeMetrics | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVisibility = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    const manualPending = manualRefresh > lastManualRefresh.current;
    if (!lightweight || !visible || (paused && !manualPending)) {
      setLoading(false);
      return undefined;
    }
    lastManualRefresh.current = manualRefresh;
    return startRuntimeSampling({ repeat: !paused, onMetrics: setMetrics, onError: setError, onLoading: setLoading });
  }, [lightweight, visible, paused, manualRefresh]);

  if (!lightweight) return null;

  const cores = finite(metrics?.cpu.logicalCores) ? metrics.cpu.logicalCores : null;
  const processCpu = finite(metrics?.cpu.processPercent) ? metrics.cpu.processPercent : null;
  const cpuPercent = processCpu === null ? null : percentage(processCpu, cores ? cores * 100 : 100);
  const memory = metrics?.memory;
  const disk = metrics?.disk;
  const ramUsed = estimatedMemoryUsedBytes(memory?.totalBytes, memory?.availableBytes);
  const ramPercent = percentage(ramUsed, memory?.totalBytes);
  const diskUsed = finite(disk?.totalBytes) && finite(disk?.availableBytes)
    ? Math.max(0, disk.totalBytes - disk.availableBytes) : null;
  const diskPercent = percentage(diskUsed, disk?.totalBytes);
  const loads = metrics?.cpu.loadAverage ?? [null, null, null];
  const memoryEstimateLabel = memoryAvailabilityExplanation(memory?.availableKind ?? null);

  return <section className="xn-runtime-monitor__body" aria-label={t('详细资源采样')}>
    <header className="xn-runtime-monitor__header">
      <div><p>{t('资源数据来自本机 Xueness 服务所在设备；远端模型主机资源不可见')}</p><small>{t('约每 2 秒自动采样')}</small></div>
      <div className="xn-runtime-monitor__actions">
        <button type="button" onClick={() => setPaused(value => !value)} aria-label={t(paused ? '恢复采样' : '暂停采样')} title={t(paused ? '恢复采样' : '暂停采样')}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        <button type="button" onClick={() => setManualRefresh(value => value + 1)} disabled={loading} aria-label={t('刷新')} title={t('刷新')}>
          <RefreshCw size={14} className={loading ? 'xn-runtime-monitor__spin' : ''} />
        </button>
      </div>
    </header>
    <div className="xn-runtime-monitor__sampled">
      <span>{t('最近采样')}: {dateLabel(metrics?.sampledAtISO)}</span>
      {!visible && <span>{t('采样已随页面隐藏而暂停')}</span>}
      {error && <span role="status">{t('采样失败，稍后可重试。')}</span>}
      {!metrics && loading && <span>{t('加载中…')}</span>}
    </div>
    <div className="xn-runtime-monitor__metrics">
      <MetricCard icon={<Cpu size={15} />} label={t('CPU')} value={cores === null ? '—' : `${cores} ${t('逻辑核心')}`}
        detail={`${t('系统负载（1 / 5 / 15 分钟）')}: ${loads.map(value => finite(value) ? value.toFixed(2) : '—').join(' / ')}`} />
      <MetricCard icon={<Activity size={15} />} label={t('本进程 CPU（100% = 一个核心）')}
        value={processCpu === null ? '—' : `${processCpu.toFixed(1)}%`} percent={cpuPercent} />
      <MetricCard icon={<MemoryStick size={15} />} label={t('内存')}
        value={`${t('内存已用估算')} ${formatRuntimeBytes(ramUsed)} / ${formatRuntimeBytes(memory?.totalBytes)}`}
        detail={`${t('可用')} ${formatRuntimeBytes(memory?.availableBytes)}${memoryEstimateLabel ? ` · ${memoryEstimateLabel}` : ''} · ${t('本进程常驻内存')} ${formatRuntimeBytes(memory?.processRssBytes)}`} percent={ramPercent} />
      <MetricCard icon={<HardDrive size={15} />} label={t('磁盘（状态目录所在文件系统）')}
        value={`${formatRuntimeBytes(diskUsed)} / ${formatRuntimeBytes(disk?.totalBytes)}`}
        detail={`${t('可用')} ${formatRuntimeBytes(disk?.availableBytes)}`} percent={diskPercent} />
    </div>
    <Suspense fallback={<div className="xn-runtime-monitor__gpu"><span>{t('加载中…')}</span></div>}><ModelFitGpuCard /></Suspense>
    <RuntimeActivityView session={session} />
  </section>;
}

export function LocalRuntimeMonitor({ lightweight, session }: { lightweight: boolean; session: LocalRuntimeSession | null }) {
  const [expanded, setExpanded] = useState(false);
  const id = React.useId();
  if (!lightweight) return null;
  return <section className="xn-runtime-monitor" aria-label={t('本机运行状态')} data-expanded={expanded}>
    <button type="button" className="xn-runtime-monitor__toggle" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(value => !value)}>
      <Activity size={14} aria-hidden="true" /><span>{t('本机资源')}</span>
      <ChevronDown size={14} aria-hidden="true" className={expanded ? 'xn-runtime-monitor__chevron--expanded' : ''} />
    </button>
    <div id={id} hidden={!expanded}>
      {expanded && <RuntimeMonitorDetails lightweight session={session} />}
    </div>
  </section>;
}

export default LocalRuntimeMonitor;
