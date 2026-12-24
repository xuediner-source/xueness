/**
 * The comfyui plugin's port in the host. The plugin's code (marketplace package) keeps the ComfyUI process, the queue
 * and the model files; the host only lends it what it already has: a bounded, tool-free request to a text model the
 * user configured, the list of those models, and its look at the hardware. Without real model calls (`text` absent)
 * the plugin still draws from prompts the user writes.
 */
import type { AgentProvider, Row } from "@xueness/agent";
import { createOptionalHttpPort, createOptionalSlot, optionalInstalled, type OptionalHttpPort, type PluginSwitchBus } from "@xueness/kernel";
import { auxiliaryModelAdmission, effectiveDefault, probeLocalHardware, requestAuxiliaryText, type ProfileStore } from "@xueness/plugin-providers";
import { hostModels } from "./model-catalog.ts";

type Selection = { providerId: string | null; model: string | null };
type TextModelRow = { providerId: string; model: string | null; name: string; source?: string };
interface ComfyuiPorts {
  text?(model: Selection | null, messages: Row[], maxOutputTokens: number): Promise<string | null>;
  textModels(): TextModelRow[];
  hardware(): ReturnType<typeof probeLocalHardware>;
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

export function createOptionalComfyui(o: OptionalComfyuiOptions): OptionalHttpPort {
  const shutdown = new AbortController();
  const ports: ComfyuiPorts = {
    textModels: () => textModels(o.profiles),
    hardware: () => probeLocalHardware({ diskPath: o.stateDir }),
    ...(o.resolveProvider ? { text: async (model, messages, maxOutputTokens) => {
      const provider = await o.resolveProvider!({ providerId: model?.providerId ?? null, model: model?.model ?? null, reasoningEffort: null }, "comfyui") as AgentProvider;
      return requestAuxiliaryText(provider, messages, shutdown.signal, { admission: auxiliaryModelAdmission(o.stateDir), maxOutputTokens, timeoutMs: 300_000, maxChars: 60_000 });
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
  return createOptionalHttpPort("comfyui", COMFYUI_ROUTES, () => slot.get(), { close: async () => { unsubscribe?.(); shutdown.abort(); await slot.close(); } });
}
