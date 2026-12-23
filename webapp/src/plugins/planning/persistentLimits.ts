import type { SettingsMap } from "../../xuenessSettings";

/** The settings of persistent mode (planning.persistent_mode); the ranges are those of ts/plugins/planning/src/persistent.ts. */
export const PERSISTENT_DEFAULTS = { rounds: 24, minutes: 60 } as const;
export const PERSISTENT_ANCHOR = "persistent-mode-settings";

/** The limits the composer shows, or null while the mode is switched off. */
export function persistentLimits(values: SettingsMap): { rounds: number; minutes: number } | null {
  if (values.persistentMode !== true) return null;
  return { rounds: Number(values.persistentMaxRounds) || PERSISTENT_DEFAULTS.rounds, minutes: Number(values.persistentMaxMinutes) || PERSISTENT_DEFAULTS.minutes };
}

/** Brings the group into view once the settings page has loaded. */
export function revealPersistentSettings(attempt = 0): void {
  const group = document.getElementById(PERSISTENT_ANCHOR);
  if (group) group.scrollIntoView({ block: "center" });
  else if (attempt < 20) setTimeout(() => revealPersistentSettings(attempt + 1), 80);
}
