/**
 * Code display settings (`settings.appearance`): the theme list, the stored
 * settings' normalization and the provider the workbench mounts. Split from
 * `CodeContent` / `CodePreview` so the startup bundle does not carry the
 * highlighter and its loaders; those load with the views that draw code.
 */
import React, { createContext, useMemo } from 'react';

export const CODE_PREVIEW_THEME_OPTIONS = [
  { value: "github-light", label: "GitHub Light" },
  { value: "github-dark", label: "GitHub Dark" },
  { value: "vitesse-light", label: "Vitesse Light" },
  { value: "vitesse-dark", label: "Vitesse Dark" },
  { value: "min-light", label: "Minimal Light" },
  { value: "min-dark", label: "Minimal Dark" },
  { value: "github-light-high-contrast", label: "GitHub HC Light" },
  { value: "github-dark-high-contrast", label: "GitHub HC Dark" },
  { value: "catppuccin-latte", label: "Catppuccin Latte" },
  { value: "catppuccin-mocha", label: "Catppuccin Mocha" },
] as const;

export type CodePreviewTheme = (typeof CODE_PREVIEW_THEME_OPTIONS)[number]["value"];

export function isCodePreviewTheme(value: unknown): value is CodePreviewTheme {
  return typeof value === "string" && CODE_PREVIEW_THEME_OPTIONS.some((theme) => theme.value === value);
}

export type CodeDisplaySettings = { lightTheme:CodePreviewTheme;darkTheme:CodePreviewTheme;showLineNumbers:boolean;wrapLongLines:boolean;fontSizePx:number };
export function normalizeCodeSettings(value: unknown): CodeDisplaySettings {
  const s = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {lightTheme:isCodePreviewTheme(s.lightTheme)?s.lightTheme:'github-light',darkTheme:isCodePreviewTheme(s.darkTheme)?s.darkTheme:'github-dark',showLineNumbers:s.showLineNumbers!==false,wrapLongLines:s.wrapLongLines===true,fontSizePx:Math.min(20,Math.max(12,Number(s.fontSizePx)||12))};
}
export const CodeSettingsContext = createContext<{settings:CodeDisplaySettings;dark:boolean}>({settings:normalizeCodeSettings(null),dark:false});
export function CodeDisplayProvider({children,settings,dark}:{children:React.ReactNode;settings:unknown;dark:boolean}) {
  const normalized = useMemo(() => normalizeCodeSettings(settings), [
    typeof settings === 'object' && settings !== null ? JSON.stringify(settings) : settings,
  ]);
  const value = useMemo(() => ({ settings: normalized, dark }), [normalized, dark]);
  return <CodeSettingsContext.Provider value={value}>{children}</CodeSettingsContext.Provider>;
}
