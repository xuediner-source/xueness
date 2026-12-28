import { get, post } from "../../xuenessApi";
import type { FailedTest } from "../providers/ModelSource";

export type VoiceLanguage = "auto" | "zh" | "en" | "ms" | "ta" | "ja" | "ko" | "yue" | "fr" | "de" | "es" | "pt" | "ru" | "id" | "th" | "vi";
export type VoiceSettings = { v: 1; endpoint: { protocol: "openai"; baseUrl: string; model: string; hasKey: boolean } | null; language: VoiceLanguage; partial: boolean };
/** `apiKey`: text stores it, null removes it, left out keeps the stored one. */
export type VoicePatch = Partial<Pick<VoiceSettings, "language" | "partial">> & { endpoint?: { baseUrl: string; model: string } | null; apiKey?: string | null };
export type VoiceTest = { ok: true; seconds: number } | FailedTest;

export const readVoiceSettings = async (): Promise<VoiceSettings> => (await get<{ settings: VoiceSettings }>("/api/voice/settings")).settings;
export const saveVoiceSettings = async (patch: VoicePatch): Promise<VoiceSettings> => (await post<{ settings: VoiceSettings }>("/api/voice/settings", patch)).settings;
export const testVoice = (): Promise<VoiceTest> => post<VoiceTest>("/api/voice/test", {});
/** The words of one piece of speech; empty when it was only noise. */
export const transcribe = async (audio: string, signal?: AbortSignal): Promise<string> => (await post<{ text: string }>("/api/voice/transcribe", { audio }, signal)).text;
