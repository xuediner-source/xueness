/** State-bound shell configuration; saving never executes initialization code. */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDict } from "@xueness/contracts";
import { writeFileAtomic } from "@xueness/engine-tools";
import { guardedRead, settingsText } from "@xueness/sessions";
import { shellConfig, type ShellConfig } from "./index.ts";

const SETTINGS_FILE = "shell-config.json";
function settingsPath(stateDir: string): string {
  const path = join(stateDir, SETTINGS_FILE);
  try { if (!lstatSync(path).isFile()) throw new TypeError("shell config must be a regular file"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return path;
}

/** The stored settings, or the defaults. A field of another version of the app is left out instead of refusing the file. */
export function loadShellConfig(stateDir: string): ShellConfig {
  const path = settingsPath(stateDir), defaults = shellConfig(undefined);
  return guardedRead(stateDir, SETTINGS_FILE, () => {
    let raw: Buffer;
    try { raw = readFileSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults; throw error; }
    const value: unknown = JSON.parse(settingsText(raw));
    if (!isDict(value)) throw new TypeError("shell config must be an object");
    return shellConfig(Object.fromEntries(Object.entries(value).filter(([key]) => Object.hasOwn(defaults, key))));
  });
}

export function createShellSettingsApi(options: { stateDir: string; enabled(id: string): boolean }) {
  const owns = (_method: string, parts: readonly string[]) => parts.length === 3 && parts[0] === "api" && parts[1] === "shell" && parts[2] === "settings";
  return {
    owns, routes: ["GET /api/shell/settings", "POST /api/shell/settings"],
    async dispatch(method: string, parts: readonly string[], _query: unknown, data: unknown): Promise<[number, unknown] | null> {
      if (!owns(method, parts)) return null;
      if (!options.enabled("shell")) return [403, { error: "plugin disabled: shell" }];
      if (method !== "GET" && method !== "POST") return [405, { error: "method not allowed" }];
      try {
        if (method === "GET") return [200, { settings: loadShellConfig(options.stateDir) }];
        if (!isDict(data)) return [400, { error: "settings must be an object" }];
        const settings = shellConfig({ ...loadShellConfig(options.stateDir), ...data });
        await writeFileAtomic(settingsPath(options.stateDir), Buffer.from(JSON.stringify(settings, null, 2) + "\n"), { mode: 0o600 });
        return [200, { settings }];
      } catch (error) {
        if (error instanceof TypeError || error instanceof SyntaxError) return [400, { error: error.message }];
        throw error;
      }
    },
  };
}
