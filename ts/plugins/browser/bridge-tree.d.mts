type Row = Record<string, unknown>;
export interface PageView { width: number; height: number }
export interface LimitedTree { nodes: Row[]; nodeCount: number; totalNodes: number; truncated: boolean; rootMissing?: boolean; above?: number; below?: number; behind?: number }
export const SNAPSHOT_MAX_NODES: number;
export const SNAPSHOT_REF: RegExp;
export function limitAccessibilityTree(input: unknown, options?: { interactive?: boolean; root?: string; masked?: ReadonlySet<string>; maxNodes?: number; view?: PageView; layers?: readonly { refs: string[]; whole: boolean }[] }): LimitedTree;
export function findMatches(input: unknown, query: string, options?: { max?: number; masked?: ReadonlySet<string> }): { matches: Row[]; total: number; truncated: boolean };
