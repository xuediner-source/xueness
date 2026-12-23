/**
 * Image reading for models without image input (owner request, 2026-12-23).
 *
 * The user chooses an image-capable model; the main model then asks it about
 * workspace images, screenshots and attachments with `inspect_image` and works
 * with the answer as text. The prompts and the large-image handling come from
 * luma-mcp (see prompt.ts and NOTICE.md); the model is any profile Xueness
 * already knows, so there is no second place for addresses and keys.
 */
import { definePlugin, type BundledPlugin } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };
import { createInspectTool, type VisionPorts } from "./inspect.ts";
import { DEFAULT_VISION_SETTINGS } from "./settings.ts";

export * from "./settings.ts";
export * from "./prompt.ts";
export * from "./inspect.ts";
export * from "./unseen.ts";
export * from "./http.ts";

const UNBOUND: VisionPorts = {
  stateDir: ".", settings: () => ({ ...DEFAULT_VISION_SETTINGS }), target: () => ({ model: "", host: "" }), canRead: () => false,
  ask: () => Promise.reject(new Error("no image model is bound")),
};

export function createVision(ports: VisionPorts = UNBOUND): BundledPlugin {
  return { manifest, plugin: definePlugin({ name: "vision", apply(ctx) { ctx.tool(createInspectTool(ports)); } }) };
}

export const vision = createVision();
