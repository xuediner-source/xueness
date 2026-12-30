/**
 * Live voice (owner request, 2026-12-27): one microphone channel for everything that takes spoken orders. The page listens
 * once it is switched on, tells apart speech and silence by itself, and sends each piece to the transcription service the
 * person entered. Geodesic and the bots of Ensemble get the words; what they do with them stays theirs.
 */
import { definePlugin, type BundledPlugin } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };

export * from "./settings.ts";
export * from "./transcribe.ts";
export * from "./http.ts";
export * from "./system-speech.ts";

export const voice: BundledPlugin = { manifest, plugin: definePlugin({ name: "voice", apply() {} }) };
