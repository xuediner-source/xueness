/** Typed client, formatting helpers, quantum glyphs, and starter templates for the Dynamic Orchestrator UI. */
import { get, post } from '../../xuenessApi';

export type DynamicActorView = {
  id: string;
  name?: string;
  asks: number;
  sessionId?: string;
  persona: { system?: string; role?: string; model?: string };
};

export type DynamicNodeKind = 'ask' | 'read' | 'hole' | 'report' | 'trajectory';

export type DynamicNodeView = {
  id: string;
  siteId: string;
  ordinal?: number;
  kind: DynamicNodeKind;
  status: string;
  actorId?: string;
  actorSeq?: number;
  result?: unknown;
  error?: string;
  question?: string;
  phase?: string;
  label?: string;
  model?: string;
  startedAt?: string;
  endedAt?: string;
  importedCache?: boolean;
};

export type DynamicEventView = {
  seq: number;
  type: string;
  at: string;
  nodeId?: string;
  actorId?: string;
  message?: string;
  phase?: string;
};

export type DynamicScriptRun = {
  id: string;
  name: string;
  description?: string;
  source: string;
  sourceHash?: string;
  args?: unknown;
  status: string;
  phase?: string;
  maxConcurrency: number;
  writable: boolean;
  allowReal: boolean;
  digest?: string;
  approvedDigest?: string;
  importedFrom?: string;
  active?: boolean;
  actors: Record<string, DynamicActorView>;
  nodes: Record<string, DynamicNodeView>;
  events: DynamicEventView[];
  reports: unknown[];
  result?: unknown;
  error?: string;
  createdAt?: string;
  updatedAt: string;
};

export type DynamicCompileDiagnostic = { code: string; message: string; line: number; column: number };
export type DynamicCompileSite = { id?: string; kind: string; line?: number; column?: number; name?: string };
export type DynamicCompileResult = {
  ok: boolean;
  diagnostics: DynamicCompileDiagnostic[];
  sites: DynamicCompileSite[];
  schemas?: Record<string, unknown>;
};

export type DynamicActorJournalMessage = { role: string; content: unknown; tools: string[] };
export type RunDynamicScriptInput = {
  name: string;
  description?: string;
  source: string;
  args?: unknown;
  maxConcurrency: number;
  writable: boolean;
  confirmed?: boolean;
  allowReal?: boolean;
  waitMsBeforeAsync?: number;
};

export type OrchestratorTemplate = {
  id: string;
  title: string;
  summary: string;
  writable: boolean;
  concurrency: number;
  args: string;
  source: string;
};

export const DYNAMIC_ACTIVE_STATES = new Set(['queued', 'running']);

export const DYNAMIC_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  queued: '已排队',
  running: '运行中',
  paused: '已暂停',
  awaiting_user: '待输入',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
  pending: '等待中',
};

export const NODE_KIND_LABELS: Record<DynamicNodeKind, string> = {
  ask: '询问',
  read: '读取',
  hole: '留白',
  report: '报告',
  trajectory: '轨迹',
};

export const QUANTUM_GLYPHS = ['ψ', '∇', 'Σ', '∂', 'λ', 'φ', 'Ω', '∫', 'Δ', 'θ', 'μ', 'ℏ'] as const;

const CHART_ACCENTS = [
  'var(--xn-chart-1)',
  'var(--xn-chart-2)',
  'var(--xn-chart-3)',
  'var(--xn-chart-4)',
  'var(--xn-chart-5)',
  'var(--xn-chart-6)',
  'var(--xn-chart-7)',
] as const;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function actorGlyph(actorId: string): string {
  return QUANTUM_GLYPHS[hashString(actorId) % QUANTUM_GLYPHS.length]!;
}

export function actorAccent(actorId: string): string {
  return CHART_ACCENTS[hashString(actorId) % CHART_ACCENTS.length]!;
}

export function selectDynamicRun(runs: DynamicScriptRun[], selectedId: string): DynamicScriptRun | null {
  if (selectedId) {
    const exact = runs.find((item) => item.id === selectedId);
    if (exact) return exact;
  }
  return runs.find((item) => DYNAMIC_ACTIVE_STATES.has(item.status) || item.status === 'awaiting_user') ?? runs[0] ?? null;
}

export function formatDuration(startedAt?: string, endedAt?: string, nowMs = Date.now()): string {
  if (!startedAt) return '—';
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return '—';
  const endMs = endedAt ? Date.parse(endedAt) : nowMs;
  if (!Number.isFinite(endMs)) return '—';
  const ms = Math.max(0, endMs - startMs);
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  if (mins < 60) return `${mins}m ${String(remSec).padStart(2, '0')}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${String(mins % 60).padStart(2, '0')}m`;
}

export function formatRunElapsed(
  run: Pick<DynamicScriptRun, 'createdAt' | 'updatedAt' | 'status' | 'events'>,
  nowMs = Date.now(),
): string {
  const started = run.events.find((e) => e.type === 'started')?.at ?? run.createdAt ?? run.events[0]?.at;
  const endAt = DYNAMIC_ACTIVE_STATES.has(run.status) ? undefined : (run.updatedAt || run.events.at(-1)?.at);
  return formatDuration(started, endAt, nowMs);
}

export function nodeDisplayLabel(node: DynamicNodeView): string {
  if (node.label?.trim()) return node.label.trim();
  if (node.question?.trim()) return node.question.trim().slice(0, 48);
  return node.siteId || node.id;
}

export function nodeGlyph(node: Pick<DynamicNodeView, 'actorId' | 'kind'>): string {
  if (node.actorId) return actorGlyph(node.actorId);
  if (node.kind === 'read') return '◈';
  if (node.kind === 'hole') return '?';
  if (node.kind === 'report') return '◉';
  if (node.kind === 'trajectory') return '⟐';
  return 'ψ';
}

export function statusTone(status: string): 'ok' | 'warn' | 'error' | 'info' | undefined {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'error';
  if (status === 'awaiting_user' || status === 'paused' || status === 'interrupted') return 'warn';
  if (status === 'running' || status === 'queued') return 'info';
  return undefined;
}

export function formatElapsedFromAt(started?: string, ended?: string, nowMs = Date.now()): string {
  return formatDuration(started, ended, nowMs);
}

export function filterRunEvents(
  events: readonly DynamicEventView[] | undefined,
  filter: 'all' | 'log' | 'node' | 'phase',
): DynamicEventView[] {
  const list = events ?? [];
  if (filter === 'log') return list.filter((e) => e.type === 'log');
  if (filter === 'phase') return list.filter((e) => e.type === 'phase');
  if (filter === 'node') return list.filter((e) => e.type.startsWith('node_') || e.type.startsWith('actor_'));
  return [...list];
}

export function formatEventLine(e: DynamicEventView): string {
  return `[#${e.seq} ${e.at.slice(11, 19)}] ${e.type}${e.phase ? ` (${e.phase})` : ''}${e.nodeId ? ` ${e.nodeId}` : ''}${e.message ? `: ${e.message}` : ''}`;
}

export function formatJson(value: unknown): string {
  if (value === undefined) return '—';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

export type PhaseLaneGroup = { phase: string; nodes: DynamicNodeView[] };

export function groupNodesByPhase(run: Pick<DynamicScriptRun, 'nodes' | 'events' | 'phase'>): PhaseLaneGroup[] {
  const orderedPhaseNames: string[] = [];
  for (const ev of run.events) {
    if (ev.type === 'phase' && ev.phase && !orderedPhaseNames.includes(ev.phase)) {
      orderedPhaseNames.push(ev.phase);
    }
  }
  const byPhase = new Map<string, DynamicNodeView[]>();
  for (const name of orderedPhaseNames) byPhase.set(name, []);
  const nodes = Object.values(run.nodes).sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0) || a.id.localeCompare(b.id));
  for (const node of nodes) {
    const key = node.phase || '未分组阶段';
    const list = byPhase.get(key) ?? [];
    list.push(node);
    byPhase.set(key, list);
  }
  return [...byPhase.entries()]
    .filter(([, list]) => list.length > 0)
    .map(([phase, list]) => ({ phase, nodes: list }));
}

export function replayNodeStatuses(run: DynamicScriptRun, eventStep: number): Map<string, string> {
  const map = new Map<string, string>();
  const total = run.events.length;
  if (eventStep >= total) {
    for (const node of Object.values(run.nodes)) map.set(node.id, node.status);
    return map;
  }
  for (const node of Object.values(run.nodes)) {
    map.set(node.id, node.importedCache ? 'completed' : 'pending');
  }
  const statusByEvent: Record<string, string> = {
    node_running: 'running',
    node_completed: 'completed',
    node_failed: 'failed',
    node_interrupted: 'interrupted',
    node_awaiting_user: 'awaiting_user',
    node_paused: 'paused',
  };
  for (let i = 0; i < eventStep; i += 1) {
    const ev = run.events[i];
    if (!ev?.nodeId) continue;
    const nextStatus = statusByEvent[ev.type];
    if (nextStatus) map.set(ev.nodeId, nextStatus);
  }
  return map;
}

export const ORCHESTRATOR_TEMPLATES: OrchestratorTemplate[] = [
  {
    id: 'docs-parallel',
    title: '工作区文档并行摘要',
    summary: '扫描工作区 Markdown 文档并并行提取摘要与字数统计（只读，不消耗模型额度）。',
    writable: false,
    concurrency: 4,
    args: JSON.stringify({ glob: '*.md', limit: 6 }, null, 2),
    source: `phase("扫描工作区");
const pattern = typeof args?.glob === "string" ? args.glob : "*.md";
const limit = typeof args?.limit === "number" ? args.limit : 6;
const targets = (await files.glob(pattern)).slice(0, limit);
log("发现文档:", targets.length);

phase("并行读取摘要");
const previews = await parallel(targets, async (file) => {
  const text = await files.read(file);
  return { file, chars: text.length, preview: text.slice(0, 140).trim() };
});

phase("生成报告");
report({ count: previews.length, previews });
return previews;`,
  },
  {
    id: 'review-fanout',
    title: '代码审查并行扇出',
    summary: '为安全与架构角色创建独立 Actor，并行审查指定文件并汇总结构化发现。',
    writable: false,
    concurrency: 4,
    args: JSON.stringify({ glob: 'ts/plugins/workflows/src/*.ts', limit: 4 }, null, 2),
    source: `interface ReviewFinding {
  file: string;
  severity: string;
  summary: string;
}

phase("收集目标文件");
const pattern = typeof args?.glob === "string" ? args.glob : "*.ts";
const targets = (await files.glob(pattern)).slice(0, typeof args?.limit === "number" ? args.limit : 4);
const reviewer = agent("code-reviewer", { role: "架构与安全审查员", model: "flash" });

phase("并行代码审查");
const findings = await parallel(targets, async (file) => {
  const snippet = (await files.read(file)).slice(0, 3200);
  return ask<ReviewFinding>(reviewer, \`审查文件 \${file} 的潜在缺陷与边界条件，给出简洁结论：\\n\${snippet}\`);
});

phase("汇总结论");
report({ reviewed: findings.length, findings });
return findings;`,
  },
  {
    id: 'staged-pipeline',
    title: '分阶段流水线',
    summary: '按“方案规划 → 人工确认留白 → 分步执行”顺序串联执行，支持断点恢复与缓存复用。',
    writable: false,
    concurrency: 2,
    args: JSON.stringify({ goal: '评估插件架构边界并给出重构清单' }, null, 2),
    source: `interface PlanBrief {
  steps: string[];
  risks: string;
}

phase("制定计划");
const planner = agent("planner", { role: "方案规划师", model: "pro" });
const executor = agent("executor", { role: "执行校验员", model: "flash" });
const goalText = typeof args?.goal === "string" ? args.goal : "检查工作区结构";

const stages = await pipeline([
  async () => ask<PlanBrief>(planner, \`为以下目标拆解 3 个可执行步骤与风险：\${goalText}\`),
  async (plan) => {
    phase("人工确认");
    const gate = await hole("approval", "请确认是否按上述步骤继续执行？（输入 true 或补充意见）");
    phase("执行验证");
    return ask(executor, \`基于计划与人工反馈执行只读核验：\${JSON.stringify({ plan, gate })}\`);
  },
]);

report({ goal: goalText, stages });
return stages;`,
  },
  {
    id: 'trajectory-triage',
    title: '历史轨迹故障排查',
    summary: '读取当前会话近期工具调用轨迹与异常记录，由诊断 Actor 定位根因。',
    writable: false,
    concurrency: 2,
    args: JSON.stringify({ last: 30 }, null, 2),
    source: `phase("采集会话轨迹");
const last = typeof args?.last === "number" ? args.last : 30;
const errors = await trajectory({ last, status: "error" });
const recent = await trajectory({ last: 12 });
log("异常轨迹条数:", errors.length, "近期轨迹条数:", recent.length);

phase("根因诊断");
const triager = agent("triager", { role: "故障诊断专家", model: "flash" });
const diagnosis = await ask(triager, \`分析以下执行轨迹与错误记录，给出根因与修复建议：\${JSON.stringify({ errors, recent })}\`);

phase("输出诊断报告");
report({ errorCount: errors.length, diagnosis });
return { errorCount: errors.length, diagnosis };`,
  },
];

const base = (sid: string, runId?: string) =>
  `/api/sessions/${encodeURIComponent(sid)}/workflow-scripts${runId ? `/${encodeURIComponent(runId)}` : ''}`;

export const listDynamicRuns = async (sid: string, signal?: AbortSignal): Promise<DynamicScriptRun[]> =>
  (await get<{ runs: DynamicScriptRun[] }>(base(sid), signal)).runs ?? [];

export const getDynamicRun = (sid: string, runId: string, signal?: AbortSignal) =>
  get<DynamicScriptRun>(base(sid, runId), signal);

export const compileDynamicScript = (sid: string, source: string, signal?: AbortSignal) =>
  post<DynamicCompileResult>(`${base(sid)}/compile`, { source }, signal);

export const runDynamicScript = (sid: string, body: RunDynamicScriptInput) =>
  post<DynamicScriptRun>(`${base(sid)}/run`, body);

export const startDynamicScript = (sid: string, runId: string, body: { digest: string; confirmed: boolean; allowReal?: boolean }) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/start`, body);

export const resumeDynamicScript = (sid: string, runId: string, body: { digest: string; confirmed: boolean; allowReal?: boolean }) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/resume`, body);

export const cancelDynamicScript = (sid: string, runId: string) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/cancel`, {});

export const recoverDynamicScript = (sid: string, runId: string) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/recover`, {});

export const updateDynamicConcurrency = (sid: string, runId: string, maxConcurrency: number) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/concurrency`, { maxConcurrency });

export const resolveDynamicNode = (sid: string, runId: string, nodeId: string, answer: unknown) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/resolve`, { nodeId, answer });

export const amendDynamicScript = (sid: string, runId: string, source: string) =>
  post<DynamicScriptRun>(`${base(sid, runId)}/amend`, { source });

export const readActorJournal = (sid: string, runId: string, actorId: string, signal?: AbortSignal) =>
  get<{ actorId: string; messages: DynamicActorJournalMessage[] }>(
    `${base(sid, runId)}/actors/${encodeURIComponent(actorId)}/journal`,
    signal,
  );
