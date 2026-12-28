const TAB_NAMES = [
  "General",
  "Playback",
  "Appearance",
  "Lyrics",
  "Effects",
  "Views",
  "Library",
  "Sources",
  "Tools",
  "Advanced",
] as const;

export type SettingsTab =
  | (typeof TAB_NAMES)[number]
  | "About"
  | "Seasonal effects";

const PLACE_KEY = "lyssna.settings-place";

export function readPlace(): { tab: SettingsTab; scroll: number } {
  try {
    const place = JSON.parse(localStorage.getItem(PLACE_KEY) ?? "null");
    if (place?.tab === "Layout") return { tab: "Views", scroll: 0 };
    if (
      place &&
      [...TAB_NAMES, "About", "Seasonal effects"].includes(place.tab) &&
      Number.isFinite(place.scroll)
    )
      return { tab: place.tab, scroll: Math.max(0, place.scroll) };
  } catch {
    // Storage may be unavailable; start at the top of General.
  }
  return { tab: "General", scroll: 0 };
}

export function writePlace(tab: SettingsTab, scroll: number) {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify({ tab, scroll }));
  } catch {
    // Remembering the place is a convenience only.
  }
}

export const lastSettingsTab = (remember = true): SettingsTab =>
  remember ? readPlace().tab : "General";
