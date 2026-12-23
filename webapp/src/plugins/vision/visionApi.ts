import { get, post } from "../../xuenessApi";

export type VisionEndpoint = { protocol: "openai" | "anthropic"; baseUrl: string; model: string };
export type VisionSettings = {
  v: 1; source: "profile" | "endpoint"; profile: { providerId: string; model: string | null } | null;
  /** The key itself never comes back; `hasKey` says one is stored for this address. */
  endpoint: (VisionEndpoint & { hasKey: boolean }) | null;
  confirmBeforeSending: boolean; splitLarge: boolean;
};
/** `apiKey`: text stores it, null removes it, left out keeps the stored one. */
export type VisionPatch = Partial<Pick<VisionSettings, "source" | "profile" | "confirmBeforeSending" | "splitLarge">> & { endpoint?: VisionEndpoint | null; apiKey?: string | null };
export type VisionTest = { ok: true; answer: string; seconds: number } | { ok: false; error: string };

export const readVisionSettings = async (): Promise<VisionSettings> =>
  (await get<{ settings: VisionSettings }>("/api/vision/settings")).settings;

export const saveVisionSettings = async (patch: VisionPatch): Promise<VisionSettings> =>
  (await post<{ settings: VisionSettings }>("/api/vision/settings", patch)).settings;

export const testVision = (): Promise<VisionTest> => post<VisionTest>("/api/vision/test", {});
