/**
 * Swarm limits, `<state>/swarm/settings.json`. Defaults suit a local model:
 * at most four members, one running at a time against a local server (two
 * against an API), bounded steps and turns per member, three nudges before a
 * quiet swarm is marked stalled, and a wall-clock limit.
 *
 * The user may also say which model plays which role. A chosen model wins over
 * what the plan suggests for that role, unless `planMayChooseModels` is on;
 * a role without one keeps the plan's choice, or the conversation's own model.
 */
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { guardedRead, settingsText } from "@xueness/sessions";
import { normalizeModel, PlanError, type MemberModels, type ModelChoice } from "./plan.ts";
import { writeAtomic } from "./store.ts";

export interface SwarmSettings extends MemberModels { maxMembers: number; maxActive: number | null; memberMaxSteps: number; memberMaxTurns: number; nudgeLimit: number; wallMinutes: number }
export const DEFAULT_SWARM_SETTINGS: Readonly<SwarmSettings> = Object.freeze({ maxMembers: 4, maxActive: null, memberMaxSteps: 30, memberMaxTurns: 12, nudgeLimit: 3, wallMinutes: 60,
  coordinatorModel: null, workerModels: Object.freeze([]) as unknown as ModelChoice[], verifierModel: null, planMayChooseModels: false });
const MAX_WORKER_MODELS = 6;
const RANGES: Record<Exclude<keyof SwarmSettings, "maxActive" | keyof MemberModels>, [number, number]> = { maxMembers: [2, 6], memberMaxSteps: [5, 64], memberMaxTurns: [1, 40], nudgeLimit: [0, 10], wallMinutes: [5, 480] };

export class SwarmSettingsError extends Error { override name = "SwarmSettingsError"; }
function choice(value: unknown, field: string): ModelChoice | null {
  try { return normalizeModel(value, field); } catch (error) { if (error instanceof PlanError) throw new SwarmSettingsError(error.message); throw error; }
}
const path = (stateDir: string): string => join(stateDir, "swarm", "settings.json");

export function normalizeSwarmSettings(value: unknown, base: Readonly<SwarmSettings> = DEFAULT_SWARM_SETTINGS): SwarmSettings {
  if (!isDict(value)) throw new SwarmSettingsError("settings must be an object");
  const out: SwarmSettings = { ...base };
  for (const [key, item] of Object.entries(value)) {
    if (key === "maxActive") {
      if (item !== null && (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 4)) throw new SwarmSettingsError("maxActive must be null (automatic) or an integer from 1 to 4");
      out.maxActive = item as number | null;
      continue;
    }
    if (key === "coordinatorModel" || key === "verifierModel") { out[key] = choice(item, key); continue; }
    if (key === "workerModels") {
      if (!Array.isArray(item) || item.length > MAX_WORKER_MODELS) throw new SwarmSettingsError(`workerModels must be a list of at most ${MAX_WORKER_MODELS} models`);
      out.workerModels = item.map((one, index) => choice(one, `workerModels[${index}]`)).filter((one): one is ModelChoice => one !== null);
      continue;
    }
    if (key === "planMayChooseModels") {
      if (typeof item !== "boolean") throw new SwarmSettingsError("planMayChooseModels must be true or false");
      out.planMayChooseModels = item; continue;
    }
    const range = RANGES[key as keyof typeof RANGES];
    if (!range) throw new SwarmSettingsError(`unknown setting ${key}`);
    if (typeof item !== "number" || !Number.isInteger(item) || item < range[0] || item > range[1]) throw new SwarmSettingsError(`${key} must be an integer from ${range[0]} to ${range[1]}`);
    (out as unknown as Record<string, number>)[key] = item;
  }
  return out;
}

/** The stored limits, or the defaults. A field of another version of the app is left out instead of refusing the file. */
export function readSwarmSettings(stateDir: string): SwarmSettings {
  return guardedRead(stateDir, "swarm/settings.json", () => {
    try {
      const stat = lstatSync(path(stateDir));
      if (!stat.isFile() || stat.size > 16_384) throw new SwarmSettingsError("swarm settings file is not usable");
      const stored = pyJsonLoads(settingsText(readFileSync(path(stateDir))));
      return normalizeSwarmSettings(isDict(stored) ? Object.fromEntries(Object.entries(stored).filter(([key]) => Object.hasOwn(DEFAULT_SWARM_SETTINGS, key))) : stored);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_SWARM_SETTINGS };
      throw error;
    }
  });
}

export function writeSwarmSettings(stateDir: string, patch: unknown): SwarmSettings {
  const next = normalizeSwarmSettings(patch, readSwarmSettings(stateDir));
  const directory = join(stateDir, "swarm");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (lstatSync(directory).isSymbolicLink()) throw new SwarmSettingsError("swarm settings directory must not be a link");
  writeAtomic(path(stateDir), pyJsonDumps(next, { indent: 2, sortKeys: true }));
  return next;
}
