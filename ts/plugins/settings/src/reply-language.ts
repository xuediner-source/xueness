/**
 * Settings → General → Reply language: the language replies are written in,
 * whatever language the request, the files or the tool output use. Left on
 * "auto" nothing is sent, and the model answers in the user's language.
 */
import { isDict } from "@xueness/contracts";
import { loadSettings } from "./store.ts";

export const REPLY_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({
  "zh-Hans": "Simplified Chinese (简体中文)", "zh-Hant": "Traditional Chinese (繁體中文)", en: "English", ja: "Japanese (日本語)", ko: "Korean (한국어)",
  ms: "Malay (Bahasa Melayu)", id: "Indonesian (Bahasa Indonesia)", vi: "Vietnamese (Tiếng Việt)", th: "Thai (ไทย)",
  fr: "French (Français)", de: "German (Deutsch)", es: "Spanish (Español)", pt: "Portuguese (Português)", ru: "Russian (Русский)",
});

/** The instruction for a stored preference, or null for "auto" and anything unknown. */
export function replyLanguageInstruction(value: unknown): string | null {
  const name = typeof value === "string" && Object.hasOwn(REPLY_LANGUAGES, value) ? REPLY_LANGUAGES[value] : undefined;
  if (!name) return null;
  return `Reply language: write everything the user reads (progress notes, questions, plans and the final answer) in ${name}, whatever language the request, the files or the tool output use. `
    + "Keep code, identifiers, commands, paths and quoted text as they are. If the user asks for another language in this conversation, that request wins.";
}

/** Runs beside the other host guidance; a Tavern story keeps the language of its card and preset. */
export function replyLanguageExtension(options: { stateDir: string }) {
  return {
    id: "settings",
    capabilities: ["settings.reply_language"],
    completionInstructions(context: { session: Record<string, unknown> }): string[] {
      const refs = context.session.plugin_refs;
      if (isDict(refs) && typeof refs.tavern === "string") return [];
      const general = loadSettings(options.stateDir).general;
      const text = replyLanguageInstruction(isDict(general) ? general.replyLanguage : null);
      return text ? [text] : [];
    },
  };
}
