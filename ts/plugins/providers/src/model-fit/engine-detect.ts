/**
 * Which local engines this machine already has (`providers.local_deploy`): a file check on PATH and
 * the usual install folders (nothing is run), and one GET of `/v1/models` on each engine's own
 * default port on 127.0.0.1. Ports and hosts are fixed here; a request cannot choose them.
 */
import { existsSync } from "node:fs";
import { get } from "node:http";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { engineById } from "./catalog.ts";

export interface DetectedEngine { engine: string; name: string; port: number; installed: boolean; running: boolean; models: string[] }

interface Runtime { engine: string; binaries: string[]; folders: (home: string, env: NodeJS.ProcessEnv) => string[] }

const RUNTIMES: Runtime[] = [
  { engine: "llama_cpp", binaries: ["llama-server", "llama"], folders: (home) => ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin")] },
  { engine: "ollama", binaries: ["ollama"], folders: (_home, env) => [env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs", "Ollama") : "", "/usr/local/bin", "/opt/homebrew/bin", "/Applications/Ollama.app/Contents/Resources"] },
  { engine: "lm_studio", binaries: ["lms"], folders: (home) => [join(home, ".lmstudio", "bin"), join(home, ".cache", "lm-studio", "bin")] },
  { engine: "koboldcpp", binaries: ["koboldcpp", "koboldcpp-nocuda"], folders: () => [] },
  { engine: "jan", binaries: ["jan"], folders: (_home, env) => [env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs", "jan") : "", "/Applications/Jan.app/Contents/MacOS"] },
];

const MAX_BODY = 256 * 1024, MAX_MODELS = 64;

/** Model ids an OpenAI-compatible server lists; null when the answer is something else. */
export function parseModelList(text: string): string[] | null {
  try {
    const body = JSON.parse(text) as { data?: unknown };
    if (!Array.isArray(body?.data)) return null;
    return body.data.map((m) => (m as { id?: unknown })?.id).filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 300).slice(0, MAX_MODELS);
  } catch { return null; }
}

/** GET http://127.0.0.1:<port>/v1/models without a proxy and without following redirects. */
export function listModels(port: number, timeoutMs: number): Promise<string[] | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: string[] | null) => { if (!settled) { settled = true; clearTimeout(timer); request.destroy(); resolve(v); } };
    const timer = setTimeout(() => done(null), timeoutMs);
    const request = get({ host: "127.0.0.1", port, path: "/v1/models", headers: { Accept: "application/json" }, agent: false }, (response) => {
      // llama-server answers 503 while it downloads or loads the model: it is there, with nothing to use yet.
      if (response.statusCode !== 200) { response.resume(); done(response.statusCode === 503 ? [] : null); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) done(null); else chunks.push(c); });
      response.on("end", () => done(parseModelList(Buffer.concat(chunks).toString("utf8"))));
      response.on("error", () => done(null));
    });
    request.on("error", () => done(null));
  });
}

function find(r: Runtime, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | null {
  const names = process.platform === "win32" ? r.binaries.map((b) => `${b}.exe`) : r.binaries;
  const folders = [...(env.PATH ?? env.Path ?? "").split(delimiter), ...r.folders(homedir(), env)].filter(Boolean);
  return folders.flatMap((folder) => names.map((name) => join(folder.replace(/^"|"$/g, ""), name))).find((path) => { try { return exists(path); } catch { return false; } }) ?? null;
}
const installed = (r: Runtime, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): boolean => find(r, env, exists) !== null;
/** Where an engine's program lies on this machine; null when it is not here. */
export const locateEngine = (engine: string, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | null => { const row = RUNTIMES.find((item) => item.engine === engine); return row ? find(row, env, exists) : null; };

export interface DetectOptions { env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean; list?: (port: number, timeoutMs: number) => Promise<string[] | null>; timeoutMs?: number }

export async function detectEngines(o: DetectOptions = {}): Promise<DetectedEngine[]> {
  const env = o.env ?? process.env, exists = o.exists ?? existsSync, list = o.list ?? listModels;
  return Promise.all(RUNTIMES.map(async (r): Promise<DetectedEngine> => {
    const engine = engineById(r.engine)!, port = engine.port!;
    const models = await list(port, o.timeoutMs ?? 1200);
    return { engine: r.engine, name: engine.name, port, installed: installed(r, env, exists), running: models !== null, models: models ?? [] };
  }));
}
