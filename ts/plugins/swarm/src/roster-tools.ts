/**
 * Antigravity-style dynamic roster, title, and model discovery tools for both
 * the parent conversation and active swarm members (`swarm_add`, `swarm_title`,
 * `swarm_models`).
 */
import type { CapabilityDeclaration, JsonSchema } from "@xueness/contracts";
import type { ToolDefinition, ToolEnv, ToolResult } from "@xueness/engine-tools";
import { CHANNEL_OPS, THREAD_SCHEMA } from "./channels.ts";
import { modelFromText, modelSchema, PlanError } from "./plan.ts";
import type { SwarmModelOption } from "./roster.ts";
import { SwarmServiceError, type SwarmService } from "./service.ts";
import type { SwarmRecord } from "./store.ts";
import { swarmSummary, type SwarmBinding } from "./tools.ts";

type Row = Record<string, unknown>;
const STATE: CapabilityDeclaration = { fs: { read: ["state"], write: ["state"] } };

const ok = (output: string, data?: unknown): ToolResult => ({ ok: true, output, ...(data === undefined ? {} : { data }) } as ToolResult);
const fail = (code: string, message: string): ToolResult => ({ ok: false, output: message, error: { code, message } } as ToolResult);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

async function guarded(action: () => ToolResult | Promise<ToolResult>): Promise<ToolResult> {
  try { return await action(); }
  catch (error) {
    if (error instanceof SwarmServiceError) return fail(error.status === 404 ? "not_found" : error.status === 403 ? "forbidden" : "swarm_refused", error.message);
    if (error instanceof PlanError) return fail("invalid_plan", error.message);
    throw error;
  }
}

const ADD_PROPERTIES: Record<string, JsonSchema> = {
  name: { type: "string", description: "Roster name (or base prefix when count/n/tasks is set), e.g. \"helper\" or \"shard\"." },
  task: { type: "string", description: "Assignment brief: what this worker owns and what done looks like." },
  tasks: { type: "array", items: { type: "string" }, description: "Optional per-worker slice targets (<name>-1..K) combined with task." },
  count: { type: "integer", minimum: 1, maximum: 6, description: "Optional homogeneous copy count (<name>-1..N)." },
  n: { type: "integer", minimum: 1, maximum: 6, description: "Alias for count (<name>-1..N)." },
  owns: { type: "array", description: "Workspace-relative paths (within approved scope)." },
  commands: { type: "array", items: { type: "string" }, description: "Allowed commands (within approved scope)." },
  groups: { type: "array", items: { type: "string" } },
  channels: { type: "array", items: { type: "string" } },
  fork: { type: "string", description: "Optional existing member name (or \"coordinator\") to warm-fork context from." },
  model: modelSchema("Optional; one of the approved models."),
};

const CHANNEL_PROPERTIES: Record<string, JsonSchema> = {
  op: { type: "string", enum: [...CHANNEL_OPS], description: "Channel operation: create, archive, subscribe, or unsubscribe." },
  channel: { type: "string", description: "Channel name (leading # optional)." },
  topic: { type: "string", maxLength: 200, description: "Optional channel topic when creating." },
  member: { type: "string", description: "Target member name for subscribe/unsubscribe." },
};

/** A gateway can offer hundreds of models; a tool answer shows the useful end of the list. */
const MODEL_LIMIT = 40;

/** Matches first by query, then saved profiles and routing groups ahead of a gateway's single models. */
export function selectModels(configured: readonly SwarmModelOption[], query = ""): { shown: SwarmModelOption[]; hidden: number } {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const matched = words.length === 0 ? [...configured]
    : configured.filter((item) => { const text = `${item.providerId} ${item.model ?? ""} ${item.name ?? ""} ${item.source ?? ""}`.toLowerCase(); return words.every((word) => text.includes(word)); });
  const rank = (item: SwarmModelOption): number => (item.group ? 1 : item.source === undefined || item.source === "saved" ? 0 : 2);
  const ordered = matched.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map(({ item }) => item);
  return { shown: ordered.slice(0, MODEL_LIMIT), hidden: Math.max(0, ordered.length - MODEL_LIMIT) };
}

function formatModels(configured: readonly SwarmModelOption[], approved?: readonly { providerId: string; model: string | null }[], hidden = 0): Row {
  return {
    default: "inherit",
    ...(hidden > 0 ? { notShown: hidden } : {}),
    ...(approved ? { approvedModels: approved } : {}),
    configuredModels: configured.map((item) => ({
      provider_id: item.providerId,
      model: item.model,
      ...(item.name ? { name: item.name } : {}),
      ...(item.source ? { source: item.source } : {}),
      ...(item.group ? { routingGroup: true } : {}),
    })),
  };
}

export function parentRosterTools(binding: SwarmBinding, owned: (env: ToolEnv, id: unknown) => SwarmRecord): ToolDefinition[] {
  return [
    {
      name: "swarm_models",
      description: "List configured model profiles (saved ones, plus Magpie gateway and Colab models) that can be assigned in swarm_start or swarm_add. A Magpie routing group keeps a member going when one account runs out.",
      inputSchema: { type: "object", additionalProperties: false, properties: { swarm_id: { type: "string" }, query: { type: "string", maxLength: 80, description: "Optional words to find in the model or provider name." } } },
      gate: "planning", mutating: false, readOnly: true, concurrencySafe: true, requires: STATE,
      run: (input: Row, env: ToolEnv) => guarded(() => {
        const { shown: configured, hidden } = selectModels(binding.listModels?.() ?? [], text(input.query));
        const approved = input.swarm_id ? owned(env, input.swarm_id).approvedModels : undefined;
        const data = formatModels(configured, approved, hidden);
        const lines = configured.map((m) => `- { provider_id: "${m.providerId}", model: ${m.model ? `"${m.model}"` : "null"} }${m.name ? ` (${m.name}${m.group ? ", routing group" : ""})` : ""}`);
        if (hidden > 0) lines.push(`- … ${hidden} more; pass "query" to find one`);
        return ok(lines.length ? `Available models:\n- "inherit" (current conversation model)\n${lines.join("\n")}` : "Available models: \"inherit\" (current conversation model).", data);
      }),
    },
    {
      name: "swarm_title",
      description: "Set or update the short UI title of a swarm in this conversation.",
      inputSchema: { type: "object", additionalProperties: false, required: ["swarm_id", "title"], properties: { swarm_id: { type: "string" }, title: { type: "string", maxLength: 120 } } },
      gate: "planning", mutating: false, readOnly: false, concurrencySafe: false, requires: STATE,
      run: (input: Row, env: ToolEnv) => guarded(() => {
        const record = owned(env, input.swarm_id);
        const updated = binding.service()!.setTitle(record.id, text(input.title), "parent");
        return ok(`Swarm ${updated.id} title set to "${updated.title}".`, { id: updated.id, title: updated.title });
      }),
    },
    {
      name: "swarm_add",
      description: "Add a worker (or sharded worker group via count/n/tasks) to an active swarm within its approved path/command/model scope, optionally forked from an existing member.",
      inputSchema: { type: "object", additionalProperties: false, required: ["swarm_id", "name"], properties: { swarm_id: { type: "string" }, ...ADD_PROPERTIES } },
      gate: "planning", mutating: false, readOnly: false, concurrencySafe: false, requires: STATE,
      run: (input: Row, env: ToolEnv) => guarded(() => {
        const record = owned(env, input.swarm_id);
        const updated = binding.service()!.addMember(record.id, {
          name: text(input.name),
          task: text(input.task) || undefined,
          tasks: Array.isArray(input.tasks) ? strings(input.tasks) : undefined,
          count: typeof input.count === "number" ? input.count : undefined,
          n: typeof input.n === "number" ? input.n : undefined,
          owns: Array.isArray(input.owns) ? input.owns : undefined,
          commands: Array.isArray(input.commands) ? strings(input.commands) : undefined,
          groups: Array.isArray(input.groups) ? strings(input.groups) : undefined,
          channels: Array.isArray(input.channels) ? strings(input.channels) : undefined,
          fork: text(input.fork) || undefined,
          model: modelFromText(input.model, binding.listModels?.() ?? []),
        }, "parent");
        return ok(`Swarm ${updated.id} now has ${updated.members.length} members.`, swarmSummary(updated));
      }),
    },
    {
      name: "swarm_channel",
      description: "Create, archive, subscribe or unsubscribe a swarm channel on the board.",
      inputSchema: { type: "object", additionalProperties: false, required: ["swarm_id", "op", "channel"], properties: { swarm_id: { type: "string" }, ...CHANNEL_PROPERTIES } },
      gate: "planning", mutating: false, readOnly: false, concurrencySafe: false, requires: STATE,
      run: (input: Row, env: ToolEnv) => guarded(() => {
        const record = owned(env, input.swarm_id);
        const updated = binding.service()!.manageChannel(record.id, {
          op: text(input.op),
          channel: text(input.channel),
          topic: typeof input.topic === "string" ? input.topic : undefined,
          member: text(input.member) || undefined,
        }, "parent");
        return ok(`Swarm ${updated.id} channel "${text(input.op)}" updated.`, { id: updated.id, channels: updated.channels ?? [] });
      }),
    },
    {
      name: "swarm_threads",
      description: "Set or update the workstream threads grouping swarm members.",
      inputSchema: { type: "object", additionalProperties: false, required: ["swarm_id", "threads"], properties: { swarm_id: { type: "string" }, threads: { type: "array", maxItems: 8, items: THREAD_SCHEMA } } },
      gate: "planning", mutating: false, readOnly: false, concurrencySafe: false, requires: STATE,
      run: (input: Row, env: ToolEnv) => guarded(() => {
        const record = owned(env, input.swarm_id);
        const updated = binding.service()!.setThreads(record.id, input.threads, "parent");
        return ok(`Updated ${updated.threads?.length ?? 0} thread(s) on swarm ${updated.id}.`, { id: updated.id, threads: updated.threads ?? [] });
      }),
    },
  ] as unknown as ToolDefinition[];
}

export function memberRosterTools(binding: SwarmBinding): ToolDefinition[] {
  const me = binding.member!;
  const service = (): SwarmService => { const value = binding.service(); if (!value) throw new SwarmServiceError(503, "the swarm service is unavailable"); return value; };
  const base = { gate: "planning", mutating: false, readOnly: false, concurrencySafe: false, alwaysLoad: true, requires: STATE };
  return [
    {
      ...base, name: "swarm_models", readOnly: true, concurrencySafe: true,
      description: "List models approved for this swarm (usable immediately with swarm_model or swarm_add) and configured host models.",
      inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string", maxLength: 80, description: "Optional words to find in the model or provider name." } } },
      run: (input: Row) => guarded(() => {
        const record = service().get(me.swarmId);
        const { shown, hidden } = selectModels(binding.listModels?.() ?? [], text(input.query));
        const data = formatModels(shown, record.approvedModels ?? [], hidden);
        const approved = (record.approvedModels ?? []).map((m) => `{ provider_id: "${m.providerId}", model: ${m.model ? `"${m.model}"` : "null"} }`);
        return ok(`Swarm models: "inherit"${approved.length ? `, ${approved.join(", ")}` : ""}.`, data);
      }),
    },
    {
      ...base, name: "swarm_title",
      description: "Coordinator only: set or update the short UI title of this swarm.",
      inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", maxLength: 120 } } },
      run: (input: Row) => guarded(() => {
        const updated = service().setTitle(me.swarmId, text(input.title), me.name);
        return ok(`Swarm title updated to "${updated.title}".`);
      }),
    },
    {
      ...base, name: "swarm_add",
      description: "Spawn a new worker or helper (or sharded group via count/n/tasks) on the board within approved scope. Workers may spawn helpers within their own scope (a helper cannot own a path another member already owns) and may later kill or model-switch helpers they added; pass fork: \"<member>\" or \"coordinator\" to warm-fork context.",
      inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: ADD_PROPERTIES },
      run: (input: Row) => guarded(() => {
        const before = new Set(service().get(me.swarmId).members.map((m) => m.name));
        const updated = service().addMember(me.swarmId, {
          name: text(input.name),
          task: text(input.task) || undefined,
          tasks: Array.isArray(input.tasks) ? strings(input.tasks) : undefined,
          count: typeof input.count === "number" ? input.count : undefined,
          n: typeof input.n === "number" ? input.n : undefined,
          owns: Array.isArray(input.owns) ? input.owns : undefined,
          commands: Array.isArray(input.commands) ? strings(input.commands) : undefined,
          groups: Array.isArray(input.groups) ? strings(input.groups) : undefined,
          channels: Array.isArray(input.channels) ? strings(input.channels) : undefined,
          fork: text(input.fork) || undefined,
          model: modelFromText(input.model, binding.listModels?.() ?? []),
        }, me.name);
        const created = updated.members.filter((m) => !before.has(m.name)).map((m) => `@${m.name}`);
        return ok(`Added ${created.join(", ")} and posted assignment on the board.`);
      }),
    },
    {
      ...base, name: "swarm_channel",
      description: "Manage swarm channels: coordinator may create, archive, subscribe or unsubscribe any member; workers may subscribe or unsubscribe themselves or helpers they added (member defaults to yourself).",
      inputSchema: { type: "object", additionalProperties: false, required: ["op", "channel"], properties: CHANNEL_PROPERTIES },
      run: (input: Row) => guarded(() => {
        const updated = service().manageChannel(me.swarmId, {
          op: text(input.op),
          channel: text(input.channel),
          topic: typeof input.topic === "string" ? input.topic : undefined,
          member: text(input.member) || undefined,
        }, me.name);
        return ok(`Channel operation "${text(input.op)}" applied.`, { channels: updated.channels ?? [] });
      }),
    },
    {
      ...base, name: "swarm_threads",
      description: "Coordinator only: define or update the workstream threads grouping swarm members.",
      inputSchema: { type: "object", additionalProperties: false, required: ["threads"], properties: { threads: { type: "array", maxItems: 8, items: THREAD_SCHEMA } } },
      run: (input: Row) => guarded(() => {
        const updated = service().setThreads(me.swarmId, input.threads, me.name);
        return ok(`Updated ${updated.threads?.length ?? 0} thread(s).`, { threads: updated.threads ?? [] });
      }),
    },
  ] as unknown as ToolDefinition[];
}
