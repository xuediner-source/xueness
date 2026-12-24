/**
 * The comfyui plugin's core half for conversations. Its code is a downloaded, pinned package from the marketplace, so
 * `plugins/comfyui` holds only descriptors; this registers the agent tools the package offers, under the gate and
 * flags that manifest pins, only while the package is enabled and installed. The package keeps one studio per state
 * directory, so a tool and the panel (optional-integrations.ts) work on the same queue and history.
 */
import { hasUnrestrictedWorkspaceAccess } from "@xueness/engine-tools";
import { definePlugin, optionalAgentTools, type BundledPlugin } from "@xueness/kernel";
import manifest from "../../../plugins/comfyui/manifest.json" with { type: "json" };

export function createComfyuiTools(options: { stateDir: string; enabled(id: string): boolean; env?: NodeJS.ProcessEnv }): BundledPlugin {
  return { manifest, plugin: definePlugin({ name: "comfyui", apply(ctx) {
    for (const tool of optionalAgentTools({ stateDir: options.stateDir, id: "comfyui", manifest, enabled: options.enabled, env: options.env ?? process.env, unrestricted: hasUnrestrictedWorkspaceAccess })) ctx.tool(tool);
  } }) };
}

/** Manifest holder for the static tool catalog; it offers no tools because nothing is ever enabled for it. */
export const comfyui = createComfyuiTools({ stateDir: ".", enabled: () => false });
