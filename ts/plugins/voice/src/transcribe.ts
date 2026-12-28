/** One piece of speech to the person's own transcription service, and the words that came back. Nothing of it is stored. */
import { protocolOf, serviceMessage, type ServiceTarget } from "@xueness/providers";
import { ENDPOINT_KEY_MISSING, ENDPOINT_UNREACHABLE, ENDPOINT_UNREADABLE, isLoopbackHost } from "@xueness/sessions";
import type { Language } from "./settings.ts";

/** A minute of 16-bit mono speech at 16,000 samples a second, and its header. */
export const MAX_AUDIO_BYTES = 60 * 32_000 + 1024;
export const TIMEOUT_MS = 30_000;
const MAX_REPLY = 200_000;

/** RIFF, WAVE, 16-bit PCM: what the page records. Anything else is not sent anywhere. */
export function isSpeech(audio: Buffer): boolean {
  return audio.length > 44 && audio.length <= MAX_AUDIO_BYTES && audio.toString("latin1", 0, 4) === "RIFF" && audio.toString("latin1", 8, 16) === "WAVEfmt " && audio.readUInt16LE(20) === 1 && audio.readUInt16LE(22) === 1 && audio.readUInt16LE(34) === 16;
}

/** What recognisers write when they hear nothing: marks for noise, and the end titles they learned from. */
const NOISE = /^(?:[[(（【♪*][^\])）】]*[\])）】♪*]?\s*)+$/u;
const TITLES = /^(?:(?:谢谢|感谢)(?:大家)?(?:的)?(?:观看|收看|收听)|(?:请不吝)?点赞.{0,4}订阅.*|字幕(?:由|by|制作|志愿者).*|明镜与点点栏目.*|thank(?:s| you)(?: so much)? for watching|please subscribe.*|you|bye)[.。!！\s]*$/iu;
/** The words of a piece of speech, without what was only noise. */
export function cleanWords(text: string): string {
  const words = text.replace(/<\|[^|>]{1,40}\|>/gu, " ").replace(/\s+/gu, " ").trim();
  return NOISE.test(words) || TITLES.test(words) || !/[\p{L}\p{N}]/u.test(words) ? "" : words;
}

const reasonOf = (value: unknown, key: string): string | null => {
  const line = serviceMessage(value).replace(/\s+/gu, " ").trim();
  return line ? Array.from(key ? line.replaceAll(key, "…") : line).slice(0, 200).join("").replace(/\b(?:sk|key|token)-[A-Za-z0-9_-]{8,}/gu, "…") : null;
};
const refused = (more: { status?: number; reason?: string | null; code?: string }): Error => Object.assign(new Error("the transcription service refused the request"), { status: null, reason: null, ...more });

export async function transcribe(target: ServiceTarget, audio: Buffer, { language, signal, fetchImpl = fetch }: { language: Language; signal?: AbortSignal; fetchImpl?: typeof fetch }): Promise<string> {
  const wire = protocolOf(target.protocol)?.audio, { key } = target;
  if (!wire) throw refused({ code: ENDPOINT_UNREADABLE });
  if (!key && !isLoopbackHost(new URL(target.base).hostname)) throw refused({ code: ENDPOINT_KEY_MISSING });
  const { url, headers, body: sent } = wire.request(target, { bytes: audio, mime: "audio/wav", filename: "speech.wav" }, language === "auto" ? null : language), timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  try { response = await fetchImpl(url, { method: "POST", redirect: "error", headers, body: new Uint8Array(sent), signal: signal ? AbortSignal.any([signal, timeout]) : timeout }); }
  catch (error) { if (signal?.aborted || (error as Error).name === "TimeoutError") throw error; throw refused({ code: ENDPOINT_UNREACHABLE }); }
  const body = (await response.text()).slice(0, MAX_REPLY);
  let value: unknown = null;
  try { value = JSON.parse(body); } catch { /* some answer with plain text */ }
  if (!response.ok) throw refused({ status: response.status, reason: reasonOf(value, key) });
  const words = value === null ? /^\s*</u.test(body) ? null : body : wire.words(value);
  if (words === null) throw refused({ code: ENDPOINT_UNREADABLE });
  return cleanWords(words);
}
