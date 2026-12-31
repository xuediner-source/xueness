/**
 * The geodesic plugin's port in the host. Its code (marketplace package) plans and decides; the host lends it this
 * computer through the computer-use plugin, a model the user configured, and the notice on the screen.
 *
 * It is the only caller whose input reaches browser windows (owner decision, 2026-12-27): it asks before every payment,
 * sending, deletion and sign-in and never types a password. All other limits of the computer-use plugin apply to it too.
 */
import { basename } from "node:path";
import type { AgentProvider } from "@xueness/agent";
import { Context, createOptionalHttpPort, createOptionalSlot, optionalInstalled, type OptionalHttpPort, type PluginSwitchBus } from "@xueness/kernel";
import { createDesktopAdapter, type AdapterInputAction, type DesktopControl, type OsAdapterPort, type OsWindow } from "@xueness/plugin-os_cua";
import { auxiliaryModelAdmission, effectiveDefault, reasoningLevels, requestStreamedText, type ProfileStore, type StreamedMessage } from "@xueness/plugin-providers";
import { hostModels } from "./model-catalog.ts";

type Row = Record<string, unknown>;
type Selection = { providerId: string | null; model: string | null };
type ModelRow = { providerId: string; model: string | null; name: string; source?: string; image: boolean | null };
interface AskOptions { signal: AbortSignal; maxOutputTokens: number; /** Think short, where the model lets one choose. */ quick?: boolean; onText(text: string): void }
export interface GeodesicQuestion { id: number; why?: string; what: string }
/** `by`: the bot that asked for it. */
/** What it does this moment, and where on the screen. */
export interface GeodesicStep { verb: string; name?: string; x?: number; y?: number }
export interface GeodesicWork { title: string; by?: string; step?: GeodesicStep; question: GeodesicQuestion | null }
/** Lent to the ensemble plugin: a bot the person allowed it to has something done on their screen. Every question of the gate still goes to the person. */
export interface GeodesicScreen { work(text: string, by: string, signal: AbortSignal): Promise<{ ending: string; text: string }>; question(): GeodesicQuestion | null; answer(id: number, yes: boolean): void }
interface GeodesicInstance { http: OptionalHttpPort; working(): GeodesicWork | null; work?: GeodesicScreen["work"]; answer(id: number, yes: boolean): void; stop(): void; close(): Promise<void> }
type GeodesicModule = { createGeodesic(options: Row): GeodesicInstance };

/** The name its work goes by where conversations are named by their id: "geodesic" twice, as hexadecimal. */
export const GEODESIC_SESSION = "67656f646573696367656f6465736963";
const ROUTES = [
  "GET /api/geodesic/status", "GET /api/geodesic/live", "GET /api/geodesic/windows", "GET /api/geodesic/picture", "POST /api/geodesic/settings", "POST /api/geodesic/run", "POST /api/geodesic/listen", "POST /api/geodesic/sight", "POST /api/geodesic/stop", "POST /api/geodesic/dictate", "POST /api/geodesic/answer", "DELETE /api/geodesic/past",
] as const;
/** Elements of one window: a web page has more than a dialog. */
const MAX_ELEMENTS = 300;
/** The first of these that a model offers when it is to think short. Without any thought at all it points badly, so that comes last. */
const SHORT = ["low", "minimal", "medium", "none"];
/** Only a level that this model says it has: one it does not know is an error of the whole request. */
export function shortThinking(record: Row | null, model?: string | null): string | null {
  const levels = reasoningLevels(model ?? record?.model, record?.baseUrl, record && Object.hasOwn(record, "reasoningLevels") ? record.reasoningLevels : undefined);
  return SHORT.find((level) => levels.includes(level)) ?? null;
}
const ANSWER_MS = 120_000, HAND_SECONDS = 5, IMAGE_TTL_MS = 30_000;

export interface OptionalGeodesicOptions {
  stateDir: string;
  enabled(id: string): boolean;
  switchBus?: PluginSwitchBus;
  profiles: ProfileStore;
  control: DesktopControl;
  /** Electron, over its private pipe; absent, there is no computer to work. */
  bridge?: { request(message: Row, timeoutSeconds: number): Promise<Row> };
  /** Present only where real model calls are allowed. */
  resolveProvider?(selection: Selection & { reasoningEffort: string | null }, sid: string): unknown;
  /** Tests bring their own computer. */
  adapter?: OsAdapterPort;
}

/** Xueness itself is never what is worked. */
const OWN = new Set(["xueness", basename(process.execPath).replace(/\.exe$/i, "").toLowerCase()].filter((name) => name !== "node"));
const own = (win: OsWindow): boolean => { const app = win.app.replace(/\.exe$/i, "").trim().toLowerCase(); return OWN.has(app) || app === "electron" && /xueness/i.test(win.title); };

export function createOptionalGeodesic(o: OptionalGeodesicOptions) {
  const root = Context.create({ name: "geodesic", onError: () => undefined }), images = new Map<string, { at: number; image: boolean | null }>();
  const allowed = (): boolean => o.enabled("geodesic") && o.enabled("os_cua");
  let adapter = o.adapter ?? null;
  const computer = (): OsAdapterPort => adapter ??= createDesktopAdapter(root, allowed, { browserInput: true, boxes: MAX_ELEMENTS });
  const reach = async (action: "open" | "aside" | "browser", target?: string): Promise<Row> => { try { return await o.bridge!.request({ type: "desktop-hand", action, ...(target !== undefined ? { target } : {}) }, HAND_SECONDS); } catch { return {}; } };
  const hand = async (action: "open" | "aside", target?: string): Promise<boolean> => (await reach(action, target)).ok === true;
  // Ctrl+Alt+G brings the talk bar up from any window, while the plugin is on; null when another program has the shortcut.
  let shortcut: string | null = null, wanted: boolean | null = null;
  const keepShortcut = async (): Promise<void> => {
    const on = !!o.bridge && allowed();
    if (on === wanted || !o.bridge) return;
    wanted = on;
    try { const held = (await o.bridge.request({ type: "desktop-hand", action: "shortcut", on }, HAND_SECONDS)).ok === true; if (wanted === on) shortcut = on && held ? process.platform === "darwin" ? "⌃⌥G" : "Ctrl+Alt+G" : null; } catch { wanted = null; }
  };
  const unsubscribe = o.switchBus?.subscribe(() => { void keepShortcut(); });
  setImmediate(() => { void keepShortcut(); });
  const missing = (what: string): never => { throw Object.assign(new Error(`${what} is not available on this system.`), { code: "os_cua_unsupported" }); };
  const desktop = {
    get platform(): string { return process.platform; },
    problem(): { code: string; message: string } | null {
      if (!o.enabled("os_cua")) return { code: "os_cua_off", message: "The computer-use plugin is off." };
      const { available, unavailableReason } = computer();
      return available ? null : { code: "unavailable", message: unavailableReason ?? "OS Computer Use is unavailable here." };
    },
    windows: async (signal?: AbortSignal) => (await computer().listWindows(signal)).filter((win) => !own(win)),
    look: (windowId: string, signal?: AbortSignal) => computer().inspectWindow?.(windowId, signal, { filter: "interactive" }) ?? missing("Reading windows"),
    displays: async (signal?: AbortSignal) => await computer().listDisplays?.(signal) ?? [],
    picture: (options: { windowId?: string; displayId?: string; region?: { x: number; y: number; width: number; height: number } }, signal?: AbortSignal) => computer().captureScreen(options, signal),
    input: (action: AdapterInputAction, signal?: AbortSignal) => computer().performInput(action, signal),
    open: (app: string, signal?: AbortSignal) => computer().openApp?.(app, signal) ?? missing("Opening apps"),
    openLink: (target: string) => hand("open", target),
    /** The browser that opens links here, by the name the system has for it. */
    browser: async (): Promise<string | null> => { const { name } = await reach("browser"); return typeof name === "string" && name.trim() && name.length <= 100 ? name.trim() : null; },
    // Windows + H writes into the field that has the keyboard: here, the one the person wants to speak into.
    ...(process.platform === "win32" ? { dictate: async (): Promise<void> => { await computer().performInput({ type: "key", key: "h", modifiers: ["cmd"] }); } } : {}),
    aside: async (): Promise<void> => { await hand("aside"); },
    enter: (phase: "look" | "act") => o.control.enter(GEODESIC_SESSION, phase),
    leave: (phase: "look" | "act") => o.control.leave(GEODESIC_SESSION, phase),
    end: () => o.control.end(GEODESIC_SESSION),
    shortcut: () => shortcut,
  };
  /** Whether a model takes pictures, as its provider declares it. */
  const seesPictures = (providerId: string, model: string | null): boolean | null => {
    if (!o.resolveProvider) return null;
    const key = `${providerId}\n${model ?? ""}`, known = images.get(key);
    if (known && Date.now() - known.at < IMAGE_TTL_MS) return known.image;
    let image: boolean | null = null;
    try { const provider = o.resolveProvider({ providerId, model, reasoningEffort: null }, GEODESIC_SESSION) as AgentProvider | Promise<AgentProvider>; image = "capabilities" in provider ? provider.capabilities?.has("image") === true : null; } catch { /* a profile that is not complete yet */ }
    images.set(key, { at: Date.now(), image });
    return image;
  };
  /** The default model first: it is the one used until the user picks another. */
  const models = (): ModelRow[] => {
    const rows = hostModels(o.profiles).map(({ providerId, model, name, source }): ModelRow => ({ providerId, model, name: name ?? providerId, ...(source ? { source } : {}), image: seesPictures(providerId, model) }));
    // Nothing saved: a model given through the environment is as good.
    if (!rows.length && o.resolveProvider) try { const provider = o.resolveProvider({ providerId: "", model: null, reasoningEffort: null }, GEODESIC_SESSION) as AgentProvider; if (provider.model) rows.push({ providerId: "", model: null, name: provider.model, image: provider.capabilities?.has("image") === true || null }); } catch { /* no model at all */ }
    const chosen = effectiveDefault(o.profiles), at = rows.findIndex((row) => row.providerId === chosen.providerId && (chosen.model == null || row.model === chosen.model));
    return at > 0 ? [rows[at]!, ...rows.slice(0, at), ...rows.slice(at + 1)] : rows;
  };
  const resolved = async (model: Selection | null, quick: boolean): Promise<AgentProvider> => {
    const choice = { providerId: model?.providerId ?? null, model: model?.model ?? null }, reasoningEffort = quick ? shortThinking(model?.providerId ? o.profiles.record(model.providerId) : null, model?.model) : null;
    if (reasoningEffort) try { return await o.resolveProvider!({ ...choice, reasoningEffort }, GEODESIC_SESSION) as AgentProvider; } catch { /* then as the model does by itself */ }
    return await o.resolveProvider!({ ...choice, reasoningEffort: null }, GEODESIC_SESSION) as AgentProvider;
  };
  const slot = createOptionalSlot<GeodesicModule, GeodesicInstance>(o, "geodesic", (mod) => mod.createGeodesic({
    stateDir: o.stateDir, enabled: () => o.enabled("geodesic"), installed: () => optionalInstalled(o.stateDir, "geodesic"), desktop: () => o.bridge || o.adapter ? desktop : null, models,
    ...(o.resolveProvider ? { ask: async (model: Selection | null, messages: readonly StreamedMessage[], { signal, maxOutputTokens, quick, onText }: AskOptions) => {
      const provider = await resolved(model, quick === true);
      return requestStreamedText(provider, messages, signal, { admission: auxiliaryModelAdmission(o.stateDir), maxOutputTokens, timeoutMs: ANSWER_MS, maxChars: 40_000, onText });
    } } : {}),
  }), { ...(o.switchBus ? { switchBus: o.switchBus } : {}), onError: () => undefined });
  const live = (): GeodesicInstance | null => { try { return slot.sha256 ? slot.get() : null; } catch { return null; } };
  return {
    http: createOptionalHttpPort("geodesic", ROUTES, () => slot.get(), { close: async () => { unsubscribe?.(); await slot.close(); adapter?.stop?.(); await root.dispose(); } }),
    /** For the notice on the screen. */
    working: (): GeodesicWork | null => live()?.working() ?? null,
    answer(id: number, yes: boolean): void { live()?.answer(id, yes); },
    stop(): void { live()?.stop(); },
    /** Null while it is off, not installed, or there is no computer to work. */
    screen(): GeodesicScreen | null {
      const instance = allowed() && (o.bridge || o.adapter) ? live() : null;
      return instance?.work ? { work: (text, by, signal) => instance.work!(text, by, signal), question: () => instance.working()?.question ?? null, answer: (id, yes) => instance.answer(id, yes) } : null;
    },
  };
}
