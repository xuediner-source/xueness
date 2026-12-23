/** One tool-free text request with a conversation's own model, for things the user asks for beside the conversation (a commit message, a clearer prompt). */
import type { AgentProvider, Row } from "@xueness/agent";
import { auxiliaryModelAdmission, requestAuxiliaryText } from "@xueness/plugin-providers";

export interface AuxTextOptions { stateDir: string; allowReal: boolean; resolveProvider(selection: { providerId: string | null; model: string | null; reasoningEffort: string | null }, sid: string): unknown }
export type AuxText = (selection: Record<string, unknown>, sid: string, prompt: Row[], maxOutputTokens: number) => Promise<string | null>;

/** Undefined where the host makes no real model calls, so callers can say so instead of failing. */
export function createAuxText(options: AuxTextOptions): AuxText | undefined {
  if (!options.allowReal) return undefined;
  const text = (value: unknown): string | null => typeof value === "string" && value ? value : null;
  return async (selection, sid, prompt, maxOutputTokens) => {
    const provider = await options.resolveProvider({ providerId: text(selection.provider_id ?? selection.providerId), model: text(selection.model), reasoningEffort: null }, sid) as AgentProvider;
    return requestAuxiliaryText(provider, prompt, new AbortController().signal, { admission: auxiliaryModelAdmission(options.stateDir), maxOutputTokens, timeoutMs: 120_000, maxChars: 20_000 });
  };
}