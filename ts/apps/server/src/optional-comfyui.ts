/**
 * The comfyui plugin's port in the host. The plugin's code (marketplace package) keeps the ComfyUI process, the queue
 * and the model files; the host only lends it what it already has: a bounded, tool-free request to a text model the
 * user configured, the list of those models, and its look at the hardware. Without real model calls (`text` absent)
 * the plugin still draws from prompts the user writes.
 *
 * `local` lets the two share one graphics card: a text model on this computer is opened when it is asked and lets go of
 * the card's memory before anything is drawn.
 *
 * A caller that wants to look on hands over a `watch`: it hears the model's thinking and its answer piece by piece, and
 * its signal ends the request at the provider. `streams` tells the plugin that this host does so.
 */
import type { AgentProvider, Row } from "@xueness/agent";
import { createOptionalHttpPort, createOptionalSlot, optionalInstalled, type OptionalHttpPort, type PluginSwitchBus } from "@xueness/kernel";
import { isDict } from "@xueness/contracts";
import { auxiliaryModelAdmission, cloneHandoffProvider, createLocalRoom, effectiveDefault, probeLocalHardware, requestAuxiliaryText, runWithModelAdmission, type LocalRoom, type ProfileStore } from "@xueness/plugin-providers";
import { hostModels } from "./model-catalog.ts";

type Selection = { providerId: string | null; model: string | null };
type TextModelRow = { providerId: string; model: string | null; name: string; source?: string };
/** Told what the model thinks and writes while it does, and able to stop it. */
interface Watch { signal: AbortSignal; onThinking(piece: string): void; onText(piece: string): void }
interface ComfyuiPorts {
  text?(model: Selection | null, messages: Row[], maxOutputTokens: number, watch?: Watch): Promise<string | null>;
  streams: true;
  textModels(): TextModelRow[];
  hardware(): ReturnType<typeof probeLocalHardware>;
  local: Omit<LocalRoom, "close">;
}
type ComfyuiModule = {
  createComfyui(options: ComfyuiPorts & { stateDir: string; enabled(): boolean; installed(): boolean; env: NodeJS.ProcessEnv }): { http: OptionalHttpPort; close(): Promise<void> };
};

/** Families of the package's routes; the package owns everything under /api/comfyui. */
const COMFYUI_ROUTES = [
  "GET /api/comfyui/status", "GET /api/comfyui/live", "POST /api/comfyui/settings", "GET /api/comfyui/installations", "POST /api/comfyui/engine/:action", "GET /api/comfyui/engine/offer",
  "GET /api/comfyui/models", "POST /api/comfyui/models/lookup", "POST /api/comfyui/downloads", "POST /api/comfyui/downloads/:id/cancel", "DELETE /api/comfyui/downloads/:id",
  "GET /api/comfyui/templates", "POST /api/comfyui/templates/open", "POST /api/comfyui/packs/:action", "GET /api/comfyui/nodes",
  "POST /api/comfyui/plan", "POST /api/comfyui/edit", "POST /api/comfyui/repair", "POST /api/comfyui/preview", "POST /api/comfyui/open",
  "GET /api/comfyui/jobs", "POST /api/comfyui/jobs", "GET /api/comfyui/jobs/:id", "DELETE /api/comfyui/jobs/:id", "POST /api/comfyui/jobs/:id/:action", "GET /api/comfyui/jobs/:id/preview",
  "GET /api/comfyui/jobs/:id/outputs/:index", "POST /api/comfyui/jobs/:id/outputs/:index/use", "POST /api/comfyui/uploads", "GET /api/comfyui/input",
] as const;

export interface OptionalComfyuiOptions {
  stateDir: string;
  enabled(id: string): boolean;
  env: NodeJS.ProcessEnv;
  switchBus?: PluginSwitchBus;
  profiles: ProfileStore;
  /** Present only where real model calls are allowed. */
  resolveProvider?(selection: Selection & { reasoningEffort: string | null }, sid: string): unknown;
}

/** The default model first: it is the one used until the user picks another. */
function textModels(profiles: ProfileStore): TextModelRow[] {
  const rows = hostModels(profiles).map(({ providerId, model, name, source }): TextModelRow => ({ providerId, model, name: name ?? providerId, ...(source ? { source } : {}) }));
  const chosen = effectiveDefault(profiles), at = rows.findIndex((row) => row.providerId === chosen.providerId && (chosen.model == null || row.model === chosen.model));
  return at > 0 ? [rows[at]!, ...rows.slice(0, at), ...rows.slice(at + 1)] : rows;
}

const TIMEOUT_MS = 300_000, MOST_CHARS = 60_000;
/** The same bounded request as `requestAuxiliaryText`, with somebody looking on. Null for anything but a finished answer. */
async function watchedText(provider: AgentProvider, messages: Row[], stateDir: string, maxOutputTokens: number, shutdown: AbortSignal, watch: Watch): Promise<string | null> {
  const window = provider.contextWindow && Number.isInteger(provider.contextWindow) && provider.contextWindow > 0 ? Math.floor(provider.contextWindow / 2) : maxOutputTokens;
  const client = cloneHandoffProvider(provider, Math.max(128, Math.min(maxOutputTokens, provider.maxOutputTokens || maxOutputTokens, window)));
  client.requestDeadline = performance.now() / 1000 + TIMEOUT_MS / 1000;
  let text = "";
  const onDelta = (piece: unknown): void => { if (typeof piece !== "string" || !piece) return; text += piece; if (text.length > MOST_CHARS) throw new Error("auxiliary output exceeds bound"); watch.onText(piece); };
  const onReasoningDelta = (piece: unknown): void => { if (typeof piece === "string" && piece) watch.onThinking(piece); };
  const call = { signal: AbortSignal.any([shutdown, watch.signal, AbortSignal.timeout(TIMEOUT_MS)]), omitEmptyTools: true };
  const answer = await runWithModelAdmission(auxiliaryModelAdmission(stateDir), provider, call.signal, async () => client.stream ? await client.stream(messages, [], { onDelta, onReasoningDelta }, call) : await client.complete(messages, [], call));
  if (!isDict(answer) || Array.isArray(answer.tool_calls) && answer.tool_calls.length || answer._finish_reason != null && answer._finish_reason !== "stop") return null;
  const whole = typeof answer.content === "string" && answer.content.trim() ? answer.content : text;
  // A model that does not stream says everything at the end.
  if (!text && whole) watch.onText(whole);
  return whole && whole.length <= MOST_CHARS ? whole : null;
}

export function createOptionalComfyui(o: OptionalComfyuiOptions): OptionalHttpPort {
  const shutdown = new AbortController(), local = createLocalRoom({ profiles: o.profiles, env: o.env });
  const ports: ComfyuiPorts = {
    local,
    textModels: () => textModels(o.profiles),
    hardware: () => probeLocalHardware({ diskPath: o.stateDir }),
    streams: true,
    ...(o.resolveProvider ? { text: async (model, messages, maxOutputTokens, watch) => {
      const provider = await o.resolveProvider!({ providerId: model?.providerId ?? null, model: model?.model ?? null, reasoningEffort: null }, "comfyui") as AgentProvider;
      if (watch) return watchedText(provider, messages, o.stateDir, maxOutputTokens, shutdown.signal, watch);
      return requestAuxiliaryText(provider, messages, shutdown.signal, { admission: auxiliaryModelAdmission(o.stateDir), maxOutputTokens, timeoutMs: TIMEOUT_MS, maxChars: MOST_CHARS });
    } } : {}),
  };
  const slot = createOptionalSlot<ComfyuiModule, ReturnType<ComfyuiModule["createComfyui"]>>(o, "comfyui", (mod) => mod.createComfyui({
    ...ports, stateDir: o.stateDir, enabled: () => o.enabled("comfyui"), installed: () => optionalInstalled(o.stateDir, "comfyui"), env: o.env,
  }), { ...(o.switchBus ? { switchBus: o.switchBus } : {}), onError: () => undefined });
  // The agent tools share the package's studio. Opening the slot as soon as the plugin is on means that turning it off
  // always finds something to close, even when only a chat used it. Opening starts no process and no request.
  const open = (): void => { try { slot.get(); } catch { /* a damaged package reports itself when it is used */ } };
  const unsubscribe = o.switchBus?.subscribe(open);
  setImmediate(open);
  return createOptionalHttpPort("comfyui", COMFYUI_ROUTES, () => slot.get(), { close: async () => { unsubscribe?.(); shutdown.abort(); await slot.close(); local.close(); } });
}
