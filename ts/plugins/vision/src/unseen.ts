/**
 * Pictures the main model cannot see: screenshots, images other tools return
 * and the user's attachments stay in the conversation as `media:<id>`
 * references, with one line saying how to ask about them.
 */
import type { AgentExtension, ToolMediaRef } from "@xueness/agent";
import { INSPECT_IMAGE } from "./inspect.ts";

export const mediaReference = (sha256: string): string => `media:${sha256.slice(0, 12)}`;

export function unseenNote(refs: readonly Pick<ToolMediaRef, "sha256">[], from: "tool" | "user"): string {
  const paths = JSON.stringify(refs.map((ref) => mediaReference(ref.sha256)));
  const what = from === "user" ? `The user attached ${refs.length === 1 ? "an image" : `${refs.length} images`} that you` : "You";
  return `[${what} cannot see${from === "user" ? "" : refs.length === 1 ? " this image" : " these images"} yourself. To learn what ${refs.length === 1 ? "it shows" : "they show"}, call ${INSPECT_IMAGE} with {"paths":${paths},"question":"<what you need to know>"}.]`;
}

/** `ready`: the plugin is on and an image model is chosen. */
export function visionExtension(ready: () => boolean): AgentExtension {
  return {
    id: "vision",
    capabilities: ["vision.unseen_media"],
    unseenMedia(_context, refs) {
      const images = refs.filter((ref) => ref.mimeType.startsWith("image/"));
      return images.length && ready() ? unseenNote(images, "tool") : null;
    },
  };
}
