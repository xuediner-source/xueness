/**
 * The ensemble plugin's core half for conversations: the tools with which a bot keeps its memory, skills and routines. The
 * code is the downloaded package; this registers them under the gates the manifest pins, and only in a bot's conversation,
 * so that no other conversation carries or finds them.
 */
import { hasUnrestrictedWorkspaceAccess } from "@xueness/engine-tools";
import { definePlugin, optionalAgentTools, type BundledPlugin } from "@xueness/kernel";
import manifest from "../../../plugins/ensemble/manifest.json" with { type: "json" };

/** The bot a conversation belongs to, by the tag it was started with. */
export function botOf(session: Record<string, unknown> | null | undefined): string | null {
  const refs = session?.plugin_refs;
  return refs !== null && typeof refs === "object" && typeof (refs as Record<string, unknown>).ensemble === "string" ? (refs as { ensemble: string }).ensemble : null;
}
export function createEnsembleTools(options: { stateDir: string; enabled(id: string): boolean; session: Record<string, unknown> | null; env?: NodeJS.ProcessEnv }): BundledPlugin {
  return { manifest, plugin: definePlugin({ name: "ensemble", apply(ctx) {
    if (!botOf(options.session)) return;
    for (const tool of optionalAgentTools({ stateDir: options.stateDir, id: "ensemble", manifest, enabled: options.enabled, env: options.env ?? process.env, unrestricted: hasUnrestrictedWorkspaceAccess })) ctx.tool(tool);
  } }) };
}

/** Manifest holder for the static tool catalog; it offers no tools because nothing is ever enabled for it. */
export const ensemble = createEnsembleTools({ stateDir: ".", enabled: () => false, session: null });
