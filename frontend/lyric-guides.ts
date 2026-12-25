import { useEffect, useSyncExternalStore } from "react";
import {
  capitalGuide,
  refreshCapitals,
  subscribeCapitals,
} from "./capital-guide";
import { refreshGuide, subscribeGuide, syllableGuide } from "./syllable-guide";
import type { Settings } from "./types";
import { syllableMode } from "./word-sync";

/** Downloads the word lists the lyric settings use, and re-renders when one
 *  arrives. */
export function useLyricGuides(settings: Settings) {
  const sentences = settings.lyrics_word_filter === "sentence";
  const syllables = syllableMode(settings) !== "off";
  useEffect(() => {
    if (sentences) void refreshCapitals();
  }, [sentences]);
  useEffect(() => {
    if (syllables) void refreshGuide();
  }, [syllables]);
  useSyncExternalStore(subscribeCapitals, () =>
    sentences ? capitalGuide().version : "",
  );
  useSyncExternalStore(subscribeGuide, () =>
    syllables ? syllableGuide().version : "",
  );
}
