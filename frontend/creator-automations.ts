import { useState } from "react";

export const CREATOR_AUTOMATIONS = [
  [
    "lyrics",
    "Start with the song's lyrics",
    "Fills an empty draft with the lyrics Lyssna is showing.",
    "available current seed empty draft",
  ],
  [
    "times",
    "Estimate word times",
    "Gives line-synced lyrics word times to adjust by ear.",
    "timing line synced words guess",
  ],
  [
    "sections",
    "Add Genius sections",
    "Looks up section headings for lyrics that have none.",
    "verse chorus headings",
  ],
  [
    "singers",
    "Fill singers from Genius",
    "Matches artists to sections, lines and words.",
    "voices credits duet",
  ],
  [
    "colors",
    "Suggest singer colors",
    "Uses each artist's Lyssna color unless you pick one.",
    "colours voice palette",
  ],
  [
    "hyphens",
    "Join hyphenated words",
    "Removes extra spaces after hyphens.",
    "dash spacing",
  ],
  [
    "format",
    "Fix formatting",
    "Corrects formatting as you type. Checks still run when this is off.",
    "capitals spelling punctuation",
  ],
  [
    "explicit",
    "Select explicit version",
    "Uses Spotify's explicit label when a check asks for the version.",
    "clean censored",
  ],
  [
    "pause",
    "Stop at the end of the song",
    "Pauses instead of repeating or moving on.",
    "loop repeat pause next",
  ],
] as const;

export type CreatorAutomation = (typeof CREATOR_AUTOMATIONS)[number][0];
export type CreatorAutomations = Record<CreatorAutomation, boolean>;

/** These run as part of Auto fetch, so they do nothing while it never runs. */
export const FETCHED_AUTOMATIONS: ReadonlySet<CreatorAutomation> = new Set([
  "times",
  "sections",
  "singers",
]);

const STORAGE_KEYS: Record<CreatorAutomation, string> = {
  lyrics: "lyssna.ttml-auto-lyrics",
  times: "lyssna.ttml-auto-times",
  sections: "lyssna.ttml-auto-sections",
  singers: "lyssna.ttml-auto-singers",
  colors: "lyssna.ttml-auto-colors",
  hyphens: "lyssna.ttml-auto-hyphens",
  format: "lyssna.ttml-auto-format",
  explicit: "lyssna.ttml-auto-explicit",
  pause: "lyssna.ttml-auto-pause",
};

export function readCreatorAutomations(): CreatorAutomations {
  const on = (name: CreatorAutomation) => {
    try {
      return localStorage.getItem(STORAGE_KEYS[name]) !== "0";
    } catch {
      return true;
    }
  };
  return Object.fromEntries(
    CREATOR_AUTOMATIONS.map(([name]) => [name, on(name)]),
  ) as CreatorAutomations;
}

export function useCreatorAutomations() {
  const [automations, setAutomations] = useState(readCreatorAutomations);
  const change = (name: CreatorAutomation, on: boolean) => {
    setAutomations((all) => ({ ...all, [name]: on }));
    try {
      if (on) localStorage.removeItem(STORAGE_KEYS[name]);
      else localStorage.setItem(STORAGE_KEYS[name], "0");
    } catch {
      // The choice still applies until the editor closes.
    }
  };
  return [automations, change] as const;
}
