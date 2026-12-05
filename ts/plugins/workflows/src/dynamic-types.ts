/** Workflow records wrap the pure script execution contracts. */
import type { JsonSchema } from '@xueness/contracts';
import type { DynamicActor, DynamicTrajectoryFilter } from './script/dynamic-types.ts';
export type {
  DynamicDiagnostic, DynamicSite, CompiledDynamicWorkflow, DynamicActor, DynamicActorPersona,
  DynamicTrajectoryEntry, DynamicTrajectoryFilter, DynamicScriptHost, DynamicEvaluationOptions,
} from './script/dynamic-types.ts';

export type DynamicRunStatus = 'draft' | 'queued' | 'running' | 'paused' | 'awaiting_user' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface DynamicActorRecord extends DynamicActor { sessionId?: string; asks: number }
export interface DynamicNode {
  id: string; siteId: string; ordinal: number; kind: 'ask' | 'read' | 'hole' | 'report' | 'trajectory';
  inputHash: string; status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted' | 'awaiting_user';
  actorId?: string; actorSeq?: number; result?: unknown; error?: string; question?: string;
  phase?: string; label?: string; model?: string; startedAt?: string; endedAt?: string;
}
export interface DynamicEvent { seq: number; type: string; at: string; nodeId?: string; actorId?: string; message?: string; phase?: string }
export interface DynamicWorkflowRun {
  id: string; parentSessionId: string; root: string; name: string; description?: string; source: string; sourceHash: string;
  args?: unknown; status: DynamicRunStatus; maxConcurrency: number; writable: boolean; createdAt: string; updatedAt: string;
  actors: Record<string, DynamicActorRecord>; nodes: Record<string, DynamicNode>; events: DynamicEvent[];
  reports: unknown[]; result?: unknown; error?: string; phase?: string; allowReal: boolean;
  approvedDigest?: string; importedFrom?: string; workspaceFingerprint?: string | null;
  noticed?: Record<string, true>;
}

export interface DynamicAskRequest {
  run: DynamicWorkflowRun; actor: DynamicActorRecord; node: DynamicNode; instructions: string;
  schema?: JsonSchema; signal: AbortSignal; rememberSession(sessionId: string): void;
}
export interface DynamicAskResult { status: 'completed' | 'awaiting_user' | 'paused'; value?: unknown; question?: string }
export interface DynamicWorkflowDriver {
  ask(request: DynamicAskRequest): Promise<DynamicAskResult>;
  read(run: DynamicWorkflowRun, operation: 'files.read' | 'files.glob', args: unknown[], signal: AbortSignal): Promise<unknown>;
  trajectory?(run: DynamicWorkflowRun, filter: DynamicTrajectoryFilter | undefined, signal: AbortSignal): Promise<unknown>;
}
