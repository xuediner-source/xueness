/**
 * The colab plugin's core half. Its code (Google Colab runtimes, kernel execution, file transfer, model
 * deployments) is a downloaded, pinned package from the marketplace, so `plugins/colab` holds only descriptors;
 * this registers the agent tools the package offers, under the gate and flags that manifest pins, only while the
 * package is enabled and installed.
 */
import { definePlugin, optionalAgentTools, type BundledPlugin } from "@xueness/kernel";
import manifest from "../../../plugins/colab/manifest.json" with { type: "json" };

export function createColabTools(options: { stateDir: string; enabled(id: string): boolean; env?: NodeJS.ProcessEnv }): BundledPlugin {
  return { manifest, plugin: definePlugin({ name: "colab", apply(ctx) {
    for (const tool of optionalAgentTools({ stateDir: options.stateDir, id: "colab", manifest, enabled: options.enabled, env: options.env ?? process.env })) ctx.tool(tool);
  } }) };
}

/** Manifest holder for the static tool catalog; it offers no tools because nothing is ever enabled for it. */
export const colab = createColabTools({ stateDir: ".", enabled: () => false });
