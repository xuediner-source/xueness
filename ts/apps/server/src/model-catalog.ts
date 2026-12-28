/**
 * The one list of models this host can run: saved profiles plus those a plugin
 * supplies (Magpie, Colab). The swarm, dynamic workflows and the sub-agent
 * model ceiling all read it, so a plugin's model is choosable everywhere a
 * saved one is. Models that do not chat (decisions, transcription) are none of them.
 */
import type { SwarmModelOption } from "@xueness/plugin-swarm";
import { chatProfiles, type ProfileStore } from "@xueness/plugin-providers";

type Row = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/** `saved`, or the plugin that supplies the profile (`magpie`, `colab`). */
const sourceOf = (record: Row): string => (record.source === "subscription" ? text(record.subscriptionId) ?? "plugin" : "saved");
/** A magpie routing group picks a member per request, so it keeps going when one account runs out. */
const isGroup = (model: string | null): boolean => model !== null && /^(?:group|auto)\//u.test(model);

export function hostModels(store: ProfileStore): SwarmModelOption[] {
  return chatProfiles(store.listAll()).flatMap((record): SwarmModelOption[] => {
    const providerId = String(record.id), source = sourceOf(record), label = text(record.name) ?? providerId;
    const model = text(record.model);
    // A plugin's profile is one model and already named after it.
    if (source !== "saved") return [{ providerId, model, name: label, source, ...(isGroup(model) ? { group: true } : {}) }];
    const listed = Array.isArray(record.models) ? record.models.filter((item): item is string => text(item) !== null) : [];
    if (listed.length > 0) return listed.map((item) => ({ providerId, model: item, name: `${label} · ${item}`, source }));
    return [{ providerId, model, name: model ? `${label} · ${model}` : label, source }];
  });
}

/** Every configured model id, for the sub-agent ceiling; empty when only the environment configures one. */
export function configuredModelIds(store: ProfileStore): string[] {
  return [...new Set(chatProfiles(store.listAll()).map((record) => text(record.model)?.trim() ?? "").filter(Boolean))];
}
