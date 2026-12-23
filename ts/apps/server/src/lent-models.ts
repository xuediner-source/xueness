/**
 * Plugin models in a detached workflow worker.
 *
 * Magpie and Colab models live behind a process or tunnel this server owns. A
 * worker that loaded those plugins itself would start a second gateway, or take
 * over the one SSH connection a Colab runtime allows. So the server lends them:
 * before the worker starts it brings the gateway up and passes the loopback
 * address and model of just the profiles the plan uses (no keys), and the
 * worker calls them as plain OpenAI-compatible endpoints.
 */
import { isLoopbackLiteral, OpenAICompatible, REASONING_EFFORTS, type ChatProvider, type ProviderCallOptions, type StreamObservers } from "@xueness/providers";
import { PyValueError } from "@xueness/contracts";
import { effectiveDefault, ProfileStore, type ExternalProfiles } from "@xueness/plugin-providers";

type Row = Record<string, unknown>;
export const LENT_MODELS_ENV = "XUENESS_LENT_MODELS";
/** What crosses to the worker; everything else about a record stays here. */
const FIELDS = ["id", "name", "baseUrl", "model", "subscriptionId", "contextWindow", "maxOutputTokens", "capabilities", "reasoningLevels"] as const;
const OUTPUT_CAP = 32_768;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback);

function loopbackHttp(value: unknown): value is string {
  try { const url = new URL(String(value)); return url.protocol === "http:" && isLoopbackLiteral(url.hostname.replace(/^\[|\]$/gu, "")); } catch { return false; }
}

/** Ids of the plugin-supplied profiles a plan's agent nodes use, the default model included. */
export function plannedPluginModels(profiles: ProfileStore, plan: unknown): string[] {
  const nodes = isRow(plan) && Array.isArray(plan.nodes) ? plan.nodes.filter(isRow) : [];
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "agent") continue;
    const named = typeof node.provider_id === "string" && node.provider_id ? node.provider_id : null;
    const id = named ?? (node.model ? null : effectiveDefault(profiles).providerId);
    if (typeof id === "string" && id && profiles.read(id) === null && profiles.external?.record(id)) ids.add(id);
  }
  return [...ids];
}

/** Bring each profile's endpoint up and describe it for the worker. Read after `prepare`: a gateway can move ports. */
export async function lendModels(external: ExternalProfiles, ids: readonly string[]): Promise<string> {
  const lent: Row[] = [];
  for (const id of ids) {
    const record = external.record(id);
    if (record === null) throw new Error(`model profile is no longer available: ${id}`);
    await external.prepare?.(record);
    const current = external.record(id) ?? record;
    if (!loopbackHttp(current.baseUrl)) throw new Error(`model profile has no local endpoint: ${id}`);
    lent.push(Object.fromEntries(FIELDS.filter((field) => current[field] !== undefined).map((field) => [field, current[field]])));
  }
  return JSON.stringify(lent);
}

/** One lent model. Each request is a fresh client, as the plugins' own adapters do. */
class LentProvider implements ChatProvider {
  readonly hostAdapter = true;
  readonly protocol = "openai";
  readonly runtimeProfile = "standard";
  readonly toolCalling = "native";
  readonly model: string;
  readonly capabilities: ReadonlySet<string>;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  requestDeadline: number | null = null;
  private readonly base: string;
  private readonly key: string;
  private readonly reasoningEffort: string | null;

  constructor(record: Row, model: string, reasoningEffort: string | null) {
    this.base = String(record.baseUrl);
    // magpie takes any key on this computer and counts the calls under the name after "magpie-".
    this.key = record.subscriptionId === "magpie" ? "magpie-xueness" : "";
    this.model = model;
    this.reasoningEffort = reasoningEffort;
    this.capabilities = new Set(Array.isArray(record.capabilities) ? record.capabilities.filter((item): item is string => typeof item === "string") : []);
    this.contextWindow = count(record.contextWindow, 32_768);
    this.maxOutputTokens = Math.min(OUTPUT_CAP, count(record.maxOutputTokens, OUTPUT_CAP));
  }

  private client(options: ProviderCallOptions): OpenAICompatible {
    const asked = options.maxOutputTokens;
    const cap = typeof asked === "number" && Number.isInteger(asked) && asked >= 128 ? Math.min(asked, OUTPUT_CAP) : this.maxOutputTokens < OUTPUT_CAP ? this.maxOutputTokens : null;
    const client = new OpenAICompatible({ base: this.base, model: this.model, key: this.key, allowLoopbackHttp: true, allowEmptyKey: true, runtimeProfile: "standard", toolCalling: "native",
      maxOutputTokens: cap, capabilities: this.capabilities, reasoningEffort: options.reasoningEffort !== undefined ? options.reasoningEffort : this.reasoningEffort });
    client.requestDeadline = this.requestDeadline;
    return client;
  }

  complete(messages: Row[], tools: Row[], options: ProviderCallOptions = {}): Promise<Row> {
    const call = tools.length === 0 ? { ...options, omitEmptyTools: true } : options;
    return this.client(call).complete(messages, tools, call);
  }

  stream(messages: Row[], tools: Row[], observers: StreamObservers = {}, options: ProviderCallOptions = {}): Promise<Row> {
    const call = tools.length === 0 ? { ...options, omitEmptyTools: true } : options;
    return this.client(call).stream(messages, tools, observers, call);
  }
}

/** The worker's side: a profile store that also knows the models it was lent. */
export function storeWithLentModels(stateDir: string, raw: string | undefined): ProfileStore {
  const store = new ProfileStore(stateDir);
  let rows: Row[] = [];
  try { const value: unknown = JSON.parse(raw ?? "[]"); rows = Array.isArray(value) ? value.filter(isRow) : []; } catch { /* nothing lent */ }
  const records = new Map(rows.filter((row) => typeof row.id === "string" && typeof row.model === "string" && loopbackHttp(row.baseUrl))
    .map((row) => [String(row.id), { ...row, source: "subscription" } as Row]));
  if (records.size === 0) return store;
  store.external = {
    list: () => [...records.values()],
    record: (id) => records.get(id) ?? null,
    supplier: () => null,
    resolve: (record, selection) => {
      const effort = selection.reasoningEffort ?? null;
      if (effort !== null && !REASONING_EFFORTS.has(effort)) throw new PyValueError("invalid reasoning effort");
      return new LentProvider(record, selection.model || String(record.model), effort);
    },
  };
  return store;
}
