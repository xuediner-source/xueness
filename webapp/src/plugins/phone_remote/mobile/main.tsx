/** The phone remote's page (`mobile.html`, served at `/` on the phone door): a phone-sized client of this desktop. */
import React, { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { loadStartupLocale, setLocale } from "../../../i18n";
import { CodeDisplayProvider } from "../../../ui/codeDisplaySettings";
import {
  applyDocumentColorPalette,
  applyDocumentMotion,
  applyDocumentTheme,
  normalizeTheme,
  resolveTheme,
  type ThemePreference,
} from "../../settings/themeBoot";
import "../../../styles.css";
import "../../../styles/conversation.css";
import "./mobile.css";
import "./mobile-home.css";
import { MobileApp } from "./MobileApp";
import { MobileErrorBoundary } from "./MobileControls";
import { installMobileBackBridge } from "./mobileBackStack";
import { installNativeDownloadBridge } from "./mobileDownload";
import { letRunsGo } from "../../sessions/sessionWriteApi";

function readInitialTheme(): ThemePreference {
  try { return normalizeTheme(localStorage.getItem("xueness.theme")); } catch { return "system"; }
}

function MobileRoot(): React.JSX.Element {
  const [themePref, setThemePref] = useState<ThemePreference>(readInitialTheme);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches));
  const [codeSettings, setCodeSettings] = useState<unknown>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (event: MediaQueryListEvent | MediaQueryList) => {
      setSystemDark(event.matches);
      if (themePref === "system") applyDocumentTheme("system", false);
    };
    setSystemDark(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, [themePref]);

  const hydrateSettings = useCallback((settings: Record<string, Record<string, unknown>>) => {
    const general = settings.general ?? {};
    const appearance = settings.appearance ?? {};
    if (general.language === "zh" || general.language === "en") {
      setLocale(general.language);
    } else {
      let stored: string | null = null;
      try { stored = localStorage.getItem("xueness.language"); } catch { /* ignore */ }
      if (!stored && typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("en")) {
        setLocale("en");
      }
    }
    const nextTheme = normalizeTheme(appearance.theme);
    setThemePref(nextTheme);
    applyDocumentTheme(nextTheme, true);
    if (appearance.colorPalette !== undefined) applyDocumentColorPalette(appearance.colorPalette, true);
    if (appearance.reduceMotion !== undefined) applyDocumentMotion(appearance.reduceMotion === true, true);
    if (appearance.codePreviewSettings !== undefined) setCodeSettings(appearance.codePreviewSettings);
  }, []);

  const dark = resolveTheme(themePref, systemDark) === "dark";
  return <CodeDisplayProvider settings={codeSettings} dark={dark}>
    <MobileErrorBoundary resetKey="mobile-root">
      <MobileApp onHydrateSettings={hydrateSettings} />
    </MobileErrorBoundary>
  </CodeDisplayProvider>;
}

async function mount(): Promise<void> {
  installNativeDownloadBridge();
  installMobileBackBridge();
  letRunsGo();
  await loadStartupLocale();
  const rootElement = document.getElementById("root");
  if (!rootElement) return;
  ReactDOM.createRoot(rootElement).render(<React.StrictMode><MobileRoot /></React.StrictMode>);
}

void mount();
