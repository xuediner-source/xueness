/**
 * The recogniser macOS brings along, for whoever has entered no transcription service: it works on the Mac itself, without
 * a key and without the network. A small helper (`native/Speech.swift`) writes down one piece of speech and is gone again.
 * Windows has no such recogniser for programs; there the settings ask for a service.
 */
import { accessSync, constants } from "node:fs";
import { release } from "node:os";
import { fileURLToPath } from "node:url";
import type { Context } from "@xueness/kernel";
import type { Language } from "./settings.ts";
import { cleanWords } from "./transcribe.ts";

const HELPER = fileURLToPath(new URL("../native/xueness-speech", import.meta.url));
const TIMEOUT_MS = 28_000, MAX_REPLY = 100_000;

/** What macOS said against it, in both languages. */
export class SystemSpeechError extends Error {
  override name = "SystemSpeechError";
  readonly code: string;
  readonly english: string;
  constructor(code: string, text: string, english: string) { super(text); this.code = code; this.english = english; }
}
const SAID: Readonly<Record<string, readonly [string, string]>> = {
  speech_denied: ["还没有允许 Xueness 使用语音识别。到「系统设置 → 隐私与安全性 → 语音识别」打开它，再说一次。", "Speech recognition is not allowed for Xueness yet. Switch it on under System Settings > Privacy & Security > Speech Recognition, then say it again."],
  speech_restricted: ["这台 Mac 不允许使用语音识别。可以改用转写服务。", "Speech recognition is not allowed on this Mac. A transcription service can be used instead."],
  speech_dictation_off: ["这台 Mac 的听写是关着的，自带的识别用不了。到「系统设置 → 键盘 → 听写」打开它。", "Dictation is off on this Mac, so its own recognition does not work. Switch it on under System Settings > Keyboard > Dictation."],
  speech_not_ready: ["macOS 还没有下载这种语言的本机识别。到「系统设置 → 键盘 → 听写」打开听写并加上这种语言，等它下载好。", "macOS has not downloaded recognition for this language yet. Switch on Dictation with this language under System Settings > Keyboard > Dictation and let it download."],
  speech_language: ["这种语言没有本机识别，请改用转写服务。", "This language is not recognised on the Mac itself; use a transcription service."],
  speech_timeout: ["本机识别没有及时回答，再说一次试试。", "The Mac's own recognition did not answer in time; say it once more."],
};
const failed = (code: string, detail = ""): SystemSpeechError => { const [text, english] = SAID[code] ?? [`本机识别没成功${detail ? `：${detail}` : "。"}`, `The Mac's own recognition did not work${detail ? `: ${detail}` : "."}`]; return new SystemSpeechError(code, text, english); };

export interface SystemSpeech {
  /** This computer can do it at all; whether the person allowed it shows when they speak. */
  readonly available: boolean;
  /** The words of 16-bit mono speech in a WAV file. */
  recognise(audio: Buffer, language: Language, signal?: AbortSignal): Promise<string>;
}

export function createSystemSpeech(ctx: Context, { platform = process.platform, helper = HELPER, kernel = release() }: { platform?: string; helper?: string; kernel?: string } = {}): SystemSpeech {
  let available = platform === "darwin" && Number(kernel.split(".")[0]) >= 23;
  if (available) try { accessSync(helper, constants.X_OK); } catch { available = false; }
  return {
    available,
    recognise(audio, language, signal) {
      if (!available) return Promise.reject(failed("speech_language"));
      const request = JSON.stringify({ command: "listen", audio: audio.subarray(44).toString("base64"), rate: audio.readUInt32LE(24), ...(language === "auto" ? {} : { language }) });
      return new Promise<string>((resolve, reject) => {
        const child = ctx.spawn(helper, [], { env: {}, stdio: ["pipe", "pipe", "ignore"], killGraceMs: 100 }), chunks: Buffer[] = [];
        let size = 0, over = false;
        const end = (settle: () => void): void => { if (over) return; over = true; clearTimeout(timer); signal?.removeEventListener("abort", cancel); settle(); };
        const cancel = (): void => end(() => { child.kill("SIGTERM"); reject(signal!.reason instanceof Error ? signal!.reason : new Error("cancelled")); });
        const timer = setTimeout(() => end(() => { child.kill("SIGTERM"); reject(failed("speech_timeout")); }), TIMEOUT_MS);
        timer.unref();
        signal?.addEventListener("abort", cancel, { once: true });
        if (signal?.aborted) { cancel(); return; }
        child.on("error", () => end(() => reject(failed("speech_failed"))));
        child.stdin?.on("error", () => undefined);
        child.stdout?.on("data", (chunk: Buffer) => { size += chunk.length; if (size <= MAX_REPLY) chunks.push(chunk); });
        child.once("close", () => end(() => {
          try {
            const reply = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { ok?: unknown; value?: { text?: unknown }; code?: unknown; message?: unknown };
            if (reply.ok === true && typeof reply.value?.text === "string") resolve(cleanWords(reply.value.text));
            else reject(failed(typeof reply.code === "string" ? reply.code : "speech_failed", typeof reply.message === "string" ? reply.message.slice(0, 200) : ""));
          } catch { reject(failed("speech_failed")); }
        }));
        child.stdin?.end(request, "utf8");
      });
    },
  };
}
