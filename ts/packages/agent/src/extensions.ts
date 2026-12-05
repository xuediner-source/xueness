/**
 * Declarative stage ordering and capability collection for agent extensions.
 *
 * Extensions omitting `stage` default to `"post-view"` and `order` defaults to `0`.
 * Sorting is stable, so existing arrays of unstaged extensions keep their exact order.
 */
import type { AgentExtension } from "./types.ts";

/**
 * Ordered lifecycle stages for agent extensions:
 * - `runtime`: session/turn state, event recording, tool tracking, delivery, steering, queue
 * - `context`: prompt context injection (guidance, memory, skills, hooks, pre-view hooks)
 * - `view`: prompt view construction, tool contract, compaction, provider shaping/execution
 * - `post-view`: post-view & post-decode hooks (approvals, tool judge, parent orchestrators, default for unstaged extensions)
 * - `finalize`: result budgeting, context lens, pre-request reconcile/capability guards, tool media
 */
export const AGENT_EXTENSION_STAGES = [
  "runtime",
  "context",
  "view",
  "post-view",
  "finalize",
] as const;

export type AgentExtensionStage = (typeof AGENT_EXTENSION_STAGES)[number];

export const DEFAULT_EXTENSION_STAGE: AgentExtensionStage = "post-view";

const STAGE_RANK: Readonly<Record<AgentExtensionStage, number>> = {
  runtime: 0,
  context: 1,
  view: 2,
  "post-view": 3,
  finalize: 4,
};

function stageRank(stage: AgentExtensionStage | undefined): number {
  return STAGE_RANK[stage ?? DEFAULT_EXTENSION_STAGE] ?? STAGE_RANK[DEFAULT_EXTENSION_STAGE];
}

function numericOrder(order: number | undefined): number {
  return typeof order === "number" && Number.isFinite(order) ? order : 0;
}

/** Minimal shape needed to collect capability tokens from extensions or static descriptors. */
export type ExtensionCapabilitySource = Pick<AgentExtension, "id" | "capabilities">;

/**
 * Return extensions stably ordered by `(stage, order, inputIndex)`.
 * Does not mutate the input array; arrays with no `stage`/`order` keep their exact input order.
 */
export function orderExtensions<T extends Pick<AgentExtension, "stage" | "order">>(
  extensions: readonly T[],
): T[] {
  return extensions
    .map((extension, index) => ({
      extension,
      stage: stageRank(extension.stage),
      order: numericOrder(extension.order),
      index,
    }))
    .sort((left, right) => left.stage - right.stage || left.order - right.order || left.index - right.index)
    .map((entry) => entry.extension);
}

/**
 * Collect declared capabilities from currently enabled extensions (plus optional host extras).
 * Fails closed: if `enabled(id)` throws, that extension's capabilities are omitted.
 */
export function collectExtensionCapabilities(
  extensions: readonly ExtensionCapabilitySource[],
  enabled: (id: string) => boolean,
  extra?: Iterable<string>,
): Set<string> {
  const supported = new Set<string>(extra);
  for (const extension of extensions) {
    if (!extension.capabilities?.length) continue;
    let active = false;
    try { active = enabled(extension.id) === true; } catch { active = false; }
    if (!active) continue;
    for (const capability of extension.capabilities) supported.add(capability);
  }
  return supported;
}

/**
 * Return a copy of `extension` tagged with `stage` (and optional `order`) without mutating the original.
 * Explicit `stage`/`order` already set on the extension win unless `override` is true; when `override` is true,
 * `stage` (and `order` if provided) replace existing values while an omitted `order` preserves `extension.order`.
 */
export function withExtensionStage<T extends AgentExtension>(
  extension: T,
  stage: AgentExtensionStage,
  order?: number,
  override = false,
): T {
  const nextStage = override ? stage : (extension.stage ?? stage);
  const nextOrder = order === undefined ? extension.order : (override ? order : (extension.order ?? order));
  if (nextStage === extension.stage && nextOrder === extension.order) return extension;
  return Object.assign(
    Object.create(Object.getPrototypeOf(extension)) as T,
    extension,
    { stage: nextStage, ...(nextOrder !== undefined ? { order: nextOrder } : {}) },
  );
}
