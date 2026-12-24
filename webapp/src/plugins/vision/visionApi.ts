import { get, post } from "../../xuenessApi";
import type { FailedTest, SourcePatch, SourceValue } from "../providers/ModelSource";

export type VisionSettings = SourceValue & { v: 1; confirmBeforeSending: boolean; splitLarge: boolean };
export type VisionPatch = SourcePatch & Partial<Pick<VisionSettings, "confirmBeforeSending" | "splitLarge">>;
export type VisionTest = { ok: true; answer: string; seconds: number } | FailedTest;

export const readVisionSettings = async (): Promise<VisionSettings> =>
  (await get<{ settings: VisionSettings }>("/api/vision/settings")).settings;

export const saveVisionSettings = async (patch: VisionPatch): Promise<VisionSettings> =>
  (await post<{ settings: VisionSettings }>("/api/vision/settings", patch)).settings;

export const testVision = (): Promise<VisionTest> => post<VisionTest>("/api/vision/test", {});
