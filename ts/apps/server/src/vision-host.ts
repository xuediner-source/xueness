/**
 * Binds the vision plugin's ports to the host: the chosen model from any saved
 * or plugin-supplied profile, the bounded image request under the model
 * admission governor, and the running session's read rules.
 */
import type { AgentProvider } from "@xueness/agent";
import { admissionWithScope, ProfileStore, providerAdmissionForState, requestImageAnswer, resolveSavedProvider } from "@xueness/plugin-providers";
import { endpointProvider, explained } from "./own-endpoint.ts";
import { INSPECT_IMAGE, safeVisionSettings, visionDirectory, visionTarget, type VisionPorts, type VisionSelection, type VisionTarget } from "@xueness/plugin-vision";

export type VisionResolver = (selection: VisionSelection) => AgentProvider;
/** The running session's read rules, filled in when its permissions exist; nothing is readable before that. */
export interface VisionBinding { canRead: ((display: string) => boolean) | null }

export function visionReady(stateDir: string): boolean {
  return visionTarget(safeVisionSettings(stateDir)) !== null;
}

/** Looking at a picture is part of planning; sending it still asks unless the user switched that off. */
export const visionPlanTools: readonly string[] = [INSPECT_IMAGE];

/** Allow rules for a run: the user switched the confirmation before a send off. */
export function visionAllowRules(stateDir: string): string[] {
  const settings = safeVisionSettings(stateDir);
  return visionTarget(settings) && !settings.confirmBeforeSending ? [INSPECT_IMAGE] : [];
}

/** The adapter for the user's choice: their own endpoint with its stored key, or a model Xueness knows. */
function resolver(stateDir: string, resolveProvider?: VisionResolver): (target: VisionTarget) => AgentProvider {
  return (target) => target.kind === "endpoint" ? endpointProvider(visionDirectory(stateDir), target, ["image"]) : resolveProvider?.(target) ?? resolveSavedProvider(new ProfileStore(stateDir), { providerId: target.providerId, model: target.model }) as unknown as AgentProvider;
}

/** The settings page's test: one built-in picture, a short answer, a short wait. */
export function visionTester(stateDir: string, resolveProvider?: VisionResolver) {
  const resolve = resolver(stateDir, resolveProvider);
  return (target: VisionTarget, question: string, image: string): Promise<{ text: string }> =>
    explained(() => requestImageAnswer(resolve(target), { system: "Look at the picture and answer the question briefly.", question, images: [{ mimeType: "image/png", data: image, placeholder: "test.png" }], maxOutputTokens: 1024, timeoutMs: 60_000 }));
}

export function visionPorts(options: { stateDir: string; binding: VisionBinding; resolveProvider?: VisionResolver }): VisionPorts {
  const resolve = resolver(options.stateDir, options.resolveProvider);
  return {
    stateDir: options.stateDir,
    settings: () => safeVisionSettings(options.stateDir),
    target(target) {
      if (target.kind === "endpoint") return { model: target.model, host: new URL(target.baseUrl).host };
      let host = "";
      let model = target.model ?? target.providerId;
      try {
        const provider = resolve(target);
        if (provider.model) model = provider.model;
        if (provider.base) host = new URL(provider.base).host;
      } catch { /* The send itself reports a missing profile. */ }
      return { model, host };
    },
    ask(target, request) {
      const shared = providerAdmissionForState(options.stateDir);
      return explained(() => requestImageAnswer(resolve(target), request, shared ? admissionWithScope(shared, { foreground: true }) : undefined));
    },
    canRead: (display) => options.binding.canRead?.(display) === true,
  };
}
