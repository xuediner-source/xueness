/**
 * Swarm channels and workstream threads: normalization, lifecycle operations
 * (`create`, `archive`, `subscribe`, `unsubscribe`), thread definitions, and pure
 * record helpers extracted from `service.ts`.
 */
import { isDict, type JsonSchema } from "@xueness/contracts";
import { clip, NAME, PlanError, RESERVED_NAMES, SwarmServiceError } from "./errors.ts";
import type { CriterionResult, SwarmChannel, SwarmRecord } from "./store.ts";

export const CHANNEL_LIMIT = 20;
export const THREAD_LIMIT = 8;
export const THREAD_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const CHANNEL_OPS = ["create", "archive", "subscribe", "unsubscribe"] as const;
export type ChannelOp = (typeof CHANNEL_OPS)[number];

export interface SwarmThread {
  id: string;
  title: string;
  goal?: string;
  members: string[];
}

export interface ChannelOpInput {
  op: string;
  channel: string;
  topic?: string;
  member?: string;
}

export const THREAD_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "members"],
  properties: {
    id: { type: "string", description: "Unique lowercase slug (/^[a-z][a-z0-9-]{0,31}$/)." },
    title: { type: "string", maxLength: 120 },
    goal: { type: "string", maxLength: 300 },
    members: { type: "array", items: { type: "string" } },
  },
};

const isTerminal = (status: SwarmRecord["status"]): boolean =>
  status === "completed" || status === "failed" || status === "cancelled";

const reqText = (value: unknown, field: string, max: number): string => {
  if (value === undefined || value === null) throw new PlanError(`${field} is required`);
  if (typeof value !== "string") throw new PlanError(`${field} must be text`);
  const trimmed = value.trim();
  if (!trimmed) throw new PlanError(`${field} must not be empty`);
  if (Array.from(trimmed).length > max) throw new PlanError(`${field} is limited to ${max} characters`);
  return trimmed;
};

export function normalizeChannelName(value: unknown, field: string): string {
  const name = reqText(value, field, 24).replace(/^#/, "").toLowerCase();
  if (name === "main") return "main";
  if (!NAME.test(name) || RESERVED_NAMES.has(name)) throw new PlanError(`${field} is not a usable channel name`);
  return name;
}

export function normalizeThreads(input: unknown, validMembers?: ReadonlySet<string>): SwarmThread[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new PlanError("threads must be a list");
  if (input.length > THREAD_LIMIT) throw new PlanError(`threads is limited to ${THREAD_LIMIT} entries`);
  const seen = new Set<string>();
  return input.map((raw, idx) => {
    const field = `threads[${idx}]`;
    if (!isDict(raw)) throw new PlanError(`${field} must be an object`);
    const id = reqText(raw.id, `${field}.id`, 32);
    if (!THREAD_ID.test(id)) throw new PlanError(`${field}.id must match /^[a-z][a-z0-9-]{0,31}$/`);
    if (seen.has(id)) throw new PlanError(`duplicate thread id "${id}"`);
    seen.add(id);
    const title = reqText(raw.title, `${field}.title`, 120);
    let goal: string | undefined;
    if (raw.goal !== undefined && raw.goal !== null) {
      if (typeof raw.goal !== "string") throw new PlanError(`${field}.goal must be text`);
      const clean = raw.goal.trim();
      if (Array.from(clean).length > 300) throw new PlanError(`${field}.goal is limited to 300 characters`);
      if (clean) goal = clean;
    }
    const rawMembers = raw.members === undefined || raw.members === null ? [] : raw.members;
    if (!Array.isArray(rawMembers)) throw new PlanError(`${field}.members must be a list`);
    const members: string[] = [];
    for (let at = 0; at < rawMembers.length; at += 1) {
      const entry = rawMembers[at];
      if (typeof entry !== "string") throw new PlanError(`${field}.members[${at}] must be text`);
      const name = entry.trim().replace(/^@/, "").toLowerCase();
      if (!name) throw new PlanError(`${field}.members[${at}] must not be empty`);
      if (validMembers && !validMembers.has(name)) {
        throw new PlanError(`${field}.members[${at}] references unknown member @${name}`);
      }
      if (!members.includes(name)) members.push(name);
    }
    return { id, title, ...(goal !== undefined ? { goal } : {}), members };
  });
}

function ensureChannels(existing?: readonly SwarmChannel[]): SwarmChannel[] {
  const list = existing?.length ? existing.map((c) => ({ ...c })) : [];
  if (!list.some((c) => c.name === "main")) {
    list.unshift({ name: "main", topic: "General swarm board", createdBy: "system" });
  }
  return list;
}

export function buildInitialChannels(members: readonly { name: string; channels: readonly string[] }[]): SwarmChannel[] {
  const channels: SwarmChannel[] = [{ name: "main", topic: "General swarm board", createdBy: "system" }];
  for (const member of members) {
    for (const chan of member.channels) {
      if (chan !== "*" && chan !== "main" && !channels.some((c) => c.name === chan)) {
        channels.push({ name: chan, topic: "", createdBy: member.name });
      }
    }
  }
  return channels;
}

export function ensureChannelOnPost(record: SwarmRecord, chan: string, from: string): boolean {
  const channels = ensureChannels(record.channels);
  const existing = channels.find((c) => c.name === chan);
  if (existing?.archived) throw new SwarmServiceError(409, `channel #${chan} is archived`);
  if (!existing && chan !== "main") {
    if (channels.length >= CHANNEL_LIMIT) throw new SwarmServiceError(400, `too many channels (limit ${CHANNEL_LIMIT})`);
    channels.push({ name: chan, topic: "", createdBy: from });
    record.channels = channels;
    return true;
  }
  return false;
}

export function applySwarmThreads(record: SwarmRecord, rawThreads: unknown, by: string): void {
  if (isTerminal(record.status)) throw new SwarmServiceError(409, `the swarm is ${record.status}`);
  if (by !== "user" && by !== "parent") {
    const caller = record.members.find((m) => m.name === by);
    if (!caller || caller.role !== "coordinator") {
      throw new SwarmServiceError(403, "only the coordinator or user sets swarm threads");
    }
  }
  if (!Array.isArray(rawThreads)) throw new SwarmServiceError(400, "threads must be a list");
  try {
    record.threads = normalizeThreads(rawThreads, new Set(record.members.map((m) => m.name)));
  } catch (error) {
    if (error instanceof PlanError) throw new SwarmServiceError(400, error.message);
    throw error;
  }
}

export function applyChannelOp(record: SwarmRecord, input: ChannelOpInput, by: string): void {
  if (isTerminal(record.status)) throw new SwarmServiceError(409, `the swarm is ${record.status}`);
  const privilegedByHost = by === "user" || by === "parent";
  const caller = privilegedByHost ? null : record.members.find((m) => m.name === by) ?? null;
  if (!privilegedByHost && !caller) throw new SwarmServiceError(403, `unknown caller @${by}`);
  const isPrivileged = privilegedByHost || caller?.role === "coordinator";

  const op = typeof input.op === "string" ? input.op.trim().toLowerCase() : "";
  if (!(CHANNEL_OPS as readonly string[]).includes(op)) {
    throw new SwarmServiceError(400, "op must be create, archive, subscribe or unsubscribe");
  }
  let chan: string;
  try {
    chan = normalizeChannelName(input.channel, "channel");
  } catch (error) {
    throw new SwarmServiceError(400, (error as Error).message);
  }

  const channels = ensureChannels(record.channels);
  if (op === "create") {
    if (!isPrivileged) throw new SwarmServiceError(403, "only the coordinator or user may create channels");
    if (channels.some((c) => c.name === chan)) throw new SwarmServiceError(409, `channel #${chan} already exists`);
    if (channels.length >= CHANNEL_LIMIT) throw new SwarmServiceError(400, `too many channels (limit ${CHANNEL_LIMIT})`);
    const topic = typeof input.topic === "string" ? clip(input.topic.trim(), 200) : "";
    channels.push({ name: chan, topic, createdBy: privilegedByHost ? "user" : caller!.name });
    record.channels = channels;
    return;
  }
  if (op === "archive") {
    if (!isPrivileged) throw new SwarmServiceError(403, "only the coordinator or user may archive channels");
    if (chan === "main") throw new SwarmServiceError(400, 'cannot archive the "main" channel');
    const existing = channels.find((c) => c.name === chan);
    if (!existing) throw new SwarmServiceError(404, `channel #${chan} not found`);
    if (existing.archived) throw new SwarmServiceError(409, `channel #${chan} is already archived`);
    existing.archived = true;
    record.channels = channels;
    return;
  }

  const rawTarget = typeof input.member === "string" ? input.member.trim().replace(/^@/, "").toLowerCase() : "";
  const targetName = rawTarget || (caller ? caller.name : "");
  if (!targetName) throw new SwarmServiceError(400, "member is required for subscribe/unsubscribe");
  const target = record.members.find((m) => m.name === targetName);
  if (!target) throw new SwarmServiceError(404, `no member @${targetName}`);
  if (target.state === "killed") throw new SwarmServiceError(409, `@${target.name} is killed`);
  if (!isPrivileged) {
    const canSelf = target.name === caller!.name;
    const canHelper = caller!.role === "worker" && target.role === "worker" && target.addedBy === caller!.name;
    if (!canSelf && !canHelper) {
      throw new SwarmServiceError(403, "a worker may subscribe or unsubscribe only itself or helpers it added");
    }
  }

  const existing = channels.find((c) => c.name === chan);
  if (!existing) throw new SwarmServiceError(404, `channel #${chan} not found`);
  const current = target.channels?.length ? [...target.channels] : (target.role === "worker" ? ["main"] : ["*", "main"]);
  if (op === "subscribe") {
    if (existing.archived) throw new SwarmServiceError(409, `channel #${chan} is archived`);
    if (!current.includes(chan)) current.push(chan);
  } else {
    if (chan === "main") throw new SwarmServiceError(400, 'cannot unsubscribe from the "main" channel');
    const filtered = current.filter((c) => c !== chan);
    target.channels = filtered.length ? filtered : ["main"];
    record.channels = channels;
    return;
  }
  target.channels = current;
  record.channels = channels;
}

export function gradeVerification(
  contract: readonly string[],
  results: readonly CriterionResult[],
  verdict: "pass" | "fail",
): CriterionResult[] | undefined {
  if (!contract.length) return undefined;
  const byNumber = new Map(results.map((item) => [item.criterion, item]));
  const missing = contract.map((_, index) => index + 1).filter((num) => !byNumber.has(num));
  if (missing.length) throw new SwarmServiceError(400, `grade every acceptance criterion; missing: ${missing.join(", ")}`);
  const criteria = contract.map((_, index) => {
    const item = byNumber.get(index + 1)!;
    return { criterion: index + 1, met: item.met === true, evidence: clip(String(item.evidence ?? "").trim(), 600) };
  });
  const bare = criteria.filter((item) => !item.evidence).map((item) => item.criterion);
  if (bare.length) throw new SwarmServiceError(400, `say what you checked for criterion ${bare.join(", ")} (a file you read or a command you ran)`);
  const unmet = criteria.filter((item) => !item.met).map((item) => item.criterion);
  if (verdict === "pass" && unmet.length) throw new SwarmServiceError(400, `the verdict cannot be pass while criterion ${unmet.join(", ")} is not met`);
  return criteria;
}

export function stallNotice(reason: string): string {
  if (reason === "wall_clock") return "Swarm stalled: it reached its time limit. Resume it to continue.";
  if (reason === "coordinator_quota") return "Swarm stalled: the coordinator hit a quota or rate limit. Switch its model or resume to continue.";
  if (reason === "coordinator_error") return "Swarm stalled: the coordinator failed. Switch its model, inspect its error, or resume to continue.";
  return "Swarm stalled: nobody is working and the coordinator did not finish. Read the board, then resume or stop it.";
}
