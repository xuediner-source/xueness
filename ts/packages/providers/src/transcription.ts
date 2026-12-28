/**
 * Speech into text. A service of this kind takes one piece of sound and gives its words; how it wants to be asked is the
 * only thing that differs: a form (OpenAI and all that copy it, ElevenLabs) or the bare sound with everything else in
 * the address (Deepgram).
 */
import { randomUUID } from "node:crypto";
import { isDict } from "@xueness/contracts";
import { keyHeader, serviceBase, type ServiceRequest, type ServiceTarget } from "./model-service.ts";

export interface Sound { bytes: Uint8Array; mime: string; filename: string }
export interface AudioWire {
  /** `language`: an ISO 639 code, or null to have it found out. */
  request(target: ServiceTarget, sound: Sound, language: string | null): ServiceRequest;
  /** The words of an answer; null when it is not one of this protocol. */
  words(payload: unknown): string | null;
}

function form(fields: Record<string, string>, sound: Sound): { type: string; body: Uint8Array } {
  const edge = `xueness-${randomUUID()}`, line = (text: string): Buffer => Buffer.from(`${text}\r\n`, "utf8");
  return { type: `multipart/form-data; boundary=${edge}`, body: Buffer.concat([
    ...Object.entries(fields).flatMap(([name, value]) => [line(`--${edge}`), line(`Content-Disposition: form-data; name="${name}"`), line(""), line(value)]),
    line(`--${edge}`), line(`Content-Disposition: form-data; name="file"; filename="${sound.filename.replace(/[^\w.-]/gu, "_")}"`), line(`Content-Type: ${sound.mime}`), line(""), sound.bytes, line(""), line(`--${edge}--`),
  ]) };
}
const text = (value: unknown): string | null => isDict(value) && typeof value.text === "string" ? value.text : null;

export const openAiAudio: AudioWire = {
  request(target, sound, language) {
    const { type, body } = form({ model: target.model, response_format: "json", ...(language ? { language } : {}) }, sound);
    return { url: `${serviceBase(target.base, "/audio/transcriptions")}/audio/transcriptions`, headers: { "Content-Type": type, ...keyHeader("Authorization", target.key, "Bearer ") }, body };
  },
  words: text,
};

/** Codes of ours that Deepgram spells in another way. */
const DEEPGRAM: Record<string, string> = { yue: "zh-HK" };
export const deepgramAudio: AudioWire = {
  request(target, sound, language) {
    // Without a language it is found out; that covers 35 of them, Chinese among them, which `language=multi` does not.
    const query = new URLSearchParams({ model: target.model, smart_format: "true", ...(language ? { language: DEEPGRAM[language] ?? language } : { detect_language: "true" }) });
    return { url: `${serviceBase(target.base, "/listen")}/listen?${query}`, headers: { "Content-Type": sound.mime, ...keyHeader("Authorization", target.key, "Token ") }, body: sound.bytes };
  },
  words(payload) {
    const channels = isDict(payload) && isDict(payload.results) && Array.isArray(payload.results.channels) ? payload.results.channels.filter(isDict) : null;
    if (!channels) return null;
    // One entry for each channel; the first alternative is the best one.
    return channels.map((channel) => { const [best] = Array.isArray(channel.alternatives) ? channel.alternatives.filter(isDict) : []; return typeof best?.transcript === "string" ? best.transcript : ""; }).filter(Boolean).join(" ");
  },
};

export const elevenLabsAudio: AudioWire = {
  request(target, sound, language) {
    const { type, body } = form({ model_id: target.model, tag_audio_events: "false", ...(language ? { language_code: language } : {}) }, sound);
    return { url: `${serviceBase(target.base, "/speech-to-text")}/speech-to-text`, headers: { "Content-Type": type, ...keyHeader("xi-api-key", target.key) }, body };
  },
  words: text,
};

/** Half a second of a quiet 440 Hz tone: every service takes it, and none finds words in it. */
export function testTone(): Buffer {
  const rate = 16_000, count = rate / 2, out = Buffer.alloc(44 + count * 2);
  out.write("RIFF", 0, "latin1"); out.writeUInt32LE(36 + count * 2, 4); out.write("WAVEfmt ", 8, "latin1"); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36, "latin1"); out.writeUInt32LE(count * 2, 40);
  for (let at = 0; at < count; at += 1) out.writeInt16LE(Math.round(Math.sin(at / rate * 440 * 2 * Math.PI) * 2000), 44 + at * 2);
  return out;
}
