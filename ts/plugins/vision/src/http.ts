/**
 * `/api/vision/settings` (GET, POST) and `/api/vision/test` (POST): shows the chosen
 * model a small built-in picture, so a wrong address, key or a text-only model is
 * found here and not in the middle of a task. A disabled plugin answers 403.
 */
import { EndpointSettingsError, refusalFacts, refusalText } from "@xueness/sessions";
import { refusesPictures } from "./inspect.ts";
import { publicVisionSettings, readVisionSettings, visionTarget, writeVisionSettings, type VisionTarget } from "./settings.ts";

type Row = Record<string, unknown>;
export const VISION_HTTP_ROUTES = ["GET /api/vision/settings", "POST /api/vision/settings", "POST /api/vision/test"] as const;

export interface VisionHttp {
  routes: readonly string[];
  owns(method: string, parts: readonly string[]): boolean;
  dispatch(method: string, parts: readonly string[], query: Readonly<Row>, data: unknown): Promise<[number, Row] | null>;
}
export interface VisionHttpOptions {
  stateDir: string;
  enabled(id: string): boolean;
  /** Asks the target about one picture; absent where real model calls are not allowed. */
  ask?(target: VisionTarget, question: string, image: string): Promise<{ text: string }>;
}

/** 256×128, left half red, right half blue. At 64×32 a working GLM-4V-Flash named the halves the wrong way round in 3 of 4 tries. */
export const TEST_PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAQAAAACACAIAAABr1yBdAAABUklEQVR4Ae3BQQGAMADEsHJCJgbhKEEMMni0yfWeQ/5zn4f8ZyRiIxEbidhIxEYiNhKxkYiNRGwkYiMRG4nYSMRGIjYSsZGIjURsJGIjERuJ2EjERiI2ErGRiI1EbCRiIxEbidhIxEYiNhKxkYiNRGwkYiMRG4nYSMRGIjYSsZGIjURsJGIjERuJ2EjERiI2ErGRiI1EbCRiIxEbidhIxEYiNhKxkYiNRGwkYiMRG4nYSMRGIjYSsZGIjURsJGIjERuJ2EjERiI2ErGRiI1EbCRiIxEbidhIxEYiNhKxkYiNRGwkYiMRG4nYSMRGIjYSsZGIjURsJGIjERuJ2EjERiI2ErGRiI1EbCRiIxEbidhIxEYiNhKxkYiNRGwkYiMRG4nYSMRGIjYSsZGIjURsJGIjERuJ2EjERiI2ErGRiI1EbCRiIxEbidhIxEYiNhKxkYh9Z2QDNs3o1D0AAAAASUVORK5CYII=";
const TEST_QUESTION = "Which two colours does this picture show, from left to right? Answer in a few words.";

export function createVisionHttp(options: VisionHttpOptions): VisionHttp {
  const owns = (_method: string, parts: readonly string[]): boolean => parts.length === 3 && parts[0] === "api" && parts[1] === "vision" && (parts[2] === "settings" || parts[2] === "test");
  return {
    routes: VISION_HTTP_ROUTES,
    owns,
    async dispatch(method, parts, _query, data) {
      if (!owns(method, parts)) return null;
      if (!options.enabled("vision")) return [403, { error: "plugin disabled or dependency unavailable: vision", plugin: "vision" }];
      const verb = (method || "").toUpperCase();
      try {
        if (parts[2] === "test") {
          if (verb !== "POST") return [405, { error: "仅支持 POST。" }];
          const target = visionTarget(readVisionSettings(options.stateDir));
          if (!target) return [400, { error: "还没有选择识图模型。" }];
          if (!options.ask) return [403, { error: "当前运行方式不允许调用真实模型。" }];
          const began = performance.now();
          try {
            const { text } = await options.ask(target, TEST_QUESTION, TEST_PICTURE);
            const answer = Array.from(text.trim()).slice(0, 300).join("");
            return [200, answer ? { ok: true, answer, seconds: Math.round((performance.now() - began) / 100) / 10 } : { ok: false, error: "模型没有给出回答，换一个模型试试。", refusal: { kind: "silent", status: null, reason: null } }];
          } catch (error) { return [200, { ok: false, error: refusalText(error, refusesPictures(error) ? "，这个模型可能不支持图片" : ""), refusal: { ...refusalFacts(error), pictures: refusesPictures(error) } }]; }
        }
        if (verb === "GET") return [200, { settings: publicVisionSettings(options.stateDir) }];
        if (verb === "POST") return [200, { settings: publicVisionSettings(options.stateDir, writeVisionSettings(options.stateDir, data)) }];
      } catch (error) {
        if (error instanceof EndpointSettingsError) return [400, { error: error.message }];
        if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") return [500, { error: "无法读写图片识别设置，请检查本地目录权限。" }];
        throw error;
      }
      return [405, { error: "仅支持 GET 和 POST。" }];
    },
  };
}
