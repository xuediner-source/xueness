/**
 * Room on this computer's graphics card. Model servers keep a model in the card's memory long after it has spoken, and
 * whatever draws pictures then has none left. This finds what they hold and has them let go, each in its own way; a
 * server that can not be asked is named, so that the person can close it. It also opens Ollama and LM Studio when they
 * are closed, because a model somebody picked should simply answer.
 *
 * Only this computer is spoken to: the addresses of the user's own profiles on it, and the usual port of each server.
 * Nothing is generated, and only names and sizes leave this module. Field names follow the published APIs of Ollama,
 * LM Studio, llama.cpp and vLLM as read on 2026-12-28.
 */
import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from "node:child_process";
import { request as httpRequest } from "node:http";
import { isDict } from "@xueness/contracts";
import { httpReach } from "@xueness/providers";
import { effectiveDefault } from "./default-selection.ts";
import { locateEngine } from "./model-fit/engine-detect.ts";
import type { Dict, ProfileStore } from "./profile-store.ts";

export interface LocalHold { /** As its server calls it. */ name: string; server: string; bytes: number | null; /** It can be asked to let go. */ yields: boolean }
export interface LocalModel { name: string; server: string; bytes: number | null; loaded: boolean; /** Its server has to be opened first. */ closed: boolean }
type Selection = { providerId: string | null; model: string | null };
interface Place { origin: string; key: string | null }
interface Reply { status: number; value: unknown }
type Call = (path: string, options?: { post?: Dict | true; timeoutMs?: number }) => Promise<Reply | null>;
interface Held extends LocalHold { release(): Promise<boolean> }

/** A server that is there answers at once; Windows takes seconds to say that nobody is. */
const PATIENCE_MS = 700, LET_GO_MS = 20_000, OPEN_MS = 40_000, MAX_BODY = 4_000_000, OTHER_MS = 300_000;
const pause = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
const rows = (value: unknown, key: string): Dict[] => isDict(value) && Array.isArray(value[key]) ? (value[key] as unknown[]).filter(isDict) : [];
const size = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
const ok = (reply: Reply | null): boolean => reply !== null && reply.status >= 200 && reply.status < 300;
const never = async (): Promise<boolean> => false;

function caller({ origin, key }: Place): Call {
  const url = new URL(origin);
  return (path, { post, timeoutMs = PATIENCE_MS } = {}) => new Promise((resolve) => {
    let settled = false;
    const text = post === undefined ? null : post === true ? "" : JSON.stringify(post), done = (value: Reply | null): void => { if (settled) return; settled = true; clearTimeout(timer); request.destroy(); resolve(value); }, timer = setTimeout(() => done(null), timeoutMs);
    const request = httpRequest({ host: url.hostname.replace(/^\[|\]$/gu, ""), port: url.port || 80, path, method: text === null ? "GET" : "POST", agent: false, headers: { Accept: "application/json", ...(text !== null ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) } }, (response) => {
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer) => { length += chunk.length; if (length > MAX_BODY) done(null); else chunks.push(chunk); });
      response.on("end", () => { let value: unknown = null; try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not everything has something to say */ } done({ status: response.statusCode ?? 0, value }); });
      response.on("error", () => done(null));
    });
    request.on("error", () => done(null));
    request.end(text ?? undefined);
  });
}

// -- what each server holds, and how it lets go; null: it is another one ---------------------------------------------
type Look = (call: Call) => Promise<Held[] | null>;
const ollama: Look = async (call) => {
  const found = await call("/api/ps");
  if (!ok(found) || !isDict(found!.value) || !Array.isArray(found!.value.models)) return null;
  // What lies in RAM takes nothing from the card.
  return rows(found!.value, "models").flatMap((row): Held[] => { const name = String(row.model ?? row.name ?? ""); return name && row.size_vram !== 0 ? [{ name, server: "Ollama", bytes: size(row.size_vram) ?? size(row.size), yields: true, release: async () => ok(await call("/api/generate", { post: { model: name, keep_alive: 0 }, timeoutMs: LET_GO_MS })) }] : []; });
};
const lmStudio: Look = async (call) => {
  const listed = rows((await call("/api/v1/models"))?.value, "models").filter((row) => Array.isArray(row.loaded_instances));
  if (listed.length) return listed.flatMap((row) => rows(row, "loaded_instances").flatMap(({ id }): Held[] => typeof id === "string" && id ? [{ name: id, server: "LM Studio", bytes: size(row.size_bytes), yields: true, release: async () => ok(await call("/api/v1/models/unload", { post: { instance_id: id }, timeoutMs: LET_GO_MS })) }] : []));
  // Before 0.4 it only told what was loaded.
  const older = rows((await call("/api/v0/models"))?.value, "data").filter((row) => typeof row.state === "string");
  return older.length ? older.filter((row) => row.state === "loaded").map((row) => ({ name: String(row.id ?? ""), server: "LM Studio", bytes: null, yields: false, release: never })) : null;
};
const llamaCpp: Look = async (call) => {
  const routed = rows((await call("/models"))?.value, "data").filter((row) => isDict(row.status) && typeof row.status.value === "string");
  if (routed.length) return routed.filter((row) => ["loaded", "loading"].includes(String((row.status as Dict).value))).map(({ id }) => ({ name: String(id), server: "llama.cpp", bytes: null, yields: true, release: async () => ok(await call("/models/unload?wait=1", { post: { model: String(id) }, timeoutMs: LET_GO_MS })) }));
  const props = await call("/props");
  if (!ok(props) || !isDict(props!.value) || !isDict(props!.value.default_generation_settings)) return null;
  if (props!.value.is_sleeping === true) return [];
  const model = rows((await call("/v1/models"))?.value, "data")[0], path = String(props!.value.model_path ?? model?.id ?? "");
  return [{ name: path.replace(/^.*[\\/]/u, "").replace(/\.gguf$/iu, "") || "llama-server", server: "llama.cpp", bytes: isDict(model?.meta) ? size(model.meta.size) : null, yields: false, release: never }];
};
const vllm: Look = async (call) => {
  const [asleep, listed] = [await call("/is_sleeping"), rows((await call("/v1/models"))?.value, "data")[0]], name = String(listed?.id ?? "vLLM"), known = ok(asleep) && isDict(asleep!.value) && typeof asleep!.value.is_sleeping === "boolean";
  if (known) return (asleep!.value as Dict).is_sleeping ? [] : [{ name, server: "vLLM", bytes: null, yields: true, release: async () => ok(await call("/sleep?level=1", { post: true, timeoutMs: 60_000 })) }];
  return listed?.owned_by === "vllm" ? [{ name, server: "vLLM", bytes: null, yields: false, release: never }] : null;
};
const kobold: Look = async (call) => {
  const version = await call("/api/extra/version");
  if (!ok(version) || !isDict(version!.value) || version!.value.result !== "KoboldCpp") return null;
  const model = await call("/api/v1/model"), name = isDict(model?.value) ? String(model.value.result ?? "").replace(/^koboldcpp\//u, "") : "";
  return name && !/^inactive$|read only/iu.test(name) ? [{ name, server: "KoboldCpp", bytes: null, yields: false, release: never }] : [];
};
const SERVERS: readonly { name: string; port: number; look: Look; /** How it is opened: the engine's program and what it is told. */ opens?: { engine: "ollama" | "lm_studio"; args: readonly string[]; stays: boolean } }[] = [
  { name: "Ollama", port: 11434, look: ollama, opens: { engine: "ollama", args: ["serve"], stays: true } }, { name: "LM Studio", port: 1234, look: lmStudio, opens: { engine: "lm_studio", args: ["server", "start"], stays: false } },
  { name: "llama.cpp", port: 8080, look: llamaCpp }, { name: "vLLM", port: 8000, look: vllm }, { name: "KoboldCpp", port: 5001, look: kobold },
];

const same = (name: string, wanted: string): boolean => name === wanted || name === `${wanted}:latest` || `${name}:latest` === wanted;
/** What a model weighs before it is loaded, where its server knows. */
async function weightOf(server: string, call: Call, model: string): Promise<number | null> {
  if (server === "Ollama") return size(rows((await call("/api/tags"))?.value, "models").find((row) => same(String(row.model ?? row.name ?? ""), model))?.size);
  if (server === "LM Studio") return size(rows((await call("/api/v1/models"))?.value, "models").find((row) => row.key === model)?.size_bytes);
  return null;
}

export interface LocalRoomOptions {
  profiles: ProfileStore; env?: NodeJS.ProcessEnv;
  /** Tests only: other ports, another way to find and start programs. */
  ports?: Readonly<Record<string, number>>; locate?: typeof locateEngine; spawn?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}
export interface LocalRoom {
  /** Models that servers on this computer hold in memory now. */
  holds(): Promise<LocalHold[]>;
  /** Has them let go, and waits until they have; `stayed` are the ones that did not. */
  release(): Promise<{ released: string[]; stayed: LocalHold[] }>;
  /** The chosen text model, when it runs on this computer; null when it runs elsewhere. */
  near(selection: Selection | null): Promise<LocalModel | null>;
  /** Opens its server when it is closed and wakes it when it sleeps; false when there is no way to. */
  open(selection: Selection | null): Promise<boolean>;
  /** Ends the servers that were opened here. */
  close(): void;
}

export function createLocalRoom({ profiles, env = process.env, ports = {}, locate = locateEngine, spawn = spawnProcess }: LocalRoomOptions): LocalRoom {
  const others = new Map<string, number>(), opened = new Set<ChildProcess>(), portOf = (name: string, usual: number): number => ports[name] ?? usual;
  /** Where a profile of the user's own points, when that is this computer. What a plugin supplies may only pass through it. */
  const placeOf = (record: Dict | null): Place | null => {
    if (!record || record.source === "subscription" || typeof record.baseUrl !== "string") return null;
    try { const url = new URL(record.baseUrl); return url.protocol === "http:" && httpReach(url.hostname.replace(/^\[|\]$/gu, "")) === "computer" ? { origin: url.origin, key: typeof record.apiKey === "string" && record.apiKey ? record.apiKey : null } : null; } catch { return null; }
  };
  const chosen = (selection: Selection | null): { record: Dict; model: string } | null => {
    const wanted = selection?.providerId ? selection : effectiveDefault(profiles) as Partial<Selection>, record = wanted.providerId ? profiles.record(wanted.providerId) : null, model = wanted.model ?? record?.model;
    return record && typeof model === "string" && model ? { record, model } : null;
  };
  /** Which server answers there, and what it holds. */
  async function ask(place: Place, only?: string): Promise<{ server: string; held: Held[]; call: Call } | null> {
    if ((others.get(place.origin) ?? 0) > Date.now()) return null;
    const call = caller(place), first = Number(new URL(place.origin).port);
    for (const { name, port, look } of [...SERVERS].sort((a, b) => Number(portOf(b.name, b.port) === first) - Number(portOf(a.name, a.port) === first))) { if (only && name !== only) continue; const held = await look(call); if (held) return { server: name, held, call }; }
    // A gateway to somewhere else is no model server; it is not asked again for a while.
    if (!only && await call("/v1/models")) others.set(place.origin, Date.now() + OTHER_MS);
    return null;
  }
  async function all(): Promise<Held[]> {
    const own = new Map(profiles.listAll().flatMap((row) => { const place = placeOf(row.source === "subscription" ? row : profiles.record(row.id)); return place ? [[place.origin, place] as const] : []; })), taken = new Set([...own.keys()].map((origin) => Number(new URL(origin).port)));
    const found = await Promise.all([...[...own.values()].map((place) => ask(place)), ...SERVERS.filter(({ name, port }) => !taken.has(portOf(name, port))).map(({ name, port }) => ask({ origin: `http://127.0.0.1:${portOf(name, port)}`, key: null }, name))]);
    return found.flatMap((row) => row?.held ?? []);
  }
  const plain = ({ release: _release, ...row }: Held): LocalHold => row, is = (a: LocalHold, b: LocalHold): boolean => a.server === b.server && a.name === b.name;

  return {
    async holds() { return (await all()).map(plain); },
    async release() {
      const held = await all(), left: Held[] = [];
      await Promise.all(held.map(async (row) => { if (!row.yields || !await row.release()) left.push(row); }));
      const going = held.filter((row) => !left.includes(row));
      // The memory is only free once they are really gone.
      for (const until = Date.now() + LET_GO_MS; going.length; await pause(250)) { const now = await all(), still = going.filter((row) => now.some((item) => is(item, row))); if (!still.length) break; if (Date.now() > until) { left.push(...still); break; } }
      return { released: going.filter((row) => !left.includes(row)).map((row) => row.name), stayed: left.map(plain) };
    },
    async near(selection) {
      const wanted = chosen(selection), place = wanted && placeOf(wanted.record);
      if (!wanted || !place) return null;
      const found = await ask(place), { model } = wanted;
      if (!found) { const port = Number(new URL(place.origin).port), closed = SERVERS.find((row) => row.opens && portOf(row.name, row.port) === port); return closed && !others.has(place.origin) && !await caller(place)("/") ? { name: model, server: closed.name, bytes: null, loaded: false, closed: true } : null; }
      const held = found.held.find((row) => same(row.name, model)) ?? (found.server === "llama.cpp" || found.server === "KoboldCpp" ? found.held[0] : undefined);
      return { name: model, server: found.server, bytes: held?.bytes ?? await weightOf(found.server, found.call, model), loaded: held !== undefined, closed: false };
    },
    async open(selection) {
      const wanted = chosen(selection), place = wanted && placeOf(wanted.record);
      if (!place) return true;
      const call = caller(place), port = Number(new URL(place.origin).port), server = SERVERS.find((row) => portOf(row.name, row.port) === port);
      if (await call("/v1/models")) { const asleep = await call("/is_sleeping"); return isDict(asleep?.value) && asleep.value.is_sleeping === true ? ok(await call("/wake_up", { post: true, timeoutMs: 120_000 })) : true; }
      const file = server?.opens ? locate(server.opens.engine, env) : null;
      if (!server?.opens || !file) return false;
      const child = spawn(file, server.opens.args, { stdio: "ignore", windowsHide: true, env });
      let failed = false;
      child.on("error", () => { failed = true; });
      if (server.opens.stays) { opened.add(child); child.on("exit", () => opened.delete(child)); }
      for (const until = Date.now() + OPEN_MS; Date.now() < until && !failed; await pause(300)) if (await call("/v1/models")) return true;
      return false;
    },
    close() {
      // On Windows the runners it started would outlive it.
      for (const child of opened) { if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined); else child.kill("SIGTERM"); }
      opened.clear();
    },
  };
}
