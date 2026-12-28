/**
 * What is at work beside the conversation: sub-agents, swarms, script workflows, background commands and jobs, the gateway
 * the models come through, and the computer itself while a conversation reads or works it.
 * One answer of the service (`GET /api/sessions/activity`) for every place that shows it. While something runs it is asked
 * for every two seconds, otherwise now and then, and not at all by a page nobody looks at.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { requestGet } from '../sessionHttp';
import { startSessionPolling } from '../SessionPolling';

export type AgentRun = { id: string; sessionId: string; title: string; agent: string; status: string; startedAt: number | null; endedAt: number | null; steps: number };
export type SwarmRun = { id: string; sessionId: string; title: string; status: string; startedAt: number | null; endedAt: number | null; members: { name: string; role: string; state: string }[] };
export type WorkflowRun = { id: string; sessionId: string; title: string; status: string; startedAt: number | null; endedAt: number | null; done: number; total: number };
export type ControlRun = { id: string; sessionId: string; status: string; phase: 'look' | 'act'; startedAt: number | null; endedAt: number | null; waiting: boolean; /** Worked by a plugin with a page of its own, not by a conversation. */ plugin: 'geodesic' | null };
/** `command`: left running by the conversation itself. `job`: a durable run with a worker of its own; without a `sessionId` it was started by hand. */
export type BackgroundRun = { id: string; kind: 'command' | 'job'; sessionId: string; /** The swarm member that started it. */ by: string | null; title: string; status: string; startedAt: number | null; endedAt: number | null; exitCode: number | null; done: number; total: number; /** Its title is a command. */ single: boolean };
export type Gateway = { id: string; state: string; version: string | null; error: string | null; source: string | null; active: number; models: string[]; requests: number };
export type Activity = {
  /** The service's clock less the page's. */
  skew: number; subagents: AgentRun[]; swarms: SwarmRun[]; workflows: WorkflowRun[]; background: BackgroundRun[]; gateways: Gateway[]; control: ControlRun[];
};

type Row = Record<string, unknown>;
const text = (value: unknown): string => typeof value === 'string' ? value : '', count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0, moment = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.slice(0, 200).filter((item): item is Row => !!item && typeof item === 'object' && typeof (item as Row).id === 'string') : [];
const run = (row: Row) => ({ id: text(row.id), sessionId: text(row.sessionId), title: text(row.title), status: text(row.status) || 'unknown', startedAt: moment(row.startedAt), endedAt: moment(row.endedAt) });

export function parseActivity(value: unknown, now = Date.now()): Activity {
  const row = (value && typeof value === 'object' ? value : {}) as Row;
  return { skew: typeof row.at === 'number' ? row.at - now : 0,
    subagents: rows(row.subagents).map(item => ({ ...run(item), agent: text(item.agent), steps: count(item.steps) })),
    swarms: rows(row.swarms).map(item => ({ ...run(item), members: (Array.isArray(item.members) ? item.members as Row[] : []).slice(0, 64).map(member => ({ name: text(member?.name), role: text(member?.role), state: text(member?.state) })) })),
    workflows: rows(row.workflows).map(item => ({ ...run(item), done: count(item.done), total: count(item.total) })),
    background: rows(row.background).map(item => ({ ...run(item), kind: item.kind === 'job' ? 'job' as const : 'command' as const, by: text(item.by) || null, exitCode: typeof item.exitCode === 'number' ? item.exitCode : null, done: count(item.done), total: count(item.total), single: item.kind !== 'job' || item.single === true })),
    control: rows(row.control).map(item => ({ ...run(item), status: 'running', phase: item.phase === 'act' ? 'act' as const : 'look' as const, waiting: item.waiting === true, plugin: item.plugin === 'geodesic' ? 'geodesic' as const : null })),
    gateways: rows(row.gateways).map(item => ({ id: text(item.id), state: text(item.state) || 'stopped', version: text(item.version) || null, error: text(item.error) || null, source: text(item.source) || null, active: count(item.active), models: Array.isArray(item.models) ? item.models.filter((model): model is string => typeof model === 'string') : [], requests: count(item.requests) })) };
}

export const isRunning = (item: { status: string }): boolean => item.status === 'running';
export const working = (activity: Activity | null): boolean => !!activity && (activity.subagents.some(isRunning) || activity.swarms.some(isRunning) || activity.workflows.some(isRunning) || activity.background.some(isRunning) || activity.control.length > 0 || activity.gateways.some(item => item.active > 0 || item.state === 'starting'));
export type Counts = { control: ControlRun['phase'] | null; subagents: number; swarms: number; workflows: number; background: number };
/** The part of one task, and what runs in the others, by task. */
export function byTask(activity: Activity | null, sessionId: string | null) {
  const own = <T extends { sessionId: string }>(list: T[] = []): T[] => list.filter(item => item.sessionId === sessionId), others = new Map<string, Counts>();
  const other = (id: string): Counts => { const entry = others.get(id) ?? { control: null, subagents: 0, swarms: 0, workflows: 0, background: 0 }; others.set(id, entry); return entry; };
  const plugin = activity?.control.find(item => item.plugin) ?? null;
  for (const item of activity?.control ?? []) if (!item.plugin && item.sessionId !== sessionId && item.sessionId) other(item.sessionId).control = item.phase;
  for (const kind of ['subagents', 'swarms', 'workflows', 'background'] as const) for (const item of activity?.[kind] ?? []) if (item.sessionId !== sessionId && item.sessionId && isRunning(item)) other(item.sessionId)[kind] += 1;
  return { subagents: own(activity?.subagents), swarms: own(activity?.swarms), workflows: own(activity?.workflows), background: own(activity?.background), /** Started by hand on the workflow page, for no conversation. */ loose: (activity?.background ?? []).filter(item => !item.sessionId && isRunning(item)), control: own(activity?.control)[0] ?? null, plugin, others };
}

/** The conversation whose list is to open by itself: somebody asked to see what a note was about. */
let wanted: string | null = null;
export function showRunning(sessionId: string): void { wanted = sessionId; window.dispatchEvent(new Event('xueness:running')); }
export function takeWanted(sessionId: string | null): boolean { if (!sessionId || wanted !== sessionId) return false; wanted = null; return true; }

let current: Activity | null = null, shape = '';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Tells the page only when something other than the clock has changed. */
export function publishActivity(next: Activity | null): void {
  const { skew: _skew, ...rest } = next ?? { skew: 0 }, key = next ? JSON.stringify(rest) : '';
  if (key === shape && (next === null) === (current === null)) return;
  shape = key; current = next;
  for (const listener of listeners) listener();
}
export const currentActivity = (): Activity | null => current;
export const useActivity = (): Activity | null => useSyncExternalStore(subscribe, currentActivity, currentActivity);

/** Asks while the page is open. `busy`: a task runs, so something may start at any moment. */
export function useActivityPolling(enabled: boolean, busy: boolean): void {
  const activity = useActivity(), lively = working(activity) || busy, calm = activity?.gateways.some(item => item.state !== 'stopped') ? 6000 : 12_000;
  useEffect(() => { if (!enabled) publishActivity(null); }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const stop = startSessionPolling({ initialDelayMs: lively ? 300 : 1500, visibleDelayMs: lively ? 2000 : calm, hiddenDelayMs: lively ? 15_000 : 120_000,
      refresh: async () => { const answer = await requestGet<unknown>('/api/sessions/activity', request.signal); if (!request.signal.aborted) publishActivity(parseActivity(answer)); } });
    return () => { request.abort(); stop(); };
  }, [enabled, lively, calm]);
}
