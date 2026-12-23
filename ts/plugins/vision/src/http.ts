/**
 * `/api/vision/settings` (GET, POST) and `/api/vision/test` (POST): shows the chosen
 * model a small built-in picture, so a wrong address, key or a text-only model is
 * found here and not in the middle of a task. A disabled plugin answers 403.
 */
import { publicVisionSettings, readVisionSettings, VisionSettingsError, visionTarget, writeVisionSettings, type VisionTarget } from "./settings.ts";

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

/** 64×32, left half red, right half blue. */
export const TEST_PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAUUlEQVR4AdXBQQEAIBCAMCTIhTG4SQxjCh9s687w057DTxIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRIncRL3AAa+AnbXjOj2AAAAAElFTkSuQmCC";
const TEST_QUESTION = "Which two colours does this picture show, from left to right? Answer in a few words.";

function reason(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  if ((error as Error | null)?.name === "TimeoutError") return "等了太久没有回答。请检查地址，或确认本机模型已经启动。";
  if (status === 401 || status === 403) return "接口拒绝了这个密钥，请检查密钥和模型权限。";
  if (status === 404) return "找不到这个地址或模型，请检查接口地址和模型名。";
  if (status === 400 || status === 415 || status === 422) return `接口不接受这个请求（HTTP ${status}），这个模型可能不支持图片。`;
  if (status === 429) return "接口说请求太多或额度用完了，稍后再试。";
  if (typeof status === "number") return `接口出错了（HTTP ${status}）。`;
  return "连不上这个接口，请检查地址和网络。";
}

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
            return [200, answer ? { ok: true, answer, seconds: Math.round((performance.now() - began) / 100) / 10 } : { ok: false, error: "模型没有给出回答，换一个模型试试。" }];
          } catch (error) { return [200, { ok: false, error: reason(error) }]; }
        }
        if (verb === "GET") return [200, { settings: publicVisionSettings(options.stateDir) }];
        if (verb === "POST") return [200, { settings: publicVisionSettings(options.stateDir, writeVisionSettings(options.stateDir, data)) }];
      } catch (error) {
        if (error instanceof VisionSettingsError) return [400, { error: error.message }];
        if (error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string") return [500, { error: "无法读写图片识别设置，请检查本地目录权限。" }];
        throw error;
      }
      return [405, { error: "仅支持 GET 和 POST。" }];
    },
  };
}
