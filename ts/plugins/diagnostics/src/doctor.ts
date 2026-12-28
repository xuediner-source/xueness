/** Read-only health report. The CLI stays on Python until the TS CLI round. */
import { closeSync, readdirSync, readFileSync, statfsSync, statSync, unlinkSync } from "node:fs";
import { arch, platform } from "node:os";
import { join, resolve } from "node:path";
import { isDict } from "@xueness/contracts";
import { isLink, mkstemp, writeAll } from "@xueness/sessions";
import pkg from "../package.json" with { type: "json" };
import type { CatalogRow } from "./report.ts";

const SYSTEM: Record<string, string> = { win32: "Windows", linux: "Linux", darwin: "Darwin" };
const PACKAGE_VERSION = typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0";

export interface DoctorOptions {
  stateDir: string;
  workspace?: string;
  catalog?: () => readonly CatalogRow[];
  ping?: () => Promise<{ ok: boolean; error?: string; models?: number | null }> | { ok: boolean; error?: string; models?: number | null };
  env?: NodeJS.ProcessEnv;
  version?: string;
}

function readSavedProviders(stateDir: string): { profiles: Array<{ id: string; model: string | null; protocol: string }>; defaultSelection: Record<string, unknown> | null } {
  const dir = join(resolve(stateDir), "providers");
  const profiles: Array<{ id: string; model: string | null; protocol: string }> = [];
  let defaultSelection: Record<string, unknown> | null = null;
  if (isLink(stateDir) || isLink(dir)) return { profiles, defaultSelection };
  let names: string[];
  try { names = readdirSync(dir); } catch { return { profiles, defaultSelection }; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    if (isLink(path)) continue;
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size > 256 * 1024) continue;
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (!isDict(parsed)) continue;
      if (name === "default.json") {
        defaultSelection = {
          providerId: typeof parsed.providerId === "string" ? parsed.providerId : null,
          model: typeof parsed.model === "string" ? parsed.model : null,
        };
        continue;
      }
      const id = typeof parsed.id === "string" && parsed.id ? parsed.id : name.slice(0, -5);
      const model = typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null;
      const protocol = typeof parsed.protocol === "string" && /^[a-z][a-z0-9-]{0,31}$/u.test(parsed.protocol) ? parsed.protocol : "openai";
      if (model) profiles.push({ id, model, protocol });
    } catch { /* skip unreadable profile */ }
  }
  return { profiles, defaultSelection };
}

function probe(directory: string): { path: string; exists: boolean; writable: boolean; symlink: boolean; freeBytes: number | null } {
  const path = resolve(directory);
  const result = { path, exists: false, writable: false, symlink: false, freeBytes: null as number | null };
  if (isLink(path)) { result.symlink = true; return result; }
  try { result.exists = statSync(path).isDirectory(); } catch { return result; }
  if (!result.exists) return result;
  try {
    const disk = statfsSync(path);
    result.freeBytes = Number(disk.bavail) * Number(disk.bsize);
  } catch { /* free space is optional */ }
  let temporary: { fd: number; path: string } | null = null;
  try {
    temporary = mkstemp(path, ".xueness-doctor-");
    writeAll(temporary.fd, Buffer.from("ok"));
    closeSync(temporary.fd);
    unlinkSync(temporary.path);
    temporary = null;
    result.writable = true;
  } catch { result.writable = false; }
  finally {
    if (temporary) {
      try { closeSync(temporary.fd); } catch { /* already closed */ }
      try { unlinkSync(temporary.path); } catch { /* already removed */ }
    }
  }
  return result;
}

export async function doctor(options: DoctorOptions): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  const catalog = options.catalog?.() ?? [];
  const blocked = catalog.filter((item) => !item.effective).map((item) => ({
    id: item.id,
    enabled: item.enabled === true,
    blockedBy: Array.isArray(item.blockedBy) ? [...item.blockedBy] : [] as string[],
  }));
  const plugins = { installed: catalog.length, effective: catalog.filter((item) => item.effective).length, blocked, configurationError: null };
  const saved = readSavedProviders(options.stateDir);
  const anthropicEnv = Boolean(env.ANTHROPIC_API_KEY) && Boolean(env.XUENESS_MODEL);
  const openaiEnv = Boolean(env.XUENESS_API_BASE) && Boolean(env.XUENESS_MODEL);
  const envConfigured = openaiEnv || anthropicEnv;
  const resolvable = envConfigured || saved.profiles.length > 0;
  const model = {
    profiles: saved.profiles,
    default: saved.defaultSelection,
    resolvable,
    error: resolvable ? null : "no provider configured",
    envConfigured,
    ping: options.ping ? await options.ping() : null,
  };
  const state = probe(options.stateDir);
  const workspace = probe(options.workspace ?? process.cwd());
  const pingOk = model.ping === null || model.ping.ok === true;
  return {
    schema: "xueness.doctor.v1",
    createdAt: Date.now() / 1000,
    version: { xueness: options.version ?? PACKAGE_VERSION, node: process.version, python: process.version, system: SYSTEM[platform()] ?? platform(), machine: arch() },
    plugins,
    storage: { stateDir: state, workspace },
    model,
    ok: Boolean(state.writable && workspace.writable && model.resolvable && pingOk && !plugins.configurationError),
  };
}
