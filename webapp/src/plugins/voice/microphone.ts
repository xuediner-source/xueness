/**
 * The one microphone of Xueness. Whoever is spoken to listens to it; a second one takes it over, also from another window
 * (the page and the talk bar would otherwise both do what was said once), and when nobody listens
 * it is switched off, so that the sign of the system for "somebody listens" is always true.
 */
import { getLocale } from "../../i18n";
import { Listener, RATE, resample, STEP, wav, type SpeechEvent } from "./speech";
import { readVoiceSettings, transcribe, voiceReady } from "./voiceApi";

export type VoiceState = "off" | "starting" | "listening" | "speaking" | "writing";
/** `none`: no service was entered. `denied`: the microphone may not be used. `missing`: there is none. */
export type VoiceTrouble = { code: "none" | "denied" | "missing" | "service" | "closed"; text: string };
export interface VoiceNow { owner: string | null; state: VoiceState; /** What is being said, as far as it is known. */ heard: string; trouble: VoiceTrouble | null }
export interface VoiceEar {
  /** The person begins to speak; false: they stopped, and nothing came of it. */
  onSpeaking?(on: boolean): void;
  /** A whole sentence. */
  onText(text: string): void;
}

const OFF: VoiceNow = { owner: null, state: "off", heard: "", trouble: null };
let now = OFF, stopAll: (() => void) | null = null, finishNow: (() => void) | null = null, patient = false;
const tells = new Set<() => void>(), levels = new Array<number>(48).fill(0);
const set = (patch: Partial<VoiceNow>): void => { now = { ...now, ...patch }; for (const tell of tells) tell(); };
export const subscribe = (tell: () => void): (() => void) => { tells.add(tell); return () => { tells.delete(tell); }; };
export const current = (): VoiceNow => now;
/** How loud it was lately, the newest last. */
export const recent = (): readonly number[] => levels;

/** Asked about every so often while somebody speaks; a request that is still under way is not doubled. */
const PARTIAL_MS = 1100;
/** So short a pause may be the end already: what was said is sent to be written down, and when the end is certain the words are there. */
const AHEAD_MS = 224;
const words = (error: unknown): string => { const data = (error as { data?: { error?: unknown; errorEn?: unknown } } | null)?.data; if (getLocale() === "en" && typeof data?.errorEn === "string") return data.errorEn; return typeof data?.error === "string" ? data.error : error instanceof Error ? error.message : String(error); };

export function stop(owner?: string, trouble: VoiceTrouble | null = null): void {
  if (owner !== undefined && now.owner !== owner) return;
  const end = stopAll; stopAll = null; finishNow = null; end?.();
  levels.fill(0); set({ ...OFF, trouble });
}

const windows = typeof BroadcastChannel === "function" ? new BroadcastChannel("xueness-microphone") : null;
if (windows) { windows.onmessage = () => { if (now.owner !== null) stop(); }; (windows as { unref?(): void }).unref?.(); }

/** What was said so far is the whole sentence, pause or not. When nothing was, the ear is told that nothing came. */
export const finish = (): void => finishNow?.();
/** `on`: only `finish` ends a sentence. */
export const setPatient = (on: boolean): void => { patient = on; };

export async function start(owner: string, ear: () => VoiceEar, { patient: waits = false }: { patient?: boolean } = {}): Promise<void> {
  stop(); patient = waits; set({ owner, state: "starting", heard: "", trouble: null });
  windows?.postMessage("taken");
  const mine = (): boolean => now.owner === owner && now.state !== "off", fail = (code: VoiceTrouble["code"], text = ""): void => { if (mine()) { stop(); set({ trouble: { code, text } }); } };
  let partial = true;
  try { const settings = await readVoiceSettings(); partial = settings.partial; if (!voiceReady(settings)) { fail("none"); return; } } catch (error) { fail("service", words(error)); return; }
  if (!mine()) return;
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch (error) { fail(["NotFoundError", "OverconstrainedError"].includes((error as Error).name) ? "missing" : "denied", (error as Error).message); return; }
  if (!mine()) { for (const track of stream.getTracks()) track.stop(); return; }

  const context = new AudioContext({ sampleRate: RATE }), source = context.createMediaStreamSource(stream), tap = context.createScriptProcessor(2048, 1, 1), listener = new Listener();
  let rest = new Float32Array(0), asked = 0, asking: AbortController | null = null, turn = 0, lost = 0;
  const pending = new Set<AbortController>();
  /** The sentence as it stood when the pause began, on its way to be written down. */
  let ahead: { voice: number; control: AbortController; text: Promise<string> } | null = null;
  const write = async (audio: string, whole: boolean, of: number, early: typeof ahead = null): Promise<void> => {
    const control = early?.control ?? new AbortController(); pending.add(control); if (!whole) asking = control;
    try {
      // What was sent early may have failed on its way; then it is asked once more.
      const text = early ? await early.text.catch(() => control.signal.aborted ? "" : transcribe(audio, control.signal)) : await transcribe(audio, control.signal);
      lost = 0;
      if (!mine()) return;
      if (!whole) { if (of === turn && text && now.state === "speaking") set({ heard: text }); return; }
      if (now.state !== "speaking") set({ state: "listening", heard: "" });
      if (text) ear().onText(text); else ear().onSpeaking?.(false);
    } catch (error) {
      if (control.signal.aborted || !mine()) return;
      if (!whole) return;
      ear().onSpeaking?.(false);
      // One lost sentence is said again; a service that never answers ends it.
      lost += 1; if (lost >= 2) fail("service", words(error)); else set({ state: "listening", heard: "", trouble: { code: "service", text: words(error) } });
    } finally { pending.delete(control); if (asking === control) asking = null; }
  };
  const happen = (happened: SpeechEvent | null): void => {
    if (happened?.kind === "start") { turn += 1; asked = performance.now(); set({ state: "speaking", heard: "", trouble: null }); ear().onSpeaking?.(true); }
    if (happened?.kind === "nothing") { set({ state: "listening", heard: "" }); ear().onSpeaking?.(false); }
    if (happened?.kind === "end") { asking?.abort(); const early = ahead?.voice === voice ? ahead : null; if (!early) ahead?.control.abort(); ahead = null; set({ state: "writing" }); void write(wav(happened.samples), true, turn, early); }
    if (happened && happened.kind !== "end") { ahead?.control.abort(); ahead = null; }
  };
  /** How much was said when the sentence last went on; asked before the listener forgets it. */
  let voice = 0;
  const sendAhead = (): void => {
    if (!partial || now.state !== "speaking" || listener.pausedMs < AHEAD_MS || ahead?.voice === listener.voice) return;
    const soFar = listener.soFar();
    if (!soFar) return;
    asking?.abort(); ahead?.control.abort();
    const control = new AbortController(), text = transcribe(wav(soFar), control.signal), mineToo = ahead = { voice: listener.voice, control, text };
    pending.add(control); asked = performance.now();
    void text.then((words) => { if (mine() && ahead === mineToo && words && now.state === "speaking") set({ heard: words }); }, () => undefined).finally(() => pending.delete(control));
  };
  finishNow = () => { voice = listener.voice; if (mine() && now.state !== "writing") happen(listener.finish() ?? { kind: "nothing" }); };
  tap.onaudioprocess = (event) => {
    if (!mine()) return;
    listener.patient = patient;
    const fresh = resample(event.inputBuffer.getChannelData(0), context.sampleRate), all = new Float32Array(rest.length + fresh.length); all.set(rest); all.set(fresh, rest.length);
    let at = 0;
    for (; at + STEP <= all.length; at += STEP) { voice = listener.voice; happen(listener.feed(all.subarray(at, at + STEP))); }
    sendAhead();
    rest = all.slice(at);
    levels.push(listener.level); levels.shift(); for (const tell of tells) tell();
    if (partial && !asking && now.state === "speaking" && performance.now() - asked >= PARTIAL_MS) { const soFar = listener.soFar(); if (soFar) { asked = performance.now(); void write(wav(soFar), false, turn); } }
  };
  source.connect(tap); tap.connect(context.destination);
  // Unplugged, or taken away by the system.
  for (const track of stream.getTracks()) track.addEventListener("ended", () => fail("closed"));
  stopAll = () => { tap.onaudioprocess = null; source.disconnect(); tap.disconnect(); for (const control of pending) control.abort(); for (const track of stream.getTracks()) track.stop(); void context.close().catch(() => undefined); };
  set({ state: "listening" });
}
