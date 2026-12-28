/**
 * Reads the small settings files once when the service starts. Each owner repairs its own damaged file while reading
 * (`guardedRead`), so this makes sure that it happened, and was noted, before the page asks. Models, connectors and hooks
 * stay where they are when nothing can be made of them; without a word they would just be missing from their lists.
 */
import { join } from "node:path";
import { Automations, OffPeakQueue } from "@xueness/plugin-automation";
import { readBrowserPolicy } from "@xueness/plugin-browser";
import { switchesInForce } from "@xueness/plugin-extensions";
import { oceanStoreFor } from "@xueness/plugin-memory";
import { getSettings as networkSettings } from "@xueness/plugin-network";
import { loadSettings, type ProfileStore } from "@xueness/plugin-providers";
import { readRuntimeConfigUserPatch } from "@xueness/plugin-settings";
import { loadShellConfig } from "@xueness/plugin-shell";
import { readSwarmSettings } from "@xueness/plugin-swarm";
import { readJudgeSettings } from "@xueness/plugin-tool_judge";
import { readVisionSettings } from "@xueness/plugin-vision";
import { readVoiceSettings } from "@xueness/plugin-voice";
import { jsonEntries, noteUnreadable, readJsonObject } from "@xueness/sessions";

/** Kinds of `<state>/resources` a person sets up by hand and would miss. */
const WATCHED = ["mcp", "hooks", "subagents", "commands"] as const;

export function checkStateFiles(stateDir: string, profiles: ProfileStore): void {
  const owners: (() => unknown)[] = [
    () => switchesInForce(stateDir), () => loadSettings(stateDir), () => readRuntimeConfigUserPatch(stateDir), () => loadShellConfig(stateDir),
    () => readBrowserPolicy(stateDir), () => readSwarmSettings(stateDir), () => readJudgeSettings(stateDir), () => readVisionSettings(stateDir), () => readVoiceSettings(stateDir),
    () => networkSettings(stateDir, process.env),
    () => new Automations(stateDir).list(), () => new OffPeakQueue(stateDir).overview(), () => oceanStoreFor(stateDir).read(),
    () => { for (const name of jsonEntries(join(stateDir, "providers"))) if (profiles.read(name.slice(0, -5)) === null) noteUnreadable(stateDir, `providers/${name}`); },
    ...WATCHED.map((kind) => () => {
      const directory = join(stateDir, "resources", kind);
      for (const name of jsonEntries(directory)) if (readJsonObject(join(directory, name)) === null) noteUnreadable(stateDir, `resources/${kind}/${name}`);
    }),
  ];
  // An owner that still cannot read its file says so itself when it is used.
  for (const read of owners) try { read(); } catch { /* see above */ }
}
