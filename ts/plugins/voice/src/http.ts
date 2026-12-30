/**
 * `/api/voice/settings` (GET, POST), `/api/voice/transcribe` (POST: a piece of speech, its words back) and `/api/voice/test`
 * (POST: a short tone, so that a wrong address or key is found here and not while somebody speaks). Off, it answers 403.
 */
import { isDict } from "@xueness/contracts";
import { testTone, type ServiceTarget } from "@xueness/providers";
import { EndpointSettingsError, refusalFacts, refusalText } from "@xueness/sessions";
import { bySystem, publicVoiceSettings, readVoiceSettings, voiceKey, writeVoiceSettings, type VoiceSelection } from "./settings.ts";
import { type SystemSpeech, SystemSpeechError } from "./system-speech.ts";
import { isSpeech, transcribe } from "./transcribe.ts";

type Row = Record<string, unknown>;
export const VOICE_HTTP_ROUTES = ["GET /api/voice/settings", "POST /api/voice/settings", "POST /api/voice/transcribe", "POST /api/voice/test"] as const;
export interface VoiceHttp {
  routes: readonly string[];
  owns(method: string, parts: readonly string[]): boolean;
  dispatch(method: string, parts: readonly string[], query: Readonly<Row>, data: unknown): Promise<[number, Row] | null>;
}
export interface VoiceHttpOptions {
  stateDir: string;
  enabled(id: string): boolean;
  /** Real model calls are allowed here. */
  allowReal: boolean;
  /** A saved transcription model with its key; throws when it is gone or something else. */
  saved?(selection: VoiceSelection): ServiceTarget;
  fetchImpl?: typeof fetch;
  /** The recogniser of this computer, where it has one. */
  system?: SystemSpeech;
  /** The language the person reads the workbench in, if they chose one: the recogniser of the Mac knows one language at a time. */
  readsIn?(): unknown;
}
export { testTone } from "@xueness/providers";

/** Real services may not be called here; what this computer recognises by itself is none. */
class NotAllowed extends Error {}

export function createVoiceHttp(options: VoiceHttpOptions): VoiceHttp {
  const names = new Set(["settings", "transcribe", "test"]), own = options.system?.available === true, owns = (_method: string, parts: readonly string[]): boolean => parts.length === 3 && parts[0] === "api" && parts[1] === "voice" && names.has(parts[2]!);
  /** What listens: the model chosen from the model settings, or the service typed in here. */
  const chosen = ({ source, profile, endpoint }: ReturnType<typeof readVoiceSettings>): ServiceTarget => {
    if (source !== "profile") { if (!endpoint) throw new EndpointSettingsError("还没有填转写服务。"); return { protocol: endpoint.protocol, base: endpoint.baseUrl, model: endpoint.model, key: voiceKey(options.stateDir, endpoint.baseUrl) }; }
    if (!profile) throw new EndpointSettingsError("还没有选转写模型。");
    try { if (options.saved) return options.saved(profile); } catch { /* said below */ }
    throw new EndpointSettingsError("选的转写模型用不了：可能已经删掉，或者地址、密钥还没填好。到「模型设置」看一看。");
  };
  const listen = async (audio: Buffer): Promise<string> => {
    const settings = readVoiceSettings(options.stateDir);
    if (bySystem(settings, own)) return options.system!.recognise(audio, settings.language === "auto" && options.readsIn?.() === "zh" ? "zh" : settings.language);
    if (!options.allowReal) throw new NotAllowed();
    return transcribe(chosen(settings), audio, { language: settings.language, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
  };
  return {
    routes: VOICE_HTTP_ROUTES,
    owns,
    async dispatch(method, parts, _query, data) {
      if (!owns(method, parts)) return null;
      if (!options.enabled("voice")) return [403, { error: "plugin disabled or dependency unavailable: voice", plugin: "voice" }];
      const verb = (method || "").toUpperCase();
      try {
        if (parts[2] === "settings") {
          if (verb === "GET") return [200, { settings: publicVoiceSettings(options.stateDir, undefined, own) }];
          return verb === "POST" ? [200, { settings: publicVoiceSettings(options.stateDir, writeVoiceSettings(options.stateDir, data), own) }] : [405, { error: "仅支持 GET 和 POST。" }];
        }
        if (verb !== "POST") return [405, { error: "仅支持 POST。" }];
        const began = performance.now();
        if (parts[2] === "test") {
          try { await listen(testTone()); return [200, { ok: true, seconds: Math.round((performance.now() - began) / 100) / 10 }]; }
          catch (error) { if (error instanceof EndpointSettingsError || error instanceof NotAllowed || error instanceof SystemSpeechError) throw error; return [200, { ok: false, error: refusalText(error), refusal: refusalFacts(error) }]; }
        }
        const encoded = isDict(data) ? data.audio : null, audio = typeof encoded === "string" && /^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) ? Buffer.from(encoded, "base64") : null;
        if (!audio || !isSpeech(audio)) return [400, { error: "没有收到能用的录音。" }];
        try { return [200, { text: await listen(audio) }]; }
        catch (error) { if (error instanceof EndpointSettingsError || error instanceof NotAllowed || error instanceof SystemSpeechError) throw error; return [502, { error: refusalText(error), refusal: refusalFacts(error) }]; }
      } catch (error) {
        if (error instanceof EndpointSettingsError) return [400, { error: error.message }];
        if (error instanceof NotAllowed) return [403, { error: "当前运行方式不允许调用真实模型。" }];
        if (error instanceof SystemSpeechError) return [409, { error: error.message, errorEn: error.english, code: error.code }];
        if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") return [500, { error: "无法读写实时语音的设置，请检查本地目录权限。" }];
        throw error;
      }
    },
  };
}
