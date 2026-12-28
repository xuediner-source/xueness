import { closeSync, existsSync, fsyncSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonDumps, pyJsonLoads, pyLen, pyStrip, PyValueError } from "@xueness/contracts";
import { guardedRead, isLink, mkstemp, readRegularBytes, replaceFile, settingsText, writeAll } from "@xueness/sessions";
import { protocolOf } from "@xueness/providers";
import { chatProfiles, ProfileStore, REASONING_LEVELS, validId, type Dict, type Reply } from "./profile-store.ts";
import { validateEffort } from "./provider-config.ts";

export function loadSettings(stateDir: string): Dict {
  const path = join(stateDir, "settings.json");
  if (isLink(path)) return {};
  try {
    return guardedRead(stateDir, "settings.json", () => {
      let raw: Buffer;
      try { raw = readRegularBytes(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
      const value = pyJsonLoads(settingsText(raw));
      if (!isDict(value)) throw new PyValueError("settings must be an object");
      return value;
    });
  } catch { return {}; }
}
function updateSettings(stateDir: string, mutate: (settings: Dict) => void): void {
  const settings = loadSettings(stateDir); mutate(settings);
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, "settings.json");
  if (isLink(path)) throw new PyValueError("settings file must not be a link");
  const temp = mkstemp(stateDir, ".settings-");
  let fd: number | null = temp.fd;
  try { writeAll(fd, Buffer.from(pyJsonDumps(settings, { indent: 2 }))); fsyncSync(fd); closeSync(fd); fd = null; replaceFile(temp.path, path); }
  finally { if (fd !== null) closeSync(fd); if (existsSync(temp.path)) unlinkSync(temp.path); }
}
export function loadDefault(store: ProfileStore): Dict {
  const raw = loadSettings(store.stateDir).modelDefault;
  if (!isDict(raw)) return {};
  const providerId = validId(raw.providerId) ? raw.providerId : null;
  const model = typeof raw.model === "string" && pyStrip(raw.model) && pyLen(raw.model) <= 200 ? raw.model : null;
  const reasoningEffort = typeof raw.reasoningEffort === "string" && REASONING_LEVELS.includes(raw.reasoningEffort) ? raw.reasoningEffort : null;
  if (providerId === null && model === null || providerId && !store.record(providerId)) return {};
  const result: Dict = { providerId, model, reasoningEffort };
  if (typeof raw.updatedAt === "string" && pyStrip(raw.updatedAt)) result.updatedAt = pyStrip(raw.updatedAt);
  return result;
}
/**
 * What a request that names no model runs on: the saved default, else the model
 * from the environment, else the one profile there is. With several profiles and
 * no default there is no answer, and guessing could spend on the wrong account.
 */
export function effectiveDefault(store: ProfileStore): Dict {
  const saved = loadDefault(store);
  if (Object.keys(saved).length) return saved;
  if (process.env.XUENESS_MODEL || process.env.XUENESS_PROVIDER) return { providerId: null, model: null, reasoningEffort: null };
  const profiles = chatProfiles(store.list());
  return profiles.length === 1 && validId(profiles[0]!.id) ? { providerId: profiles[0]!.id, model: null, reasoningEffort: null } : {};
}
export function defaultSelection(method: string, data: unknown, store: ProfileStore): Reply | null {
  if (method === "GET") { const selection = loadDefault(store); 
    // Without a saved default, forms still need to know whether leaving the model open will work.
    const effective = Object.keys(selection).length ? null : effectiveDefault(store);
    return [200, { default: effective ? null : selection, ...effective && Object.keys(effective).length ? { effective: { ...effective, model: effective.model ?? process.env.XUENESS_MODEL ?? null } } : {} }]; }
  if (method !== "POST") return null;
  if (!isDict(data)) return [400, { error: "body must be a JSON object" }];
  if (Object.keys(data).join(",") === "clear" && data.clear === true) {
    let cleared = false;
    updateSettings(store.stateDir, (settings) => { cleared = Object.hasOwn(settings, "modelDefault"); delete settings.modelDefault; });
    return [200, { default: null, cleared }];
  }
  try {
    const unknown = Object.keys(data).filter((k) => !["providerId", "provider_id", "model", "reasoningEffort", "reasoning_effort"].includes(k)).sort();
    if (unknown.length) throw new PyValueError("unknown selection keys: " + unknown.join(", "));
    const clean = (v: unknown, max = 200): string | null => {
      if (v === undefined || v === null) return null;
      if (typeof v !== "string") throw new PyValueError("model selection values must be strings");
      const s = pyStrip(v);
      if (!s) return null;
      if (pyLen(s) > max) throw new PyValueError("model selection value is too long");
      return s;
    };
    const id = clean(Object.hasOwn(data, "providerId") ? data.providerId : data.provider_id, 64);
    const model = clean(data.model);
    const effort = clean(Object.hasOwn(data, "reasoningEffort") ? data.reasoningEffort : data.reasoning_effort);
    if (!id && !model) throw new PyValueError("a default selection needs a provider id or a model");
    const profile = id ? store.record(id) : null;
    if (id && !profile) throw new PyValueError("provider profile not found");
    const spec = profile ? protocolOf(profile.protocol) : null;
    if (spec && spec.kind !== "chat") throw new PyValueError("the default model has to be a chat model");
    if (spec && !spec.effort && effort) throw new PyValueError(`${spec.name.en} provider does not declare reasoning-effort support`);
    validateEffort(model || profile?.model, profile?.reasoningLevels, effort, profile?.baseUrl ?? process.env.XUENESS_API_BASE);
    const selection = { providerId: id, model, reasoningEffort: effort, updatedAt: new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z") };
    updateSettings(store.stateDir, (settings) => { settings.modelDefault = selection; });
    return [200, { default: selection }];
  } catch (error) { if ((error as Error).name === "ValueError") return [400, { error: (error as Error).message }]; throw error; }
}
