/** The script workflows at work in this process, and those that ended while it ran. */
import type { DynamicWorkflowService } from './dynamic-service.ts';
import type { DynamicWorkflowRun } from './dynamic-types.ts';

export interface WorkflowActivity { id: string; sessionId: string; title: string; status: string; startedAt: number | null; endedAt: number | null; done: number; total: number; phase: string | null }
const KEEP = 24;
const time = (value: string | undefined): number | null => { const at = Date.parse(value ?? ''); return Number.isFinite(at) ? at : null; };

function row(run: DynamicWorkflowRun, active: boolean): WorkflowActivity {
  const asks = Object.values(run.nodes).filter(node => node.kind === 'ask');
  return { id: run.id, sessionId: run.parentSessionId, title: Array.from(run.name.replace(/\s+/gu, ' ').trim()).slice(0, 80).join(''), status: active ? 'running' : run.status,
    startedAt: time(asks.map(node => node.startedAt).filter(Boolean).sort()[0]) ?? time(run.createdAt), endedAt: active ? null : time(run.updatedAt),
    done: asks.filter(node => node.status === 'completed').length, total: asks.length, phase: run.phase?.slice(0, 60) ?? null };
}

export function workflowActivity(service: { active(): string[]; store: Pick<DynamicWorkflowService['store'], 'load'> }): () => WorkflowActivity[] {
  const seen = new Map<string, WorkflowActivity | null>();
  return () => {
    const active = new Set(service.active());
    for (const id of active) if (!seen.has(id)) seen.set(id, null);
    for (const [id, before] of seen) {
      if (!active.has(id) && before && before.status !== 'running') continue;
      try { seen.set(id, row(service.store.load(id), active.has(id))); } catch { seen.delete(id); }
    }
    for (const id of seen.keys()) { if (seen.size <= KEEP) break; if (!active.has(id)) seen.delete(id); }
    return [...seen.values()].filter(item => item !== null);
  };
}
